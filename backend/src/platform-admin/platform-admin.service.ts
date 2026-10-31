import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { DsarRequestStatus, Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { withOrganizationTransaction } from "../database/with-tenant-transaction";
import type { PlatformOrganizationQueryDto } from "./platform-admin.dto";

const NEXT_STATUSES: Record<string, string[]> = {
  SUBMITTED: ["ACKNOWLEDGED", "VERIFYING", "REJECTED"],
  ACKNOWLEDGED: ["VERIFYING", "PROCESSING", "REJECTED"],
  VERIFYING: ["PROCESSING", "REJECTED"],
  PROCESSING: ["EXTENDED", "FULFILLED", "REJECTED"],
  EXTENDED: ["PROCESSING", "FULFILLED", "REJECTED"],
  FULFILLED: ["CLOSED"],
  REJECTED: ["CLOSED"],
  CLOSED: [],
};

@Injectable()
export class PlatformAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async reactivateSuspendedOrganization(actorId: string, organizationId: string, reasonCode: string) {
    return withOrganizationTransaction(this.prisma, organizationId, async (tx) => {
      const organization = await tx.organization.findUnique({ where: { id: organizationId }, select: { status: true, deletedAt: true } });
      if (!organization || organization.deletedAt) throw new NotFoundException("Organization not found");
      if (organization.status !== "SUSPENDED") throw new ConflictException("Only suspended organizations can be reactivated");
      await tx.$executeRaw`SELECT set_config('app.platform_admin_id', ${actorId}, true)`;
      await tx.organization.update({ where: { id: organizationId }, data: { status: "ACTIVE" } });
      await tx.auditEvent.create({ data: { organizationId, actorId, actorType: "platform_admin", eventType: "organization.reactivated", category: "ORGANIZATION", severity: "HIGH", resourceType: "Organization", resourceId: organizationId, metadata: { reasonCode } } });
      await tx.outboxEvent.create({ data: { organizationId, actorUserId: actorId, eventType: "tenant.reactivated", schemaVersion: 1, payload: { organizationId } } });
      await this.recordActionInTransaction(tx, actorId, "platform.organization.reactivated", "Organization", organizationId, { reasonCode });
      return { id: organizationId, status: "ACTIVE" as const };
    });
  }

  async overview(actorId: string) {
    const [organizations, users, plans] = await Promise.all([
      this.prisma.organization.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      this.prisma.user.groupBy({ by: ["status"], _count: { _all: true } }),
      this.prisma.organization.groupBy({
        by: ["plan"],
        where: { status: "ACTIVE" },
        _count: { _all: true },
      }),
    ]);
    await this.recordAction(
      actorId,
      "platform.overview.read",
      "Platform",
      null,
      {},
    );
    return {
      organizations: Object.fromEntries(
        organizations.map((item) => [item.status, item._count._all]),
      ),
      users: Object.fromEntries(
        users.map((item) => [item.status, item._count._all]),
      ),
      activePlanDistribution: Object.fromEntries(
        plans.map((item) => [item.plan, item._count._all]),
      ),
    };
  }

  async searchOrganizations(
    actorId: string,
    query: PlatformOrganizationQueryDto,
  ) {
    const where: Prisma.OrganizationWhereInput = query.q
      ? {
          OR: [
            { name: { contains: query.q.trim(), mode: "insensitive" } },
            {
              slug: {
                contains: query.q.trim().toLowerCase(),
                mode: "insensitive",
              },
            },
          ],
        }
      : {};
    const [data, total] = await Promise.all([
      this.prisma.organization.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: query.offset,
        take: query.limit,
        select: {
          id: true,
          name: true,
          slug: true,
          plan: true,
          status: true,
          createdAt: true,
        },
      }),
      this.prisma.organization.count({ where }),
    ]);
    await this.recordAction(
      actorId,
      "platform.organizations.searched",
      "Organization",
      null,
      { count: data.length },
    );
    return {
      data,
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + data.length < total,
    };
  }

  async organizationDetails(actorId: string, organizationId: string) {
    const found = await withOrganizationTransaction(
      this.prisma,
      organizationId,
      async (tx) => {
        const [organization, memberships, tools, backends] = await Promise.all([
          tx.organization.findUnique({
            where: { id: organizationId },
            select: {
              id: true,
              name: true,
              slug: true,
              plan: true,
              status: true,
              createdAt: true,
              updatedAt: true,
            },
          }),
          tx.membership.count({ where: { organizationId, status: "ACTIVE" } }),
          tx.tool.count({
            where: { organizationId, status: { not: "ARCHIVED" } },
          }),
          tx.backendService.count({
            where: { organizationId, status: "ACTIVE" },
          }),
        ]);
        if (!organization)
          throw new NotFoundException("Organization not found");
        await tx.auditEvent.create({
          data: {
            organizationId,
            actorId,
            actorType: "platform_admin",
            eventType: "platform.organization.viewed",
            category: "SYSTEM",
            resourceType: "Organization",
            resourceId: organizationId,
            metadata: {},
          },
        });
        await this.recordActionInTransaction(
          tx,
          actorId,
          "platform.organization.viewed",
          "Organization",
          organizationId,
          {},
        );
        return {
          ...organization,
          counts: { memberships, tools, activeBackends: backends },
        };
      },
    );
    return found;
  }

  async listPrivacyRequests(actorId: string, organizationId: string) {
    const requests = await withOrganizationTransaction(
      this.prisma,
      organizationId,
      async (tx) => {
        const requests = await tx.dsarRequest.findMany({
          where: { organizationId },
          orderBy: [{ dueAt: "asc" }, { createdAt: "asc" }],
          take: 100,
          select: {
            id: true,
            userId: true,
            type: true,
            status: true,
            dueAt: true,
            createdAt: true,
            assignedTo: true,
          },
        });
        await tx.auditEvent.create({
          data: {
            organizationId,
            actorId,
            actorType: "platform_admin",
            eventType: "platform.privacy_requests.viewed",
            category: "PRIVACY",
            resourceType: "DsarRequest",
            metadata: { count: requests.length },
          },
        });
        await this.recordActionInTransaction(
          tx,
          actorId,
          "platform.privacy_requests.viewed",
          "Organization",
          organizationId,
          { count: requests.length },
        );
        return requests;
      },
    );
    return requests;
  }

  async updatePrivacyRequest(
    actorId: string,
    organizationId: string,
    id: string,
    input: {
      status: string;
      reason?: string;
      resolutionNotes?: string;
      identityVerified?: boolean;
    },
  ) {
    const updated = await withOrganizationTransaction(
      this.prisma,
      organizationId,
      async (tx) => {
        const request = await tx.dsarRequest.findFirst({
          where: { id, organizationId },
        });
        if (!request) throw new NotFoundException("Privacy request not found");
        if (!NEXT_STATUSES[request.status].includes(input.status))
          throw new ConflictException(
            "Invalid privacy request status transition",
          );
        if (input.status === "EXTENDED" && !input.reason?.trim())
          throw new BadRequestException(
            "A reason is required to extend a privacy request",
          );
        if (
          ["FULFILLED", "REJECTED"].includes(input.status) &&
          !input.resolutionNotes?.trim()
        )
          throw new BadRequestException(
            "Resolution notes are required to close a privacy request",
          );
        const identityVerifiedAt =
          request.identityVerifiedAt ??
          (input.identityVerified === true ? new Date() : null);
        if (
          ["PROCESSING", "FULFILLED"].includes(input.status) &&
          !identityVerifiedAt
        ) {
          throw new ConflictException(
            "Verify the requester's identity before processing the request",
          );
        }
        const now = new Date();
        const data = {
          status: input.status as DsarRequestStatus,
          assignedTo: actorId,
          ...(input.identityVerified === true && !request.identityVerifiedAt
            ? { identityVerifiedAt }
            : {}),
          ...(input.status === "ACKNOWLEDGED" ? { acknowledgedAt: now } : {}),
          ...(input.status === "PROCESSING"
            ? { processingStartedAt: request.processingStartedAt ?? now }
            : {}),
          ...(input.status === "EXTENDED"
            ? {
                extendedAt: now,
                extensionReason: input.reason!.trim(),
                dueAt: new Date(
                  request.dueAt.getTime() + 60 * 24 * 60 * 60_000,
                ),
              }
            : {}),
          ...(input.status === "FULFILLED"
            ? { fulfilledAt: now, internalNotes: input.resolutionNotes!.trim() }
            : {}),
          ...(input.status === "REJECTED"
            ? {
                rejectedAt: now,
                rejectionReason:
                  input.reason?.trim() || input.resolutionNotes!.trim(),
                internalNotes: input.resolutionNotes!.trim(),
              }
            : {}),
          ...(input.status === "CLOSED"
            ? {
                internalNotes:
                  input.resolutionNotes?.trim() || request.internalNotes,
              }
            : {}),
        };
        const updated = await tx.dsarRequest.update({
          where: { id },
          data,
          select: {
            id: true,
            status: true,
            dueAt: true,
            acknowledgedAt: true,
            processingStartedAt: true,
            extendedAt: true,
            fulfilledAt: true,
            rejectedAt: true,
            updatedAt: true,
          },
        });
        await tx.auditEvent.create({
          data: {
            organizationId,
            actorId,
            actorType: "platform_admin",
            eventType: "platform.privacy_request.updated",
            category: "PRIVACY",
            resourceType: "DsarRequest",
            resourceId: id,
            metadata: { status: input.status },
          },
        });
        await this.recordActionInTransaction(
          tx,
          actorId,
          "platform.privacy_request.updated",
          "DsarRequest",
          id,
          { organizationId, status: input.status },
        );
        return updated;
      },
    );
    return updated;
  }

  async listOwnAudit(actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.platform_admin_id', ${actorId}, true)`;
      return tx.platformAdminAuditEvent.findMany({
        where: { actorUserId: actorId },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: {
          id: true,
          action: true,
          targetType: true,
          targetId: true,
          metadata: true,
          createdAt: true,
        },
      });
    });
  }

  private recordAction(
    actorId: string,
    action: string,
    targetType: string,
    targetId: string | null,
    metadata: Prisma.InputJsonValue,
  ) {
    return this.prisma.$transaction(async (tx) => {
      return this.recordActionInTransaction(
        tx,
        actorId,
        action,
        targetType,
        targetId,
        metadata,
      );
    });
  }

  private async recordActionInTransaction(
    tx: Prisma.TransactionClient,
    actorId: string,
    action: string,
    targetType: string,
    targetId: string | null,
    metadata: Prisma.InputJsonValue,
  ) {
    await tx.$executeRaw`SELECT set_config('app.platform_admin_id', ${actorId}, true)`;
    await tx.platformAdminAuditEvent.create({
      data: { actorUserId: actorId, action, targetType, targetId, metadata },
    });
  }
}
