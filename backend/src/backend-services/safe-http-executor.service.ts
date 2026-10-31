import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpsRequest, Agent } from "node:https";
import { PrismaService } from "../database/prisma.service";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import { requireTenantContext } from "../database/tenant-context.store";
import { BackendCredentialResolverService } from "./backend-credential-resolver.service";
import { MetricsService } from "../observability/metrics/metrics.service";
import type { Counter, Histogram } from "prom-client";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export function isPublicIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => part < 0 || part > 255))
    return false;
  const [a, b, c] = parts;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function expandIpv6(address: string): number[] | undefined {
  let value = address.toLowerCase();
  if (value.includes(".")) {
    const separator = value.lastIndexOf(":");
    const ipv4 = value.slice(separator + 1);
    if (!isPublicIpv4(ipv4) || isIP(ipv4) !== 4) return undefined;
    const octets = ipv4.split(".").map(Number);
    value = `${value.slice(0, separator)}:${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  const halves = value.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (
    [...left, ...right].some((group) => !/^[0-9a-f]{1,4}$/.test(group)) ||
    (halves.length === 1 && left.length !== 8) ||
    (halves.length === 2 && left.length + right.length >= 8)
  ) {
    return undefined;
  }
  const zeros = 8 - left.length - right.length;
  return [...left, ...Array(zeros).fill("0"), ...right].map((group) =>
    parseInt(group, 16),
  );
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family !== 6) return false;
  const groups = expandIpv6(address);
  if (!groups) return false;
  // IPv4-mapped IPv6 addresses are checked using their embedded IPv4 value.
  if (groups.slice(0, 5).every((part) => part === 0) && groups[5] === 0xffff) {
    const ipv4 = `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
    return isPublicIpv4(ipv4);
  }
  const first = groups[0];
  if (first < 0x2000 || first > 0x3fff) return false;
  // Reject IETF special-purpose, documentation, ORCHID, and 6to4 ranges.
  if (groups[0] === 0x2001 && (groups[1] <= 0x01ff || groups[1] === 0x0db8)) {
    return false;
  }
  if (groups[0] === 0x2002) return false;
  return true;
}

export function validatedPath(path: string): string {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("?") ||
    path.includes("#") ||
    path.includes("\\") ||
    /%2e|%2f|%5c/i.test(path) ||
    path.split("/").some((segment) => segment === ".." || segment === ".")
  ) {
    throw new BadRequestException("Backend request path is invalid");
  }
  return path;
}

@Injectable()
export class SafeHttpExecutorService {
  private activeRequests = 0;
  private readonly maxActiveRequests = 50;

  private readonly executions: Counter;
  private readonly duration: Histogram;

  constructor(
    private readonly prisma: PrismaService,
    private readonly credentials: BackendCredentialResolverService,
    metrics: MetricsService,
  ) {
    this.executions = metrics.createCounter({
      name: "mcp_backend_proxy_executions_total",
      help: "Backend proxy executions by bounded outcome.",
      labelNames: ["outcome"],
    });
    this.duration = metrics.createHistogram({
      name: "mcp_backend_proxy_execution_duration_seconds",
      help: "Backend proxy execution duration by bounded outcome.",
      labelNames: ["outcome"],
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
    });
  }

  async execute(
    backendId: string,
    method: string,
    path: string,
    body?: string | Buffer,
    signal?: AbortSignal,
  ): Promise<{ status: number; contentType: string | null; body: Buffer }> {
    const started = Date.now();
    let outcome = "failure";
    if (this.activeRequests >= this.maxActiveRequests) {
      this.executions.inc({ outcome: "blocked" });
      this.duration.observe({ outcome: "blocked" }, (Date.now() - started) / 1000);
      throw new ServiceUnavailableException(
        "Backend execution capacity is full",
      );
    }
    this.activeRequests += 1;
    try {
      const result = await this.executeWithSlot(backendId, method, path, body, signal);
      outcome = "success";
      return result;
    } finally {
      this.activeRequests -= 1;
      this.executions.inc({ outcome });
      this.duration.observe({ outcome }, (Date.now() - started) / 1000);
    }
  }

