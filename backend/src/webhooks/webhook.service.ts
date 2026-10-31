import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";
import { isIP } from "node:net";
import { lookup as resolveHost, type LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";
import { request as httpsRequest } from "node:https";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { OutboxEvent } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import { requireTenantContext } from "../database/tenant-context.store";
import { JobHandlerRegistry } from "../jobs/job-handler.registry";
import { QuotaService } from "../quotas/quota.service";
import { EntitlementService } from "../catalog/entitlement.service";
import { loadEnvironment } from "../config/environment";
import {
  CreateWebhookEndpointDto,
  UpdateWebhookEndpointDto,
  validateEventSubscriptions,
} from "./webhook.dto";

const DELIVERABLE_EVENTS = new Set([
  "tool.created",
  "tool.published",
  "tool.disabled",
  "tool.version.created",
  "tool.access_policy.updated",
  "tool.invoked",
  "tool.invocation.failed",
  "backend.created",
  "backend.enabled",
  "backend.disabled",
  "organization.settings.updated",
  "organization.deactivated",
  "organization.reactivated",
  "organization.suspended",
  "tenant.provisioned",
  "tenant.deactivated",
  "tenant.suspended",
  "tenant.reactivated",
  "billing.subscription.active",
  "billing.subscription.past_due",
  "billing.subscription.canceled",
]);
const MAX_ATTEMPTS = 7;
const AUTO_DISABLE_FAILURES = 50;
const MAX_RESPONSE_BYTES = 1024;
const REQUEST_TIMEOUT_MS = 8_000;
const ENDPOINT_SELECT = {
  id: true,
  organizationId: true,
  url: true,
  description: true,
  signingSecretHint: true,
  events: true,
  status: true,
  failureCount: true,
  createdAt: true,
  updatedAt: true,
} as const;

function encryptionKey(): Buffer {
  const encoded = loadEnvironment().WEBHOOK_ENCRYPTION_KEY;
  if (!encoded)
    throw new ServiceUnavailableException(
      "Webhook secret encryption is not configured",
    );
  return Buffer.from(encoded, "hex");
}

function encryptSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

function decryptSecret(encoded: string): string {
  const [version, ivText, tagText, ciphertextText] = encoded.split(".");
  if (version !== "v1" || !ivText || !tagText || !ciphertextText)
    throw new Error("webhook_secret_invalid");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(ivText, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextText, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const n = address.split(".").map(Number);
    return (
      n[0] === 0 ||
      n[0] === 10 ||
      n[0] === 127 ||
      n[0] >= 224 ||
      (n[0] === 100 && n[1] >= 64 && n[1] <= 127) ||
      (n[0] === 169 && n[1] === 254) ||
      (n[0] === 172 && n[1] >= 16 && n[1] <= 31) ||
      (n[0] === 192 && (n[1] === 168 || n[1] === 0 || n[1] === 2)) ||
      (n[0] === 198 && (n[1] === 18 || n[1] === 19 || n[1] === 51)) ||
      (n[0] === 203 && n[1] === 0)
    );
  }
  const ip = address.toLowerCase();
  return (
    isIP(address) === 6 &&
    (ip === "::" ||
      ip === "::1" ||
      ip.startsWith("fc") ||
      ip.startsWith("fd") ||
      /^fe[89ab]/.test(ip) ||
      ip.startsWith("ff") ||
      ip.startsWith("::ffff:"))
  );
}

async function resolvePublicHttpsUrl(
  raw: string,
): Promise<{ url: URL; address: LookupAddress }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestException("Webhook URL is invalid");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    (url.port && url.port !== "443")
  ) {
    throw new BadRequestException(
      "Webhook destinations must use public HTTPS on port 443",
    );
  }
  const literalFamily = isIP(url.hostname);
  const records = literalFamily
    ? [{ address: url.hostname, family: literalFamily }]
    : await new Promise<LookupAddress[]>((resolve, reject) =>
        resolveHost(
          url.hostname,
          { all: true, verbatim: true },
          (error, rows) => (error ? reject(error) : resolve(rows)),
        ),
      );
  if (
    !records.length ||
    records.some((record) => isPrivateAddress(record.address))
  ) {
    throw new BadRequestException(
      "Webhook destination resolves to a non-public address",
    );
  }
  return { url, address: records[0] };
}

function matchesSubscription(pattern: string, eventType: string): boolean {
  if (pattern === eventType) return true;
  return pattern.endsWith(".*") && eventType.startsWith(pattern.slice(0, -1));
}

