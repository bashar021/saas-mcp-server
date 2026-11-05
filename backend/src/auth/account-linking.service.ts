import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Optional,
} from "@nestjs/common";
import type { MembershipRole, User } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import type { ResolvedMembership } from "./auth.service";
import { AuditService } from "../audit/audit.service";

export interface FindOrCreateResult {
  user: User;
  membership: ResolvedMembership;
  created: boolean;
}

@Injectable()
export class AccountLinkingService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  /** OAuth and magic-link identities may join only through an admin invitation. */
  async findOrCreateUserByEmail(
    email: string,
    name: string,
  ): Promise<FindOrCreateResult> {
    const normalizedEmail = email.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({
      where: { normalizedEmail },
    });
    if (existing && (existing.status === "SUSPENDED" || existing.status === "DEACTIVATED")) {
      throw new ForbiddenException("Account is not active");
    }
    if (existing?.status === "PENDING_VERIFICATION") {
      throw new ForbiddenException("Verify your company email before signing in");
    }
    if (existing) {
      const membership = await this.prisma.membership.findFirst({
        where: { userId: existing.id, status: "ACTIVE", organization: { status: "ACTIVE", deletedAt: null } },
        include: { organization: { select: { name: true, slug: true } } },
        orderBy: { joinedAt: "asc" },
      });
      if (membership) return { user: existing, membership, created: false };
    }

    const invitations = await this.prisma.invitation.findMany({
      where: {
        normalizedEmail,
        acceptedAt: null,
        expiresAt: { gt: new Date() },
        organization: { status: "ACTIVE", deletedAt: null },
      },
      select: { id: true, organizationId: true },
      take: 2,
    });
    if (invitations.length !== 1) {
      throw new ForbiddenException("An unexpired invitation is required to join");
    }
    return this.joinFromInvitation(email, name, normalizedEmail, invitations[0]!.id, existing);
  }

  /** SAML identifies a workspace; a new or rejoining identity still needs that workspace's invitation. */
  async findOrCreateUserForOrganization(
    email: string,
    name: string,
    organizationId: string,
    role: MembershipRole,
  ): Promise<FindOrCreateResult> {
    const normalizedEmail = email.toLowerCase().trim();
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { name: true, slug: true, status: true, deletedAt: true },
    });
    if (organization.status !== "ACTIVE" || organization.deletedAt) {
      throw new ForbiddenException("Workspace is not active");
    }

    const existing = await this.prisma.user.findUnique({ where: { normalizedEmail } });
    if (existing && (existing.status === "SUSPENDED" || existing.status === "DEACTIVATED")) {
      throw new ForbiddenException("Account is not active");
    }
    if (existing?.status === "PENDING_VERIFICATION") {
      throw new ForbiddenException("Verify your company email before signing in");
    }
    if (existing) {
      const membership = await this.prisma.membership.findUnique({
        where: { userId_organizationId: { userId: existing.id, organizationId } },
        include: { organization: { select: { name: true, slug: true, status: true, deletedAt: true } } },
      });
      if (membership?.status === "ACTIVE" && membership.organization.status === "ACTIVE" && !membership.organization.deletedAt) {
        const updated = await this.prisma.membership.update({
          where: { id: membership.id },
          data: { role },
          include: { organization: { select: { name: true, slug: true } } },
        });
        return { user: existing, membership: updated, created: false };
      }
    }

    const invitation = await this.prisma.invitation.findFirst({
      where: {
        organizationId,
        normalizedEmail,
        acceptedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    if (!invitation) throw new ForbiddenException("An unexpired workspace invitation is required");
    return this.joinFromInvitation(email, name, normalizedEmail, invitation.id, existing);
  }

  private async joinFromInvitation(
    email: string,
    name: string,
    normalizedEmail: string,
    invitationId: string,
    knownUser: User | null,
    ssoRole?: MembershipRole,
  ): Promise<FindOrCreateResult> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "invitations" WHERE id = ${invitationId}::uuid FOR UPDATE`;
      const invitation = await tx.invitation.findFirst({
        where: {
          id: invitationId,
          normalizedEmail,
          acceptedAt: null,
          expiresAt: { gt: new Date() },
          organization: { status: "ACTIVE", deletedAt: null },
        },
        include: {
          organization: { select: { name: true, slug: true } },
        },
      });
      if (!invitation) throw new ConflictException("Invitation is invalid or already accepted");

      const currentUser = await tx.user.findUnique({ where: { normalizedEmail } });
      if (currentUser && (currentUser.status === "SUSPENDED" || currentUser.status === "DEACTIVATED")) {
        throw new ForbiddenException("Account is not active");
      }
      const created = !currentUser;
      const user = currentUser ?? knownUser ?? await tx.user.create({
        data: {
          email,
          normalizedEmail,
          name,
          status: "ACTIVE",
          emailVerified: true,
          emailVerifiedAt: new Date(),
        },
      });
      const priorMembership = await tx.membership.findUnique({
        where: { userId_organizationId: { userId: user.id, organizationId: invitation.organizationId } },
      });
      const joinedAt = new Date();
      const membership = priorMembership
        ? await tx.membership.update({
            where: { id: priorMembership.id },
            data: {
              role: ssoRole ?? invitation.role,
              status: "ACTIVE",
              invitedBy: invitation.invitedByUserId,
              invitedAt: invitation.createdAt,
              joinedAt,
            },
            include: { organization: { select: { name: true, slug: true } } },
          })
        : await tx.membership.create({
            data: {
              userId: user.id,
              organizationId: invitation.organizationId,
              role: ssoRole ?? invitation.role,
              status: "ACTIVE",
              invitedBy: invitation.invitedByUserId,
              invitedAt: invitation.createdAt,
              joinedAt,
            },
            include: { organization: { select: { name: true, slug: true } } },
          });

      const claimed = await tx.invitation.updateMany({
        where: { id: invitation.id, acceptedAt: null, expiresAt: { gt: new Date() } },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count !== 1) throw new ConflictException("Invitation has already been accepted");

      await this.audit?.recordForOrganizationInTransaction(tx, invitation.organizationId, {
        actorId: user.id,
        actorType: "user",
        eventType: created ? "identity.registered" : "membership.invitation_accepted",
        category: created ? "AUTH" : "MEMBERSHIP",
        severity: "MEDIUM",
        resourceType: "membership",
        resourceId: membership.id,
        metadata: { authMethod: ssoRole ? "saml" : "federated", role: membership.role },
      });
      return {
        user,
        membership: {
          organizationId: membership.organizationId,
          role: membership.role,
          organization: membership.organization,
        },
        created,
      };
    });
  }
}