  private async executeWithSlot(
    backendId: string,
    method: string,
    path: string,
    body?: string | Buffer,
    signal?: AbortSignal,
  ): Promise<{ status: number; contentType: string | null; body: Buffer }> {
    const { organizationId } = requireTenantContext();
    const backend = await withTenantTransaction(this.prisma, (tx) =>
      tx.backendService.findFirst({
        where: { id: backendId, organizationId },
        select: {
          baseUrl: true,
          allowedHosts: true,
          authMode: true,
          credentialRef: true,
          status: true,
          timeoutMs: true,
          maxRequestBytes: true,
          maxResponseBytes: true,
        },
      }),
    );
    if (!backend) throw new NotFoundException("Backend service not found");
    if (backend.status !== "ACTIVE") {
      throw new ServiceUnavailableException("Backend service is disabled");
    }
    const credential = backend.authMode === "NONE"
      ? undefined
      : this.credentials.resolve(backend.credentialRef ?? "");
    if (!METHODS.has(method))
      throw new BadRequestException("HTTP method is not allowed");

    const base = new URL(backend.baseUrl);
    if (!backend.allowedHosts.includes(base.hostname.toLowerCase())) {
      throw new BadRequestException("Backend destination is not allowlisted");
    }
    const safePath = validatedPath(path);
    const target = new URL(safePath, base.origin);
    if (target.origin !== base.origin || target.username || target.password) {
      throw new BadRequestException("Backend destination escaped its origin");
    }

    const requestBody = body === undefined ? undefined : Buffer.from(body);
    if (requestBody && requestBody.byteLength > backend.maxRequestBytes) {
      throw new BadRequestException("Backend request exceeds its size limit");
    }

    let addresses;
    try {
      addresses = await lookup(base.hostname, { all: true, verbatim: true });
    } catch {
      throw new BadGatewayException("Backend DNS resolution failed");
    }
    const vetted = addresses.filter((entry) => isPublicAddress(entry.address));
    if (vetted.length === 0 || vetted.length !== addresses.length) {
      throw new BadRequestException(
        "Backend host resolves to a disallowed address",
      );
    }
    const pinnedAddress = vetted[0].address;
    const pinnedFamily = isIP(pinnedAddress);
    const agent = new Agent({
      keepAlive: false,
      lookup: (_hostname, options, callback) => {
        if (
          options &&
          typeof options === "object" &&
          "all" in options &&
          options.all
        ) {
          callback(null, [{ address: pinnedAddress, family: pinnedFamily }]);
        } else {
          callback(null, pinnedAddress, pinnedFamily);
        }
      },
    });

    try {
      return await new Promise((resolve, reject) => {
        const request = httpsRequest(
          target,
          {
            method,
            agent,
            headers: {
              ...(requestBody ? {
                  "content-type": "application/json",
                  "content-length": requestBody.byteLength,
                } : {}),
              ...(credential ? (backend.authMode === "BEARER_REF"
                ? { authorization: `Bearer ${credential}` }
                : { "x-api-key": credential }) : {}),
            },
          },
          (response) => {
            const chunks: Buffer[] = [];
            let size = 0;
            response.on("data", (chunk: Buffer | string) => {
              const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              size += bytes.length;
              if (size > backend.maxResponseBytes) {
                request.destroy(new Error("response_size_limit"));
                return;
              }
              chunks.push(bytes);
            });
            response.on("end", () =>
              resolve({
                status: response.statusCode ?? 502,
                contentType:
                  typeof response.headers["content-type"] === "string"
                    ? response.headers["content-type"]
                    : null,
                body: Buffer.concat(chunks),
              }),
            );
            response.on("error", reject);
          },
        );
        const abortRequest = () => request.destroy(new Error("aborted"));
        if (signal?.aborted) abortRequest();
        else signal?.addEventListener("abort", abortRequest, { once: true });
        request.on("close", () =>
          signal?.removeEventListener("abort", abortRequest),
        );
        request.setTimeout(backend.timeoutMs, () =>
          request.destroy(new Error("timeout")),
        );
        request.on("error", (error) => {
          reject(
            error.message === "timeout"
              ? new ServiceUnavailableException("Backend request timed out")
              : error.message === "aborted"
                ? new ServiceUnavailableException(
                    "Backend request was cancelled",
                  )
                : new BadGatewayException("Backend request failed safely"),
          );
        });
        if (requestBody) request.write(requestBody);
        request.end();
      });
    } finally {
      agent.destroy();
    }
  }
}