function sign(body: string, timestamp: number, secret: string): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
}

function deliverHttps(
  url: URL,
  address: LookupAddress,
  body: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string; elapsedMs: number }> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const pinnedLookup: LookupFunction = (_hostname, _options, callback) =>
      callback(null, address.address, address.family);
    const request = httpsRequest(
      {
        protocol: "https:",
        hostname: url.hostname,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers,
        timeout: REQUEST_TIMEOUT_MS,
        maxHeaderSize: 8_192,
        lookup: pinnedLookup,
        servername: url.hostname,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("data", (chunk: Buffer) => {
          if (bytes >= MAX_RESPONSE_BYTES) return;
          const item = Buffer.from(chunk).subarray(
            0,
            MAX_RESPONSE_BYTES - bytes,
          );
          chunks.push(item);
          bytes += item.length;
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            elapsedMs: Date.now() - started,
          }),
        );
        response.on("error", reject);
      },
    );
    request.on("timeout", () => request.destroy(new Error("webhook_timeout")));
    request.on("error", reject);
    request.end(body);
  });
}

@Injectable()
export class WebhookService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly handlers: JobHandlerRegistry,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly quotas: QuotaService,
  ) {}

  onModuleInit(): void {
    this.handlers.register("*", (event) => this.handleOutboxEvent(event));
  }

  async createEndpoint(actorId: string, dto: CreateWebhookEndpointDto) {
    await this.entitlements.requireFeature("webhooks");
    try {
      validateEventSubscriptions(dto.events);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "Invalid event list",
      );
    }
    const { organizationId } = requireTenantContext();
    const { url } = await resolvePublicHttpsUrl(dto.url);
    const secret = `whsec_${randomBytes(32).toString("base64url")}`;
    const endpoint = await withTenantTransaction(this.prisma, async (tx) => {
      const row = await tx.webhookEndpoint.create({
        data: {
          organizationId,
          url: url.toString(),
          description: dto.description?.trim(),
          signingSecretEncrypted: encryptSecret(secret),
          signingSecretHint: secret.slice(-4),
          events: dto.events,
          createdByUserId: actorId,
        },
        select: ENDPOINT_SELECT,
      });
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "webhook.endpoint.created",
        category: "ORGANIZATION",
        resourceType: "WebhookEndpoint",
        resourceId: row.id,
      });
      return row;
    });
    return { ...endpoint, signingSecret: secret };
  }

  async listEndpoints() {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, (tx) =>
      tx.webhookEndpoint.findMany({
        where: { organizationId },
        select: ENDPOINT_SELECT,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: 100,
      }),
    );
  }

  async updateEndpoint(
    actorId: string,
    id: string,
    dto: UpdateWebhookEndpointDto,
  ) {
    if (dto.events) {
      try {
        validateEventSubscriptions(dto.events);
      } catch (error) {
        throw new BadRequestException(
          error instanceof Error ? error.message : "Invalid event list",
        );
      }
    }
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const changed = await tx.webhookEndpoint.updateMany({
        where: { id, organizationId, status: "ACTIVE" },
        data: {
          ...(dto.events ? { events: dto.events } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description.trim() || null }
            : {}),
        },
      });
      if (changed.count !== 1)
        throw new NotFoundException("Webhook endpoint not found");
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "webhook.endpoint.updated",
        category: "ORGANIZATION",
        resourceType: "WebhookEndpoint",
        resourceId: id,
      });
      return tx.webhookEndpoint.findUniqueOrThrow({
        where: { id },
        select: ENDPOINT_SELECT,
      });
    });
  }

  async disableEndpoint(actorId: string, id: string) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const changed = await tx.webhookEndpoint.updateMany({
        where: { id, organizationId, status: "ACTIVE" },
        data: { status: "DISABLED", disabledAt: new Date() },
      });
      if (changed.count !== 1)
        throw new NotFoundException("Webhook endpoint not found");
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "webhook.endpoint.disabled",
        category: "ORGANIZATION",
        resourceType: "WebhookEndpoint",
        resourceId: id,
      });
      return { id, status: "DISABLED" as const };
    });
  }

  async enableEndpoint(actorId: string, id: string) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const endpoint = await tx.webhookEndpoint.findFirst({
        where: { id, organizationId },
        select: { status: true },
      });
      if (!endpoint) throw new NotFoundException("Webhook endpoint not found");
      if (endpoint.status === "AUTO_DISABLED")
        throw new ConflictException(
          "An automatically disabled endpoint must be reviewed and recreated",
        );
      await tx.webhookEndpoint.update({
        where: { id },
        data: { status: "ACTIVE", disabledAt: null, failureCount: 0 },
      });
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "webhook.endpoint.enabled",
        category: "ORGANIZATION",
        resourceType: "WebhookEndpoint",
        resourceId: id,
      });
      return { id, status: "ACTIVE" as const };
    });
  }

  async rotateSecret(actorId: string, id: string) {
    const { organizationId } = requireTenantContext();
    const secret = `whsec_${randomBytes(32).toString("base64url")}`;
    return withTenantTransaction(this.prisma, async (tx) => {
      const row = await tx.webhookEndpoint.findFirst({
        where: { id, organizationId, status: "ACTIVE" },
        select: { signingSecretEncrypted: true },
      });
      if (!row) throw new NotFoundException("Webhook endpoint not found");
      await tx.webhookEndpoint.update({
        where: { id },
        data: {
          previousSecretEncrypted: row.signingSecretEncrypted,
          previousSecretExpiresAt: new Date(Date.now() + 24 * 60 * 60_000),
          signingSecretEncrypted: encryptSecret(secret),
          signingSecretHint: secret.slice(-4),
        },
      });
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "webhook.endpoint.secret_rotated",
        category: "ORGANIZATION",
        resourceType: "WebhookEndpoint",
        resourceId: id,
      });
      return {
        id,
        signingSecret: secret,
        previousSecretValidUntil: new Date(Date.now() + 24 * 60 * 60_000),
      };
    });
  }

  async sendTest(actorId: string, endpointId: string) {
    await this.entitlements.requireFeature("webhooks");
    const { organizationId } = requireTenantContext();
    const idempotencyKey = `whtest:${randomBytes(16).toString("hex")}`;
    await this.quotas.reserve(
      "webhook_deliveries_per_hour",
      1,
      idempotencyKey,
      { period: "hour" },
    );
    try {
      const result = await withTenantTransaction(this.prisma, async (tx) => {
        const endpoint = await tx.webhookEndpoint.findFirst({
          where: { id: endpointId, organizationId, status: "ACTIVE" },
          select: { id: true },
        });
        if (!endpoint)
          throw new NotFoundException("Active webhook endpoint not found");
        const source = await tx.outboxEvent.create({
          data: {
            organizationId,
            actorUserId: actorId,
            eventType: "webhook.test",
            schemaVersion: 1,
            payload: { purpose: "endpoint_test" },
          },
        });
        const delivery = await tx.webhookDelivery.create({
          data: {
            organizationId,
            endpointId,
            eventId: source.id,
            eventType: "webhook.test",
            payload: {
              id: source.id,
              type: "webhook.test",
              createdAt: source.createdAt.toISOString(),
              data: { message: "Webhook endpoint connectivity test" },
            },
          },
        });
        await tx.outboxEvent.create({
          data: {
            organizationId,
            actorUserId: actorId,
            eventType: "webhook.delivery",
            schemaVersion: 1,
            payload: { deliveryId: delivery.id },
          },
        });
        await this.audit.recordInTransaction(tx, {
          actorId,
          actorType: "user",
          eventType: "webhook.endpoint.tested",
          category: "ORGANIZATION",
          resourceType: "WebhookEndpoint",
          resourceId: endpointId,
        });
        return { deliveryId: delivery.id, status: "PENDING" as const };
      });
      await this.quotas.commit(idempotencyKey);
      return result;
    } catch (error) {
      await this.quotas.release(idempotencyKey).catch(() => undefined);
      throw error;
    }
  }

  async listDeliveries(endpointId: string, limit = 50, cursor?: string) {
    const { organizationId } = requireTenantContext();
    const take = Math.min(Math.max(limit, 1), 100);
    if (
      cursor &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        cursor,
      )
    ) {
      throw new BadRequestException("Delivery cursor is invalid");
    }
    return withTenantTransaction(this.prisma, async (tx) => {
      const endpoint = await tx.webhookEndpoint.findFirst({
        where: { id: endpointId, organizationId },
        select: { id: true },
      });
      if (!endpoint) throw new NotFoundException("Webhook endpoint not found");
      const rows = await tx.webhookDelivery.findMany({
        where: { endpointId, organizationId },
        take: take + 1,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          eventId: true,
          eventType: true,
          status: true,
          attemptCount: true,
          nextRetryAt: true,
          completedAt: true,
          httpStatus: true,
          errorCode: true,
          createdAt: true,
          attempts: {
            orderBy: { attemptNumber: "asc" },
            select: {
              attemptNumber: true,
              httpStatus: true,
              responseTimeMs: true,
              errorCode: true,
              attemptedAt: true,
            },
          },
        },
      });
      const hasMore = rows.length > take;
      const data = rows.slice(0, take);
      return {
        data,
        nextCursor: hasMore ? (data[data.length - 1]?.id ?? null) : null,
        hasMore,
      };
    });
  }

  async replay(actorId: string, deliveryId: string) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const delivery = await tx.webhookDelivery.findFirst({
        where: {
          id: deliveryId,
          organizationId,
          status: { in: ["FAILED", "RETRYING"] },
        },
        select: { id: true, endpointId: true, status: true },
      });
      if (!delivery)
        throw new NotFoundException("Replayable delivery not found");
      const endpoint = await tx.webhookEndpoint.findFirst({
        where: { id: delivery.endpointId, organizationId, status: "ACTIVE" },
        select: { id: true },
      });
      if (!endpoint)
        throw new ConflictException("Webhook endpoint is not active");
      await tx.webhookDelivery.update({
        where: { id: delivery.id },
        data: { status: "PENDING", nextRetryAt: null, errorCode: null },
      });
      await tx.outboxEvent.create({
        data: {
          organizationId,
          actorUserId: actorId,
          eventType: "webhook.delivery",
          schemaVersion: 1,
          payload: { deliveryId: delivery.id },
        },
      });
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "webhook.delivery.replayed",
        category: "ORGANIZATION",
        resourceType: "WebhookDelivery",
        resourceId: delivery.id,
      });
      return { id: delivery.id, status: "PENDING" as const };
    });
  }

  async handleOutboxEvent(event: OutboxEvent): Promise<void> {
    if (event.eventType === "webhook.delivery") {
      const payload = event.payload as { deliveryId?: unknown };
      if (typeof payload.deliveryId === "string")
        await this.sendDelivery(payload.deliveryId);
      return;
    }
    if (!event.organizationId || !DELIVERABLE_EVENTS.has(event.eventType))
      return;
    const envelope = {
      id: event.id,
      type: event.eventType,
      createdAt: event.createdAt.toISOString(),
      data: event.payload,
    };
    const endpoints = await withTenantTransaction(this.prisma, (tx) =>
      tx.webhookEndpoint.findMany({
        where: { organizationId: event.organizationId!, status: "ACTIVE" },
        select: { id: true, events: true },
        take: 100,
      }),
    );
    for (const endpoint of endpoints) {
      if (
        !endpoint.events.some((pattern) =>
          matchesSubscription(pattern, event.eventType),
        )
      )
        continue;
      const quotaId = `wh:${event.id}:${endpoint.id}`;
      try {
        await this.quotas.reserve("webhook_deliveries_per_hour", 1, quotaId, {
          period: "hour",
        });
        await withTenantTransaction(this.prisma, async (tx) => {
          const delivery = await tx.webhookDelivery.create({
            data: {
              organizationId: event.organizationId!,
              endpointId: endpoint.id,
              eventId: event.id,
              eventType: event.eventType,
              payload: envelope,
            },
          });
          await tx.outboxEvent.create({
            data: {
              organizationId: event.organizationId!,
              eventType: "webhook.delivery",
              schemaVersion: 1,
              payload: { deliveryId: delivery.id },
            },
          });
        });
        await this.quotas.commit(quotaId);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "P2002"
        ) {
          await this.quotas.commit(quotaId);
          continue;
        }
        if (error instanceof ForbiddenException) continue;
        await this.quotas.release(quotaId).catch(() => undefined);
        throw error;
      }
    }
  }

  private async sendDelivery(deliveryId: string): Promise<void> {
    const { organizationId } = requireTenantContext();
    const delivery = await withTenantTransaction(this.prisma, (tx) =>
      tx.webhookDelivery.findFirst({
        where: {
          id: deliveryId,
          organizationId,
          status: { in: ["PENDING", "RETRYING"] },
        },
        include: {
          endpoint: {
            select: {
              id: true,
              url: true,
              status: true,
              signingSecretEncrypted: true,
              previousSecretEncrypted: true,
              previousSecretExpiresAt: true,
              failureCount: true,
            },
          },
        },
      }),
    );
    if (!delivery || delivery.endpoint.status !== "ACTIVE") return;
    const attemptNumber = delivery.attemptCount + 1;
    if (attemptNumber > MAX_ATTEMPTS) return;
    const payload = JSON.stringify(delivery.payload);
    const timestamp = Math.floor(Date.now() / 1000);
    const currentSecret = decryptSecret(
      delivery.endpoint.signingSecretEncrypted,
    );
    const signatures = [`v1=${sign(payload, timestamp, currentSecret)}`];
    if (
      delivery.endpoint.previousSecretEncrypted &&
      delivery.endpoint.previousSecretExpiresAt &&
      delivery.endpoint.previousSecretExpiresAt > new Date()
    ) {
      signatures.push(
        `v1=${sign(payload, timestamp, decryptSecret(delivery.endpoint.previousSecretEncrypted))}`,
      );
    }
    let result: {
      status: number | null;
      body: string;
      elapsedMs: number;
      errorCode?: string;
    };
    try {
      const { url, address } = await resolvePublicHttpsUrl(
        delivery.endpoint.url,
      );
      const response = await deliverHttps(url, address, payload, {
        "content-type": "application/json",
        "user-agent": "MCP-SaaS-Webhooks/1.0",
        "x-webhook-id": delivery.eventId,
        "x-webhook-timestamp": String(timestamp),
        "x-webhook-signature": `t=${timestamp},${signatures.join(",")}`,
        "x-webhook-attempt": String(attemptNumber),
      });
      result = {
        status: response.status,
        body: response.body,
        elapsedMs: response.elapsedMs,
        ...(response.status < 200 || response.status >= 300
          ? { errorCode: `http_${response.status}` }
          : {}),
      };
    } catch (error) {
      result = {
        status: null,
        body: "",
        elapsedMs: 0,
        errorCode:
          error instanceof BadRequestException
            ? "destination_rejected"
            : error instanceof Error && error.message === "webhook_timeout"
              ? "timeout"
              : "network_error",
      };
    }
    await withTenantTransaction(this.prisma, async (tx) => {
      await tx.webhookDeliveryAttempt.create({
        data: {
          deliveryId,
          attemptNumber,
          httpStatus: result.status,
          responseBody: result.body.slice(0, MAX_RESPONSE_BYTES),
          responseTimeMs: result.elapsedMs,
          errorCode: result.errorCode,
        },
      });
      const success =
        result.status !== null && result.status >= 200 && result.status < 300;
      if (success) {
        await tx.webhookDelivery.update({
          where: { id: deliveryId },
          data: {
            status: "DELIVERED",
            attemptCount: attemptNumber,
            httpStatus: result.status,
            responseBody: result.body.slice(0, MAX_RESPONSE_BYTES),
            errorCode: null,
            completedAt: new Date(),
            nextRetryAt: null,
          },
        });
        await tx.webhookEndpoint.update({
          where: { id: delivery.endpoint.id },
          data: { failureCount: 0 },
        });
        return;
      }
      const terminal = attemptNumber >= MAX_ATTEMPTS;
      const delay =
        Math.min(24 * 60 * 60_000, 30_000 * 2 ** (attemptNumber - 1)) +
        (randomBytes(2).readUInt16BE(0) % 30_000);
      await tx.webhookDelivery.update({
        where: { id: deliveryId },
        data: {
          status: terminal ? "FAILED" : "RETRYING",
          attemptCount: attemptNumber,
          httpStatus: result.status,
          responseBody: result.body.slice(0, MAX_RESPONSE_BYTES),
          errorCode: result.errorCode ?? "delivery_failed",
          nextRetryAt: terminal ? null : new Date(Date.now() + delay),
          completedAt: terminal ? new Date() : null,
        },
      });
      const failures = delivery.endpoint.failureCount + 1;
      if (terminal)
        await tx.webhookEndpoint.update({
          where: { id: delivery.endpoint.id },
          data: {
            failureCount: failures,
            ...(failures >= AUTO_DISABLE_FAILURES
              ? { status: "AUTO_DISABLED", disabledAt: new Date() }
              : {}),
          },
        });
      if (!terminal)
        await tx.outboxEvent.create({
          data: {
            organizationId,
            eventType: "webhook.delivery",
            schemaVersion: 1,
            payload: { deliveryId },
            availableAt: new Date(Date.now() + delay),
          },
        });
    });
  }
}
