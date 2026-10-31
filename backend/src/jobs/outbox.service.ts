import { Injectable } from "@nestjs/common";
import type { Prisma, OutboxEvent } from "@prisma/client";
import { getTenantContext } from "../database/tenant-context.store";
import { PrismaService } from "../database/prisma.service";

export type OutboxEnvelope = {
  eventType: string;
  schemaVersion: number;
  payload: Prisma.InputJsonValue;
  organizationId?: string | null;
  actorUserId?: string | null;
  availableAt?: Date;
};

@Injectable()
export class OutboxService {
  constructor(private readonly prisma: PrismaService) {}

  recordInTransaction(
    tx: Prisma.TransactionClient,
    envelope: OutboxEnvelope,
  ): Promise<OutboxEvent> {
    return this.createInTransaction(tx, envelope, false);
  }

  /** Use only after the caller has independently verified membership in the explicit target organization. */
  recordForVerifiedOrganizationInTransaction(
    tx: Prisma.TransactionClient,
    envelope: OutboxEnvelope,
  ): Promise<OutboxEvent> {
    if (!envelope.organizationId) {
      throw new TypeError("Verified organization scope is required");
    }
    return this.createInTransaction(tx, envelope, true);
  }

  private createInTransaction(
    tx: Prisma.TransactionClient,
    envelope: OutboxEnvelope,
    verifiedOrganizationScope: boolean,
  ): Promise<OutboxEvent> {
    if (!/^[a-z][a-z0-9_.-]{1,99}$/i.test(envelope.eventType)) {
      throw new TypeError("Invalid outbox event type");
    }
    if (
      !Number.isInteger(envelope.schemaVersion) ||
      envelope.schemaVersion < 1
    ) {
      throw new TypeError("Invalid outbox schema version");
    }
    const context = getTenantContext();
    const organizationId =
      envelope.organizationId ?? context?.organizationId ?? null;
    if (
      !verifiedOrganizationScope &&
      context &&
      organizationId !== context.organizationId
    ) {
      throw new Error("Outbox tenant must match authenticated tenant context");
    }
    return tx.outboxEvent.create({
      data: {
        organizationId,
        actorUserId: envelope.actorUserId ?? context?.userId ?? null,
        eventType: envelope.eventType,
        schemaVersion: envelope.schemaVersion,
        payload: envelope.payload,
        availableAt: envelope.availableAt,
      },
    });
  }

  record(envelope: OutboxEnvelope): Promise<OutboxEvent> {
    return this.prisma.$transaction((tx) =>
      this.recordInTransaction(tx, envelope),
    );
  }
}
