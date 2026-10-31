import { Injectable, NotFoundException } from "@nestjs/common";
import type { DsarRequestType } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import type { CreateDsarRequestDto } from "./dsar.dto";

const USER_REQUEST_SELECT = {
  id: true,
  type: true,
  status: true,
  description: true,
  dueAt: true,
  acknowledgedAt: true,
  processingStartedAt: true,
  extendedAt: true,
  fulfilledAt: true,
  rejectedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class DsarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  listMine(userId: string) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, (tx) =>
      tx.dsarRequest.findMany({
        where: { organizationId, userId },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: USER_REQUEST_SELECT,
      }),
    );
  }

  async create(userId: string, dto: CreateDsarRequestDto) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const row = await tx.dsarRequest.create({
        data: {
          userId,
          organizationId,
          type: dto.type as DsarRequestType,
          description: dto.description.trim(),
          dueAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
        },
        select: USER_REQUEST_SELECT,
      });
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "privacy.request.submitted",
        category: "PRIVACY",
        resourceType: "DsarRequest",
        resourceId: row.id,
      });
      return row;
    });
  }

  async getMine(userId: string, id: string) {
    const { organizationId } = requireTenantContext();
    const row = await withTenantTransaction(this.prisma, (tx) =>
      tx.dsarRequest.findFirst({
        where: { id, organizationId, userId },
        select: USER_REQUEST_SELECT,
      }),
    );
    if (!row) throw new NotFoundException("Privacy request not found");
    return row;
  }
}
