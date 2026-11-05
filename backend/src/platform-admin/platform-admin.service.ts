import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";

/** Read-only installation overview and an operator's own privileged audit trail. */
@Injectable()
export class PlatformAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(actorId: string) {
    const [workspaces, users] = await Promise.all([
      this.prisma.organization.groupBy({ by: ["status"], _count: { _all: true } }),
      this.prisma.user.groupBy({ by: ["status"], _count: { _all: true } }),
    ]);
    await this.recordAction(actorId, "operator.overview.read", "Installation", null, {});
    return {
      workspaces: Object.fromEntries(workspaces.map((item) => [item.status, item._count._all])),
      users: Object.fromEntries(users.map((item) => [item.status, item._count._all])),
    };
  }

  listOwnAudit(actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.platform_admin_id', ${actorId}, true)`;
      return tx.platformAdminAuditEvent.findMany({
        where: { actorUserId: actorId },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: { id: true, action: true, targetType: true, targetId: true, metadata: true, createdAt: true },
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
      await tx.$executeRaw`SELECT set_config('app.platform_admin_id', ${actorId}, true)`;
      return tx.platformAdminAuditEvent.create({
        data: { actorUserId: actorId, action, targetType, targetId, metadata },
      });
    });
  }
}
