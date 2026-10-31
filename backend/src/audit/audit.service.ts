import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type AuditCategory,
  type AuditOutcome,
  type AuditSeverity,
} from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { getTenantContext } from "../database/tenant-context.store";
import {
  withOrganizationTransaction,
  withTenantTransaction,
} from "../database/with-tenant-transaction";

const SAFE_METADATA_KEYS = new Set([
  "method",
  "status",
  "reasonCode",
  "authMethod",
  "version",
  "count",
  "protocol",
  "oldRole",
  "newRole",
  "permission",
  "decision",
]);
const MAX_METADATA_BYTES = 4096;

export type AuditRecordInput = {
  actorId?: string;
  actorType: string;
  eventType: string;
  category: AuditCategory;
  severity?: AuditSeverity;
  outcome?: AuditOutcome;
  resourceType?: string;
  resourceId?: string;
  requestId?: string;
  correlationId?: string;
  durationMs?: number;
  upstreamCode?: string;
  metadata?: Record<string, unknown>;
};

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  record(input: AuditRecordInput) {
    return withTenantTransaction(this.prisma, (tx) =>
      this.recordInTransaction(tx, input),
    );
  }

  recordInTransaction(tx: Prisma.TransactionClient, input: AuditRecordInput) {
    const { organizationId } = requireTenantContext();
    const contextual = { ...input, correlationId: input.correlationId ?? getTenantContext()?.correlationId };
    this.validate(contextual);
    return this.writeAuditAndIntegrationEvent(tx, organizationId, contextual);
  }

  /**
   * Bootstrap identity flows can establish the tenant and audit event in one
   * transaction before a request TenantContext exists. The organization id
   * must come from a row created or resolved by that same trusted flow.
   */
  recordForOrganizationInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: string,
    input: AuditRecordInput,
  ) {
    const contextual = { ...input, correlationId: input.correlationId ?? getTenantContext()?.correlationId };
    this.validate(contextual);
    return tx
      .$executeRaw`SELECT set_config('app.tenant_id', ${organizationId}, true)`
      .then(() =>
        this.writeAuditAndIntegrationEvent(tx, organizationId, contextual),
      );
  }

  recordForOrganization(organizationId: string, input: AuditRecordInput) {
    return withOrganizationTransaction(this.prisma, organizationId, (tx) =>
      this.recordForOrganizationInTransaction(tx, organizationId, input),
    );
  }

  private async writeAuditAndIntegrationEvent(
    tx: Prisma.TransactionClient,
    organizationId: string,
    input: AuditRecordInput,
  ) {
    const audit = await tx.auditEvent.create({
      data: {
        organizationId,
        actorId: input.actorId,
        actorType: input.actorType,
        eventType: input.eventType,
        category: input.category,
        severity: input.severity ?? "INFO",
        outcome: input.outcome ?? "SUCCESS",
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        requestId: input.requestId,
        correlationId: input.correlationId,
        durationMs: input.durationMs,
        upstreamCode: input.upstreamCode,
        metadata: this.sanitizeMetadata(input.metadata ?? {}),
      },
    });
    // Publish only an allowlisted, PII-minimal integration event in the same
    // transaction as its audit record. Outbound webhooks consume this outbox.
    const webhookEvents = new Set([
      "tool.created",
      "tool.published",
      "tool.rolled_back",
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
      "billing.subscription.active",
      "billing.subscription.past_due",
      "billing.subscription.canceled",
    ]);
    if (webhookEvents.has(input.eventType)) {
      await tx.outboxEvent.create({
        data: {
          organizationId,
          actorUserId: input.actorId,
          eventType: input.eventType,
          schemaVersion: 1,
          payload: {
            auditEventId: audit.id,
            resourceType: input.resourceType ?? "resource",
            resourceId: input.resourceId ?? "",
            category: input.category,
          },
        },
      });
    }
    return audit;
  }

  list(options: { limit: number; cursor?: string }) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, (tx) =>
      tx.auditEvent.findMany({
        where: { organizationId },
        take: options.limit + 1,
        ...(options.cursor ? { skip: 1, cursor: { id: options.cursor } } : {}),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          actorId: true,
          actorType: true,
          eventType: true,
          category: true,
          severity: true,
          outcome: true,
          resourceType: true,
          resourceId: true,
          requestId: true,
          correlationId: true,
          durationMs: true,
          upstreamCode: true,
          metadata: true,
          createdAt: true,
        },
      }),
    );
  }

  private validate(input: AuditRecordInput): void {
    if (!/^[a-z][a-z0-9_.-]{1,99}$/i.test(input.eventType)) {
      throw new Error("Invalid audit event type");
    }
    if (!/^(user|api_key|system|worker|webhook)$/.test(input.actorType)) {
      throw new Error("Invalid audit actor type");
    }
    if (
      input.durationMs !== undefined &&
      (!Number.isInteger(input.durationMs) || input.durationMs < 0)
    ) {
      throw new Error("Audit duration must be a nonnegative integer");
    }
  }

  private sanitizeMetadata(
    value: Record<string, unknown>,
  ): Prisma.InputJsonObject {
    const clean: Record<string, Prisma.InputJsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (!SAFE_METADATA_KEYS.has(key)) continue;
      if (typeof entry === "string") clean[key] = entry.slice(0, 128);
      else if (typeof entry === "boolean") clean[key] = entry;
      else if (typeof entry === "number" && Number.isFinite(entry)) {
        clean[key] = entry;
      }
    }
    if (Buffer.byteLength(JSON.stringify(clean), "utf8") > MAX_METADATA_BYTES) {
      throw new Error("Audit metadata exceeds the 4 KiB limit");
    }
    return clean;
  }
}
