import { ForbiddenException, Injectable, Optional } from "@nestjs/common";
import type { MembershipRole, User } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import type { ResolvedMembership } from "./auth.service";
import { generateOrgSlug } from "./org-slug.util";
import { AuditService } from "../audit/audit.service";

export interface FindOrCreateResult {
  user: User;
  membership: ResolvedMembership;
  created: boolean;
}

/**
 * AM plan sections 5/6/8 (Account Linking Strategy): the ONE find-or-create
 * path shared by OAuth, SAML, and Magic Link — "reuse AUTH tables... do not
 * create another user store" means these three identity-establishing flows
 * must converge on the exact same user/organization creation logic AUTH's own
 * self-registration (AuthService.register) uses, not three near-duplicates.
 * A brand-new email always creates a new User + personal Organization +
 * OWNER Membership, exactly mirroring AuthService.register's transaction.
 */
@Injectable()
export class AccountLinkingService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  /**
   * `email` here is ALREADY VERIFIED by the caller's own protocol (the IdP's
   * OIDC `email_verified` claim, the SAML assertion's issuing IdP, or the
   * magic-link email round-trip itself) — this method trusts it and marks the
   * resulting user ACTIVE/emailVerified immediately, unlike password
   * registration's PENDING_VERIFICATION state (which exists because *that*
   * flow has no independent proof the email address is reachable yet).
   */
  async findOrCreateUserByEmail(
    email: string,
    name: string,
  ): Promise<FindOrCreateResult> {
    const normalizedEmail = email.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({
      where: { normalizedEmail },
    });

    if (existing) {
      if (
        existing.status === "SUSPENDED" ||
        existing.status === "DEACTIVATED"
      ) {
        throw new ForbiddenException("Account is not active");
      }
      const membership = await this.prisma.membership.findFirst({
        where: { userId: existing.id, status: "ACTIVE" },
        include: { organization: { select: { name: true, slug: true } } },
        orderBy: { joinedAt: "asc" },
      });
      if (!membership) {
        throw new ForbiddenException("No active organization membership");
      }
      return { user: existing, membership, created: false };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const newUser = await tx.user.create({
        data: {
          email,
          normalizedEmail,
          name,
          status: "ACTIVE",
          emailVerified: true,
          emailVerifiedAt: new Date(),
        },
      });
      const organization = await tx.organization.create({
        data: {
          name: `${name}'s Organization`,
          slug: generateOrgSlug(name),
          status: "ACTIVE",
          plan: "FREE",
        },
      });
      const membership = await tx.membership.create({
        data: {
          userId: newUser.id,
          organizationId: organization.id,
          role: "OWNER",
          status: "ACTIVE",
          joinedAt: new Date(),
        },
        include: { organization: { select: { name: true, slug: true } } },
      });
      await this.audit?.recordForOrganizationInTransaction(tx, organization.id, {
        actorId: newUser.id,
        actorType: "user",
        eventType: "identity.registered",
        category: "AUTH",
        severity: "MEDIUM",
        resourceType: "organization",
        resourceId: organization.id,
        metadata: { authMethod: "federated" },
      });
      return { user: newUser, membership };
    });

    return { ...result, created: true };
  }

  /**
   * AM plan section 6 "JIT Provisioning": the SAML-specific variant — the
   * organization is already fixed by which org's SsoConfiguration matched
   * the request (an `SsoConfiguration` is unique per organization), so
   * unlike `findOrCreateUserByEmail` this never creates a NEW organization;
   * it only ensures the user (globally) and their Membership in THIS
   * specific organization exist, with the role the IdP's group claims map
   * to. An existing user's role is re-synced on every login (the plan's
   * "map IdP groups to MCP roles" JIT behavior), not just set once.
   */
  async findOrCreateUserForOrganization(
    email: string,
    name: string,
    organizationId: string,
    role: MembershipRole,
  ): Promise<FindOrCreateResult> {
    const normalizedEmail = email.toLowerCase().trim();
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { name: true, slug: true },
    });

    let user = await this.prisma.user.findUnique({
      where: { normalizedEmail },
    });
    const created = !user;
    if (!user) {
      user = await this.prisma.user.create({
        data: {
          email,
          normalizedEmail,
          name,
          status: "ACTIVE",
          emailVerified: true,
          emailVerifiedAt: new Date(),
        },
      });
    } else if (user.status === "SUSPENDED" || user.status === "DEACTIVATED") {
      throw new ForbiddenException("Account is not active");
    }

    const membership = await this.prisma.membership.upsert({
      where: { userId_organizationId: { userId: user.id, organizationId } },
      create: {
        userId: user.id,
        organizationId,
        role,
        status: "ACTIVE",
        joinedAt: new Date(),
      },
      update: { role },
    });

    return {
      user,
      membership: { ...membership, organization },
      created,
    };
  }
}
