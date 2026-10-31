import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { BackendAuthMode } from "@prisma/client";
import { isIP } from "node:net";
import { PrismaService } from "../database/prisma.service";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import { AuditService } from "../audit/audit.service";
import { requireTenantContext } from "../database/tenant-context.store";
import type { CreateBackendServiceDto } from "./dto/create-backend-service.dto";
import { QuotaService } from "../quotas/quota.service";
import { SafeHttpExecutorService } from "./safe-http-executor.service";

function parseBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException("Backend URL is invalid");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    isIP(url.hostname) !== 0 ||
    !url.hostname.includes(".") ||
    (url.port !== "" && url.port !== "443") ||
    url.hostname.endsWith(".")
  ) {
    throw new BadRequestException(
      "Backend URL must be a canonical HTTPS DNS origin on port 443 without credentials, query, or fragment",
    );
  }
  return url;
}

@Injectable()
export class BackendServicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly executor: SafeHttpExecutorService,
    @Optional() private readonly quotas?: QuotaService,
  ) {}

  list() {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, (tx) =>
      tx.backendService.findMany({
        where: { organizationId },
        select: {
          id: true,
          name: true,
          slug: true,
          baseUrl: true,
          status: true,
          authMode: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
    );
  }

  async create(input: CreateBackendServiceDto) {
    const { organizationId, userId } = requireTenantContext();
    const url = parseBaseUrl(input.baseUrl);
    const authMode = input.authMode ?? BackendAuthMode.NONE;
    const credentialRef = input.credentialRef?.trim();
    if (
      (authMode === BackendAuthMode.NONE && credentialRef) ||
      (authMode !== BackendAuthMode.NONE && !credentialRef) ||
      (credentialRef && credentialRef.split("/").includes(".."))
    ) {
      throw new BadRequestException(
        "Reference credentials require a safe secret:// reference and matching auth mode",
      );
    }
    const slug = input.name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 80);
    if (!slug) throw new BadRequestException("Backend name is invalid");

    return withTenantTransaction(this.prisma, async (tx) => {
      if (this.quotas) {
        await this.quotas.assertResourceCapacity(
          tx,
          organizationId,
          "max_backend_services",
          (client) => client.backendService.count({ where: { organizationId } }),
        );
      }
      const service = await tx.backendService.create({
        data: {
          organizationId,
          createdByUserId: userId,
          name: input.name.trim(),
          slug,
          baseUrl: url.toString(),
          allowedHosts: [url.hostname.toLowerCase()],
          authMode,
          credentialRef,
        },
        select: {
          id: true,
          name: true,
          slug: true,
          baseUrl: true,
          status: true,
          authMode: true,
          createdAt: true,
        },
      });
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "backend.created",
        category: "BACKEND",
        severity: "MEDIUM",
        resourceType: "BackendService",
        resourceId: service.id,
        metadata: { authMethod: authMode },
      });
      return service;
    });
  }

  async setStatus(id: string, status: "ACTIVE" | "DISABLED") {
    const { organizationId, userId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const existing = await tx.backendService.findFirst({
        where: { id, organizationId },
        select: { id: true, status: true },
      });
      if (!existing) throw new NotFoundException("Backend service not found");
      const result = await tx.backendService.update({
        where: { id: existing.id },
        data: { status },
        select: { id: true, name: true, status: true, updatedAt: true },
      });
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: status === "ACTIVE" ? "backend.enabled" : "backend.disabled",
        category: "BACKEND",
        severity: "MEDIUM",
        resourceType: "BackendService",
        resourceId: id,
      });
      return result;
    });
  }

  async probe(id: string) {
    const { organizationId, userId } = requireTenantContext();
    const backend = await withTenantTransaction(this.prisma, (tx) =>
      tx.backendService.findFirst({
        where: { id, organizationId },
        select: { id: true, status: true },
      }),
    );
    if (!backend) throw new NotFoundException("Backend service not found");
    let outcome = "failure";
    try {
      const result = await this.executor.execute(id, "GET", "/");
      outcome = result.status >= 200 && result.status < 500 ? "success" : "failure";
      return { reachable: outcome === "success", status: result.status, contentType: result.contentType };
    } finally {
      await this.audit.record({
        actorId: userId,
        actorType: "user",
        eventType: "backend.probed",
        category: "BACKEND",
        severity: "LOW",
        resourceType: "BackendService",
        resourceId: id,
        outcome: outcome === "success" ? "SUCCESS" : "FAILURE",
        metadata: { result: outcome },
      });
    }
  }
}
