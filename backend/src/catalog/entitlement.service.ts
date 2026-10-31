import {
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { OrganizationPlan, Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withOrganizationTransaction, withTenantTransaction } from "../database/with-tenant-transaction";

export type EntitlementType = "feature" | "quota" | "rate_limit";
export type EffectiveEntitlements = Record<EntitlementType, Record<string, string>>;

function emptyEntitlements(): EffectiveEntitlements {
  return { feature: {}, quota: {}, rate_limit: {} };
}

@Injectable()
export class EntitlementService {
  constructor(private readonly prisma: PrismaService) {}

  resolveCurrent(): Promise<EffectiveEntitlements> {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, (tx) =>
      this.resolveInTransaction(tx, organizationId),
    );
  }

  async resolveForOrganizationSlug(slug: string): Promise<EffectiveEntitlements> {
    const organization = await this.prisma.organization.findFirst({
      where: { slug, status: "ACTIVE", deletedAt: null },
      select: { id: true },
    });
    if (!organization) throw new ForbiddenException("Organization is unavailable");
    return withOrganizationTransaction(this.prisma, organization.id, (tx) =>
      this.resolveInTransaction(tx, organization.id),
    );
  }

  async isFeatureEnabled(key: string): Promise<boolean> {
    const effective = await this.resolveCurrent();
    return effective.feature[key] === "true";
  }

  async requireFeature(key: string): Promise<void> {
    if (!(await this.isFeatureEnabled(key))) {
      throw new ForbiddenException(`Feature '${key}' is not enabled for this plan`);
    }
  }

  async resolveInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<EffectiveEntitlements> {
    const organization = await tx.organization.findFirst({
      where: { id: organizationId, status: "ACTIVE", deletedAt: null },
      select: { plan: true },
    });
    if (!organization) throw new ForbiddenException("Organization is unavailable");
    const product = await tx.billingProduct.findUnique({
      where: { orgPlan: organization.plan as OrganizationPlan },
      select: { id: true, active: true },
    });
    if (!product?.active) {
      throw new ServiceUnavailableException("Plan entitlement catalog is unavailable");
    }
    const now = new Date();
    const [definitions, overrides] = await Promise.all([
      tx.productEntitlement.findMany({
        where: {
          productId: product.id,
          effectiveFrom: { lte: now },
          OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }],
        },
        orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
      }),
      tx.tenantEntitlementOverride.findMany({
        where: {
          organizationId,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        select: { entitlementType: true, entitlementKey: true, value: true },
      }),
    ]);
    const result = emptyEntitlements();
    for (const item of definitions) {
      if (!(item.entitlementType in result)) continue;
      const type = item.entitlementType as EntitlementType;
      result[type][item.entitlementKey] ??= item.value;
    }
    for (const item of overrides) {
      if (!(item.entitlementType in result)) continue;
      result[item.entitlementType as EntitlementType][item.entitlementKey] = item.value;
    }
    return result;
  }

  async quotaLimitInTransaction(
    tx: Prisma.TransactionClient,
    organizationId: string,
    key: string,
  ): Promise<number> {
    const entitlements = await this.resolveInTransaction(tx, organizationId);
    const raw = entitlements.quota[key] ?? entitlements.rate_limit[key];
    if (raw === undefined || !/^-?\d+$/.test(raw)) {
      throw new ServiceUnavailableException(`Quota '${key}' is not configured`);
    }
    const limit = Number(raw);
    if (!Number.isSafeInteger(limit) || limit < -1) {
      throw new ServiceUnavailableException(`Quota '${key}' is invalid`);
    }
    return limit;
  }
}
