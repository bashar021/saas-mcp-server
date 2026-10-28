import { ForbiddenException, Injectable } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { PrismaService } from "../database/prisma.service";
import {
  getTenantContext,
  requireTenantContext,
  runWithTenant,
  type TenantContext,
  type TenantResolutionSource,
} from "../database/tenant-context.store";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class TenantContextService {
  constructor(private readonly prisma: PrismaService) {}

  /** Public scope is null; undefined means no adapter installed a context. */
  getContext(): TenantContext | null | undefined {
    return getTenantContext();
  }

  requireContext(): TenantContext {
    return requireTenantContext();
  }

  requireOrganizationId(): string {
    return requireTenantContext().organizationId;
  }

  /**
   * Hydrate the tenant only from an identity already verified by AuthGuard.
   * Organization status is read authoritatively on each request until REDIS
   * provides a reviewed bounded-staleness cache.
   */
  async resolvePrincipal(
    principal: AuthenticatedUser,
    resolvedVia: Extract<TenantResolutionSource, "jwt" | "api_key">,
  ): Promise<TenantContext> {
    if (!UUID_PATTERN.test(principal.organizationId)) {
      throw new ForbiddenException("Organization is not active");
    }

    const organization = await this.prisma.organization.findUnique({
      where: { id: principal.organizationId },
      select: { id: true, slug: true, plan: true, status: true },
    });

    // Same denial for missing and inactive organizations avoids exposing which
    // organization identifiers exist to a caller.
    if (!organization || organization.status !== "ACTIVE") {
      throw new ForbiddenException("Organization is not active");
    }

    return Object.freeze({
      organizationId: organization.id,
      orgSlug: organization.slug,
      orgPlan: organization.plan,
      orgStatus: organization.status,
      userId: principal.userId,
      role: principal.role,
      resolvedVia,
      resolvedAt: Date.now(),
    });
  }

  /**
   * Establish a context for trusted internal work (for a future JOBS worker).
   * The ID must come from the authenticated/durable job envelope, never HTTP
   * request data. The callback still must use withTenantTransaction for DB work.
   */
  async runForOrganization<T>(
    organizationId: string,
    work: (context: TenantContext) => Promise<T>,
  ): Promise<T> {
    if (!UUID_PATTERN.test(organizationId)) {
      throw new ForbiddenException("Organization is not active");
    }

    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, slug: true, plan: true, status: true },
    });
    if (!organization || organization.status !== "ACTIVE") {
      throw new ForbiddenException("Organization is not active");
    }

    const context: TenantContext = Object.freeze({
      organizationId: organization.id,
      orgSlug: organization.slug,
      orgPlan: organization.plan,
      orgStatus: organization.status,
      userId: "system",
      role: "SYSTEM",
      resolvedVia: "job",
      resolvedAt: Date.now(),
    });
    return runWithTenant(context, () => work(context));
  }
}
