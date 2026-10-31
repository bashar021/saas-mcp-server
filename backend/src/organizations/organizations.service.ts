import { createHash, randomBytes } from "node:crypto";
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type { MembershipRole, Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import {
  ApiKeyService,
  type CreatedApiKey,
} from "../auth/api-key/api-key.service";
import type { CreateApiKeyDto } from "../auth/api-key/dto/create-api-key.dto";
import { generateOrgSlug } from "../auth/org-slug.util";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { hasRolePermission, isPermission, rolePermissions } from "../rbac/permissions";
import { EmailDeliveryService } from "../email/email-delivery.service";
import { OutboxService } from "../jobs/outbox.service";
import { loadEnvironment } from "../config/environment";
import { QuotaService } from "../quotas/quota.service";
import { EntitlementService } from "../catalog/entitlement.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withOrganizationTransaction, withTenantTransaction } from "../database/with-tenant-transaction";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly apiKeys: ApiKeyService,
    @Optional() private readonly email?: EmailDeliveryService,
    @Optional() private readonly outbox?: OutboxService,
    @Optional() private readonly quotas?: QuotaService,
    @Optional() private readonly entitlements?: EntitlementService,
  ) {}

  async create(user: AuthenticatedUser, name: string) {
    const organization = await this.prisma.$transaction(async (tx) => {
      const created = await tx.organization.create({
        data: {
          name: name.trim(),
          slug: generateOrgSlug(name),
          status: loadEnvironment().JOBS_ENABLED
            ? "PENDING_SETUP"
            : "ACTIVE",
          plan: "FREE",
        },
      });
      await tx.membership.create({
        data: {
          userId: user.userId,
          organizationId: created.id,
          role: "OWNER",
          status: "ACTIVE",
          joinedAt: new Date(),
        },
      });
      await this.outbox?.recordForVerifiedOrganizationInTransaction(tx, {
        eventType: "tenant.provision",
        schemaVersion: 1,
        organizationId: created.id,
        actorUserId: user.userId,
        payload: { organizationId: created.id },
      });
      return created;
    });
    return { ...organization, role: "OWNER" as const };
  }

  listForUser(userId: string, organizationId?: string) {
    if (requireTenantContext().userId !== userId) throw new NotFoundException("Organization not found");
    return this.prisma.membership.findMany({
      where: {
        userId,
        ...(organizationId ? { organizationId } : {}),
        status: "ACTIVE",
        organization: { status: "ACTIVE", deletedAt: null },
      },
      select: {
        role: true,
        joinedAt: true,
        organization: {
          select: {
            id: true,
            name: true,
            slug: true,
            plan: true,
            status: true,
            createdAt: true,
          },
        },
      },
      orderBy: [{ joinedAt: "asc" }, { organizationId: "asc" }],
    });
  }

  async getForUser(userId: string, organizationId: string) {
    const context = requireTenantContext();
    if (context.organizationId !== organizationId || context.userId !== userId) throw new NotFoundException("Organization not found");
    return withTenantTransaction(this.prisma, async (tx) => {
      await this.requireActiveMembership(userId, organizationId, tx);
      const organization = await tx.organization.findFirst({
        where: { id: organizationId, status: "ACTIVE", deletedAt: null },
        select: {
          id: true, name: true, slug: true, plan: true, status: true, createdAt: true, updatedAt: true,
          _count: { select: { memberships: { where: { status: "ACTIVE" } } } },
        },
      });
      if (!organization) throw new NotFoundException("Organization not found");
      return organization;
    });
  }

  async update(user: AuthenticatedUser, organizationId: string, name: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await this.requireManager(user, organizationId, tx);
      return tx.organization.update({
        where: { id: organizationId },
        data: { name: name.trim() },
        select: {
          id: true,
          name: true,
          slug: true,
          plan: true,
          status: true,
          updatedAt: true,
        },
      });
    });
  }

  async deactivate(user: AuthenticatedUser, organizationId: string) {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await this.requireOwner(user, organizationId, tx);
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${organizationId}, true)`;
      const organization = await tx.organization.findFirst({
        where: { id: organizationId, status: "ACTIVE", deletedAt: null },
        select: { id: true },
      });
      if (!organization) throw new NotFoundException("Organization not found");
      await tx.organization.update({
        where: { id: organizationId },
        data: { status: "DEACTIVATED", deletedAt: now },
      });
      await tx.session.updateMany({
        where: { organizationId, revokedAt: null },
        data: { revokedAt: now, revokedReason: "organization_deactivated" },
      });
      await tx.refreshToken.updateMany({
        where: { organizationId, revokedAt: null },
        data: { revokedAt: now, revokeReason: "organization_deactivated" },
      });
      await tx.apiKey.updateMany({
        where: { organizationId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.invitation.updateMany({
        where: { organizationId, acceptedAt: null, expiresAt: { gt: now } },
        data: { expiresAt: now },
      });
      await tx.auditEvent.create({
        data: { organizationId, actorId: user.userId, actorType: "user", eventType: "organization.deactivated", category: "ORGANIZATION", resourceType: "organization", resourceId: organizationId },
      });
      await this.outbox?.recordForVerifiedOrganizationInTransaction(tx, {
        eventType: "tenant.deactivated", schemaVersion: 1, organizationId, actorUserId: user.userId, payload: { organizationId },
      });
    });
    return { id: organizationId, status: "DEACTIVATED" as const };
  }

  async suspend(user: AuthenticatedUser, organizationId: string, reason?: string) {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await this.requireOwner(user, organizationId, tx);
      const org = await tx.organization.findFirst({ where: { id: organizationId, deletedAt: null }, select: { status: true } });
      if (!org) throw new NotFoundException("Organization not found");
      if (org.status === "SUSPENDED") return { id: organizationId, status: org.status };
      if (org.status !== "ACTIVE") throw new ConflictException("Organization cannot be suspended from its current state");
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${organizationId}, true)`;
      await tx.organization.update({ where: { id: organizationId }, data: { status: "SUSPENDED" } });
      await tx.session.updateMany({ where: { organizationId, revokedAt: null }, data: { revokedAt: now, revokedReason: "organization_suspended" } });
      await tx.refreshToken.updateMany({ where: { organizationId, revokedAt: null }, data: { revokedAt: now, revokeReason: "organization_suspended" } });
      await tx.apiKey.updateMany({ where: { organizationId, revokedAt: null }, data: { revokedAt: now } });
      await tx.invitation.updateMany({ where: { organizationId, acceptedAt: null, expiresAt: { gt: now } }, data: { expiresAt: now } });
      await tx.auditEvent.create({ data: { organizationId, actorId: user.userId, actorType: "user", eventType: "organization.suspended", category: "ORGANIZATION", severity: "MEDIUM", resourceType: "organization", resourceId: organizationId, metadata: reason ? { reasonCode: reason.slice(0, 128) } : {} } });
      await this.outbox?.recordForVerifiedOrganizationInTransaction(tx, { eventType: "tenant.suspended", schemaVersion: 1, organizationId, actorUserId: user.userId, payload: { organizationId } });
      return { id: organizationId, status: "SUSPENDED" as const };
    });
  }

  async reactivate(user: AuthenticatedUser, organizationId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await this.requireOwner(user, organizationId, tx);
      const org = await tx.organization.findUnique({ where: { id: organizationId }, select: { status: true, deletedAt: true } });
      if (!org || org.status === "DEACTIVATED") throw new NotFoundException("Organization not found");
      if (org.status === "ACTIVE") return { id: organizationId, status: "ACTIVE" as const };
      if (org.status !== "SUSPENDED") throw new ConflictException("Organization cannot be reactivated from its current state");
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${organizationId}, true)`;
      await tx.organization.update({ where: { id: organizationId }, data: { status: "ACTIVE", deletedAt: null } });
      await tx.auditEvent.create({ data: { organizationId, actorId: user.userId, actorType: "user", eventType: "organization.reactivated", category: "ORGANIZATION", resourceType: "organization", resourceId: organizationId } });
      await this.outbox?.recordForVerifiedOrganizationInTransaction(tx, { eventType: "tenant.reactivated", schemaVersion: 1, organizationId, actorUserId: user.userId, payload: { organizationId } });
      return { id: organizationId, status: "ACTIVE" as const };
    });
  }

  async exportData(user: AuthenticatedUser, organizationId: string) {
    const membership = await this.requireActiveMembership(user.userId, organizationId);
    if (membership.role !== "OWNER") throw new ForbiddenException("Only the organization owner may export tenant data");
    if (!this.entitlements) throw new ForbiddenException("Data export is unavailable");
    return withOrganizationTransaction(this.prisma, organizationId, async (tx) => {
      await this.entitlements!.requireFeature("data_export");
      const organization = await tx.organization.findFirst({ where: { id: organizationId, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true, slug: true, plan: true, createdAt: true } });
      if (!organization) throw new NotFoundException("Organization not found");
      const [memberships, backendServices, tools, privacyPolicies, auditEvents] = await Promise.all([
        tx.membership.findMany({ where: { organizationId }, take: 10_001, select: { role: true, status: true, createdAt: true, joinedAt: true, user: { select: { id: true, name: true, email: true, status: true } } } }),
        tx.backendService.findMany({ where: { organizationId }, take: 10_001, select: { id: true, name: true, slug: true, status: true, authMode: true, timeoutMs: true, createdAt: true } }),
        tx.tool.findMany({ where: { organizationId }, take: 10_001, include: { versions: { take: 100, orderBy: { version: "asc" }, select: { version: true, inputSchema: true, outputSchema: true, requestMapping: true, responseMapping: true, privacyPolicyKey: true, createdAt: true } }, accessPolicies: { select: { role: true, canExecute: true } } } }),
        tx.privacyPolicy.findMany({ where: { organizationId }, take: 10_001, include: { rules: { take: 1000 }, allowedFields: { take: 1000 } } }),
        tx.auditEvent.findMany({ where: { organizationId }, take: 10_001, orderBy: { createdAt: "desc" } }),
      ]);
      if ([memberships, backendServices, tools, privacyPolicies, auditEvents].some((rows) => rows.length > 10_000)) throw new ConflictException("Tenant export exceeds synchronous export limits");
      return { schemaVersion: 1, exportedAt: new Date().toISOString(), organization, memberships, backendServices, tools, privacyPolicies, auditEvents };
    });
  }

  async listMembers(user: AuthenticatedUser, organizationId: string) {
    const context = requireTenantContext();
    if (context.organizationId !== organizationId || context.userId !== user.userId) throw new NotFoundException("Organization not found");
    return withTenantTransaction(this.prisma, async (tx) => {
      await this.requireActiveMembership(user.userId, organizationId, tx);
      return tx.membership.findMany({
        where: { organizationId, status: "ACTIVE" },
        select: {
          userId: true, role: true, status: true, invitedAt: true, joinedAt: true, createdAt: true,
          user: { select: { name: true, email: true, status: true } },
        },
        orderBy: [{ joinedAt: "asc" }, { userId: "asc" }],
      });
    });
  }

  async inviteMember(
    actor: AuthenticatedUser,
    organizationId: string,
    email: string,
    requestedRole: MembershipRole = "MEMBER",
  ) {
    const normalizedEmail = this.normalizeEmail(email);
    const rawToken = randomBytes(32).toString("hex");
    const now = new Date();
    const invitation = await this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${organizationId}:${normalizedEmail}`}, 0))::text`;
      const actorMembership = await this.requireManager(
        actor,
        organizationId,
        tx,
      );
      if (requestedRole === "OWNER") {
        throw new ForbiddenException(
          "Owner invitations are not supported; transfer ownership explicitly",
        );
      }
      if (actorMembership.role === "ADMIN" && requestedRole === "ADMIN") {
        throw new ForbiddenException(
          "Only an owner can invite an administrator",
        );
      }
      const existingUser = await tx.user.findUnique({
        where: { normalizedEmail },
        select: { id: true },
      });
      if (existingUser) {
        const existingMembership = await tx.membership.findUnique({
          where: {
            userId_organizationId: {
              userId: existingUser.id,
              organizationId,
            },
          },
        });
        if (existingMembership?.status === "ACTIVE") {
          throw new ConflictException(
            "This user is already an active organization member",
          );
        }
      }
      const pending = await tx.invitation.findFirst({
        where: {
          organizationId,
          normalizedEmail,
          acceptedAt: null,
          expiresAt: { gt: now },
        },
        select: { id: true },
      });
      if (pending)
        throw new ConflictException(
          "A valid invitation already exists for this email",
        );
      if (this.quotas) {
        await this.quotas.assertResourceCapacity(
          tx,
          organizationId,
          "max_members",
          async (client) => {
            const [members, pendingInvitations] = await Promise.all([
              client.membership.count({ where: { organizationId, status: "ACTIVE" } }),
              client.invitation.count({
                where: { organizationId, acceptedAt: null, expiresAt: { gt: now } },
              }),
            ]);
            return members + pendingInvitations;
          },
        );
        await this.quotas.assertResourceCapacity(
          tx,
          organizationId,
          "max_invitations_pending",
          (client) => client.invitation.count({
            where: { organizationId, acceptedAt: null, expiresAt: { gt: now } },
          }),
        );
      }
      const created = await tx.invitation.create({
        data: {
          email: email.trim(),
          normalizedEmail,
          organizationId,
          role: requestedRole,
          invitedByUserId: actor.userId,
          tokenHash: this.hashToken(rawToken),
          expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
        },
        select: {
          id: true,
          email: true,
          role: true,
          expiresAt: true,
          createdAt: true,
        },
      });
      await this.writeOrganizationAudit(tx, organizationId, actor.userId, {
        eventType: "membership.invited",
        category: "MEMBERSHIP",
        resourceType: "invitation",
        resourceId: created.id,
        metadata: { newRole: requestedRole },
      });
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { name: true },
      });
      await this.email?.enqueue(
        tx,
        normalizedEmail,
        "invitation",
        { token: rawToken, organizationName: organization.name },
        { organizationId, actorUserId: actor.userId, verifiedOrganizationScope: true },
      );
      return created;
    });
    return invitation;
  }

  async acceptInvitation(user: AuthenticatedUser, rawToken: string) {
    const now = new Date();
    const tokenHash = this.hashToken(rawToken);
    return this.prisma.$transaction(async (tx) => {
      const invitation = await tx.invitation.findFirst({
        where: { tokenHash, acceptedAt: null, expiresAt: { gt: now } },
        include: {
          organization: {
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              deletedAt: true,
            },
          },
        },
      });
      if (
        !invitation ||
        invitation.normalizedEmail !== this.normalizeEmail(user.email) ||
        invitation.organization.status !== "ACTIVE" ||
        invitation.organization.deletedAt
      ) {
        throw new NotFoundException("Invitation not found or expired");
      }

      await this.lockOrganization(tx, invitation.organizationId);
      if (this.quotas) {
        await this.quotas.assertResourceCapacity(
          tx,
          invitation.organizationId,
          "max_members",
          async (client) => {
            const [members, pendingInvitations] = await Promise.all([
              client.membership.count({
                where: { organizationId: invitation.organizationId, status: "ACTIVE" },
              }),
              client.invitation.count({
                where: {
                  organizationId: invitation.organizationId,
                  acceptedAt: null,
                  expiresAt: { gt: now },
                },
              }),
            ]);
            return members + pendingInvitations;
          },
          0,
        );
      }

      const existing = await tx.membership.findUnique({
        where: {
          userId_organizationId: {
            userId: user.userId,
            organizationId: invitation.organizationId,
          },
        },
      });
      if (existing?.status === "ACTIVE")
        throw new ConflictException(
          "You are already a member of this organization",
        );

      const claimed = await tx.invitation.updateMany({
        where: { id: invitation.id, acceptedAt: null, expiresAt: { gt: now } },
        data: { acceptedAt: now },
      });
      if (claimed.count !== 1)
        throw new ConflictException("Invitation has already been accepted");

      const membership = existing
        ? await tx.membership.update({
            where: { id: existing.id },
            data: {
              role: invitation.role,
              status: "ACTIVE",
              invitedBy: invitation.invitedByUserId,
              invitedAt: invitation.createdAt,
              joinedAt: now,
            },
          })
        : await tx.membership.create({
            data: {
              userId: user.userId,
              organizationId: invitation.organizationId,
              role: invitation.role,
              status: "ACTIVE",
              invitedBy: invitation.invitedByUserId,
              invitedAt: invitation.createdAt,
              joinedAt: now,
            },
          });
      await this.writeOrganizationAudit(tx, invitation.organizationId, user.userId, {
        eventType: "membership.invitation_accepted",
        category: "MEMBERSHIP",
        resourceType: "membership",
        resourceId: membership.id,
        metadata: { newRole: invitation.role },
      });
      return {
        organization: {
          id: invitation.organization.id,
          name: invitation.organization.name,
          slug: invitation.organization.slug,
        },
        membership: {
          userId: membership.userId,
          organizationId: membership.organizationId,
          role: membership.role,
          status: membership.status,
          joinedAt: membership.joinedAt,
        },
      };
    });
  }

  async updateMemberRole(
    actor: AuthenticatedUser,
    organizationId: string,
    targetUserId: string,
    role: MembershipRole,
  ) {
    if (actor.userId === targetUserId)
      throw new ForbiddenException(
        "You cannot change your own organization role",
      );
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      const actorMembership = await this.requireManager(
        actor,
        organizationId,
        tx,
      );
      if (actorMembership.role === "ADMIN" && role === "OWNER")
        throw new ForbiddenException("Only an owner can assign the owner role");
      const target = await tx.membership.findUnique({
        where: {
          userId_organizationId: { userId: targetUserId, organizationId },
        },
      });
      if (!target || target.status !== "ACTIVE")
        throw new NotFoundException("Organization member not found");
      if (actorMembership.role === "ADMIN" && target.role === "OWNER")
        throw new ForbiddenException("Administrators cannot change an owner");
      if (target.role === "OWNER" && role !== "OWNER")
        await this.requireAnotherOwner(tx, organizationId, targetUserId);
      const updated = await tx.membership.update({
        where: { id: target.id },
        data: { role },
        select: {
          userId: true,
          organizationId: true,
          role: true,
          status: true,
          joinedAt: true,
        },
      });
      if (target.role !== role) {
        await this.writeOrganizationAudit(tx, organizationId, actor.userId, {
          eventType: "membership.role_changed",
          category: "MEMBERSHIP",
          resourceType: "membership",
          resourceId: target.id,
          metadata: { oldRole: target.role, newRole: role },
        });
      }
      return updated;
    });
  }

  async removeMember(
    actor: AuthenticatedUser,
    organizationId: string,
    targetUserId: string,
  ) {
    if (actor.userId === targetUserId)
      throw new ForbiddenException(
        "You cannot remove yourself from this organization",
      );
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      const actorMembership = await this.requireManager(
        actor,
        organizationId,
        tx,
      );
      const target = await tx.membership.findUnique({
        where: {
          userId_organizationId: { userId: targetUserId, organizationId },
        },
      });
      if (!target || target.status !== "ACTIVE")
        throw new NotFoundException("Organization member not found");
      if (actorMembership.role === "ADMIN" && target.role === "OWNER")
        throw new ForbiddenException("Administrators cannot remove an owner");
      if (target.role === "OWNER")
        await this.requireAnotherOwner(tx, organizationId, targetUserId);
      await tx.membership.update({
        where: { id: target.id },
        data: { status: "REMOVED" },
      });
      await this.writeOrganizationAudit(tx, organizationId, actor.userId, {
        eventType: "membership.removed",
        category: "MEMBERSHIP",
        resourceType: "membership",
        resourceId: target.id,
        metadata: { oldRole: target.role },
      });
      const now = new Date();
      const sessions = await tx.session.findMany({
        where: { userId: targetUserId, organizationId, revokedAt: null },
        select: { id: true },
      });
      const sessionIds = sessions.map(({ id }) => id);
      if (sessionIds.length) {
        await tx.session.updateMany({
          where: { id: { in: sessionIds } },
          data: { revokedAt: now, revokedReason: "membership_removed" },
        });
        await tx.refreshToken.updateMany({
          where: { sessionId: { in: sessionIds }, revokedAt: null },
          data: { revokedAt: now, revokeReason: "membership_removed" },
        });
      }
      await tx.apiKey.updateMany({
        where: {
          organizationId,
          createdByUserId: targetUserId,
          revokedAt: null,
        },
        data: { revokedAt: now },
      });
      return {
        userId: targetUserId,
        organizationId,
        status: "REMOVED" as const,
      };
    });
  }

  async listApiKeys(user: AuthenticatedUser, organizationId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await this.requireManager(user, organizationId, tx);
      return this.apiKeys.list(organizationId, tx);
    });
  }

  async createApiKey(
    user: AuthenticatedUser,
    organizationId: string,
    input: CreateApiKeyDto,
  ): Promise<CreatedApiKey> {
    this.assertApiKeyGrantSubset(user, input.permissions ?? []);
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await this.requireManager(user, organizationId, tx);
      if (this.quotas) {
        await this.quotas.assertResourceCapacity(
          tx,
          organizationId,
          "max_api_keys",
          (client) => client.apiKey.count({ where: { organizationId, revokedAt: null } }),
        );
      }
      const created = await this.apiKeys.create(
        organizationId,
        user.userId,
        input.name,
        input.permissions ?? [],
        input.expiresAt,
        tx,
      );
      await this.writeOrganizationAudit(tx, organizationId, user.userId, {
        eventType: "api_key.created",
        category: "API_KEY",
        resourceType: "api_key",
        resourceId: created.id,
      });
      return created;
    });
  }

  async updateApiKey(
    user: AuthenticatedUser,
    organizationId: string,
    keyId: string,
    changes: { name?: string; permissions?: string[] },
  ) {
    if (changes.permissions) {
      this.assertApiKeyGrantSubset(user, changes.permissions);
    }
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await this.requireManager(user, organizationId, tx);
      const updated = await this.apiKeys.update(organizationId, keyId, changes, tx);
      await this.writeOrganizationAudit(tx, organizationId, user.userId, {
        eventType: "api_key.updated",
        category: "API_KEY",
        resourceType: "api_key",
        resourceId: keyId,
      });
      return updated;
    });
  }

  private assertApiKeyGrantSubset(
    user: AuthenticatedUser,
    requestedPermissions: string[],
  ): void {
    const roleGrants = new Set(rolePermissions(user.role));
    const callerGrants = user.permissions
      ? new Set(user.permissions.filter(isPermission))
      : roleGrants;
    if (
      requestedPermissions.some(
        (permission) =>
          !isPermission(permission) ||
          !roleGrants.has(permission) ||
          !callerGrants.has(permission),
      )
    ) {
      throw new ForbiddenException(
        "API keys cannot be granted permissions the caller does not hold",
      );
    }
  }

  async revokeApiKey(
    user: AuthenticatedUser,
    organizationId: string,
    keyId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await this.requireManager(user, organizationId, tx);
      const revoked = await this.apiKeys.revoke(organizationId, keyId, tx);
      await this.writeOrganizationAudit(tx, organizationId, user.userId, {
        eventType: "api_key.revoked",
        category: "API_KEY",
        resourceType: "api_key",
        resourceId: keyId,
      });
      return revoked;
    });
  }

  private async requireActiveMembership(
    userId: string,
    organizationId: string,
    client: Pick<Prisma.TransactionClient, "membership"> = this.prisma,
  ) {
    const membership = await client.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      include: { organization: { select: { status: true, deletedAt: true } } },
    });
    if (
      !membership ||
      membership.status !== "ACTIVE" ||
      membership.organization.status !== "ACTIVE" ||
      membership.organization.deletedAt
    ) {
      throw new NotFoundException("Organization not found");
    }
    return membership;
  }

  private async requireManager(
    user: AuthenticatedUser,
    organizationId: string,
    client: Pick<Prisma.TransactionClient, "membership"> = this.prisma,
  ) {
    const membership = await this.requireActiveMembership(
      user.userId,
      organizationId,
      client,
    );
    if (!hasRolePermission(membership.role, "membership:invite")) {
      await this.recordAuthorizationDenial(user.userId, organizationId, "membership:invite");
      throw new ForbiddenException("Organization administrator role required");
    }
    return membership;
  }

  private async requireOwner(
    user: AuthenticatedUser,
    organizationId: string,
    client: Pick<Prisma.TransactionClient, "membership"> = this.prisma,
  ) {
    const membership = await this.requireActiveMembership(
      user.userId,
      organizationId,
      client,
    );
    if (!hasRolePermission(membership.role, "organization:delete")) {
      await this.recordAuthorizationDenial(user.userId, organizationId, "organization:delete");
      throw new ForbiddenException("Organization owner role required");
    }
  }

  private async requireAnotherOwner(
    tx: Prisma.TransactionClient,
    organizationId: string,
    excludingUserId: string,
  ) {
    const owners = await tx.membership.count({
      where: {
        organizationId,
        status: "ACTIVE",
        role: "OWNER",
        userId: { not: excludingUserId },
      },
    });
    if (owners === 0)
      throw new ConflictException(
        "An organization must retain at least one active owner",
      );
  }

  private async lockOrganization(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${organizationId}, 0))::text`;
  }

  private async recordAuthorizationDenial(actorId: string, organizationId: string, permission: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${organizationId}, true)`;
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorId,
          actorType: "user",
          eventType: "authorization.denied",
          category: "AUTHORIZATION",
          severity: "MEDIUM",
          outcome: "DENIED",
          resourceType: "organization",
          resourceId: organizationId,
          metadata: { permission, decision: "deny" },
        },
      });
    });
  }

  private async writeOrganizationAudit(
    tx: Prisma.TransactionClient,
    organizationId: string,
    actorId: string,
    event: {
      eventType: string;
      category: "MEMBERSHIP" | "ORGANIZATION" | "API_KEY";
      resourceType: string;
      resourceId: string;
      metadata?: Record<string, string>;
    },
  ): Promise<void> {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${organizationId}, true)`;
    await tx.auditEvent.create({
      data: {
        organizationId,
        actorId,
        actorType: "user",
        eventType: event.eventType,
        category: event.category,
        resourceType: event.resourceType,
        resourceId: event.resourceId,
        metadata: event.metadata ?? {},
      },
    });
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }
}
