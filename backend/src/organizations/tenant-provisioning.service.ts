import { Injectable } from "@nestjs/common";
import type { OutboxEvent } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withTenantTransaction } from "../database/with-tenant-transaction";

@Injectable()
export class TenantProvisioningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async provision(event: OutboxEvent): Promise<void> {
    const { organizationId } = requireTenantContext();
    if (event.organizationId !== organizationId) {
      throw new Error("provisioning tenant context mismatch");
    }
    await withTenantTransaction(this.prisma, async (tx) => {
      const organization = await tx.organization.findFirst({
        where: { id: organizationId, deletedAt: null },
        select: { id: true, status: true },
      });
      if (!organization) throw new Error("provisioning tenant not found");
      if (organization.status === "ACTIVE") return;
      if (organization.status !== "PENDING_SETUP") {
        throw new Error("tenant cannot transition to active from current state");
      }
      const changed = await tx.organization.updateMany({
        where: {
          id: organizationId,
          status: "PENDING_SETUP",
          deletedAt: null,
        },
        data: { status: "ACTIVE" },
      });
      if (changed.count === 1) {
        const context = requireTenantContext();
        await this.audit.recordInTransaction(tx, {
          actorId: event.actorUserId ?? (context.userId || undefined),
          actorType: event.actorUserId ? "user" : "system",
          eventType: "tenant.provisioned",
          category: "ORGANIZATION",
          severity: "MEDIUM",
          resourceType: "Organization",
          resourceId: organizationId,
        });
      }
    });
  }
}
