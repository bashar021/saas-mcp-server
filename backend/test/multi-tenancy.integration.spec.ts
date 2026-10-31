import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { createDecipheriv, randomUUID } from "node:crypto";
import { PrismaService } from "../src/database/prisma.service";
import { OrganizationsService } from "../src/organizations/organizations.service";
import type { AuthenticatedUser } from "../src/auth/interfaces/authenticated-user.interface";
import { AuthService } from "../src/auth/auth.service";
import { TokenService } from "../src/auth/token.service";
import { JwtVerificationService } from "../src/auth/jwt-verification.service";
import { SessionService } from "../src/session/session.service";
import { MetricsService } from "../src/observability/metrics/metrics.service";
import { AuthMetricsService } from "../src/auth/auth-metrics.service";
import { ApiKeyService } from "../src/auth/api-key/api-key.service";
import { EmailDeliveryService } from "../src/email/email-delivery.service";
import { OutboxService } from "../src/jobs/outbox.service";
import { loadEnvironment } from "../src/config/environment";
import { runWithTenant } from "../src/database/tenant-context.store";

describe("MT organization memberships and invitations (live database)", () => {
  let prisma: PrismaService;
  let service: OrganizationsService;
  let auth: AuthService;
  let ownerId: string;
  let ownerEmail: string;
  let memberId: string;
  let memberEmail: string;
  let outsiderId: string;
  let outsiderEmail: string;
  let ownerOrgId: string;
  let foreignOrgId: string;
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  async function invitationToken(organizationId: string, actorUserId: string) {
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: {
        organizationId,
        actorUserId,
        eventType: "email.delivery.requested",
      },
      orderBy: { createdAt: "desc" },
    });
    const payload = event.payload as {
      version: 1;
      iv: string;
      tag: string;
      ciphertext: string;
    };
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(loadEnvironment().EMAIL_PAYLOAD_ENCRYPTION_KEY, "hex"),
      Buffer.from(payload.iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
    const clear = Buffer.concat([
      decipher.update(Buffer.from(payload.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
    return (JSON.parse(clear) as { data: { token: string } }).data.token;
  }

  const principal = (
    userId: string,
    organizationId: string,
    role: AuthenticatedUser["role"],
  ): AuthenticatedUser => ({
    userId,
    organizationId,
    role,
    sessionId: randomUUID(),
    email:
      userId === ownerId
        ? ownerEmail
        : userId === memberId
          ? memberEmail
          : outsiderEmail,
  });

  const inTenant = <T>(user: AuthenticatedUser, work: () => T): T =>
    runWithTenant(
      {
        organizationId: user.organizationId,
        orgSlug: "integration-test",
        orgPlan: "FREE",
        orgStatus: "ACTIVE",
        userId: user.userId,
        role: user.role,
        resolvedVia: "jwt",
        resolvedAt: Date.now(),
      },
      work,
    );

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    process.env.SESSION_IDLE_TIMEOUT_MS = "1800000";
    const jwt = new JwtVerificationService();
    const tokens = new TokenService(jwt);
    await tokens.onModuleInit();
    const metrics = new MetricsService();
    metrics.onModuleInit();
    const authMetrics = new AuthMetricsService(metrics);
    service = new OrganizationsService(
      prisma,
      new ApiKeyService(prisma, authMetrics),
      new EmailDeliveryService(new OutboxService(prisma)),
    );

    auth = new AuthService(
      prisma,
      tokens,
      undefined as never,
      new SessionService(prisma),
      authMetrics,
    );
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const users = await Promise.all([
      prisma.user.create({
        data: {
          email: `owner-${suffix}@example.test`,
          normalizedEmail: `owner-${suffix}@example.test`,
          name: "MT owner",
          status: "ACTIVE",
          emailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `member-${suffix}@example.test`,
          normalizedEmail: `member-${suffix}@example.test`,
          name: "MT member",
          status: "ACTIVE",
          emailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `outsider-${suffix}@example.test`,
          normalizedEmail: `outsider-${suffix}@example.test`,
          name: "MT outsider",
          status: "ACTIVE",
          emailVerified: true,
        },
      }),
    ]);
    [ownerId, memberId, outsiderId] = users.map(({ id }) => id);
    ownerEmail = users[0].email;
    memberEmail = users[1].email;
    outsiderEmail = users[2].email;
    createdUserIds.push(...users.map(({ id }) => id));
    const orgs = await Promise.all([
      prisma.organization.create({
        data: {
          name: "MT owner org",
          slug: `mt-owner-${suffix}`,
          status: "ACTIVE",
        },
      }),
      prisma.organization.create({
        data: {
          name: "MT foreign org",
          slug: `mt-foreign-${suffix}`,
          status: "ACTIVE",
        },
      }),
    ]);
    [ownerOrgId, foreignOrgId] = orgs.map(({ id }) => id);
    createdOrgIds.push(...orgs.map(({ id }) => id));
    await prisma.membership.create({
      data: {
        userId: ownerId,
        organizationId: ownerOrgId,
        role: "OWNER",
        status: "ACTIVE",
        joinedAt: new Date(),
      },
    });
    await prisma.membership.create({
      data: {
        userId: ownerId,
        organizationId: foreignOrgId,
        role: "OWNER",
        status: "ACTIVE",
        joinedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await prisma.invitation.deleteMany({
      where: { organizationId: { in: createdOrgIds } },
    });
    await prisma.apiKey.deleteMany({
      where: { organizationId: { in: createdOrgIds } },
    });
    await prisma.membership.deleteMany({
      where: { organizationId: { in: createdOrgIds } },
    });
    await prisma.organization.deleteMany({
      where: { id: { in: createdOrgIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await prisma.$disconnect();
  });

  it("lets one identity join multiple organizations and enforces membership on organization reads", async () => {
    const owner = principal(ownerId, ownerOrgId, "OWNER");
    const firstInvitation = await service.inviteMember(
      owner,
      ownerOrgId,
      memberEmail,
    );
    await service.acceptInvitation(
      principal(memberId, ownerOrgId, "MEMBER"),
      await invitationToken(ownerOrgId, ownerId),
    );
    const newOrg = await service.create(owner, "Second organization");
    createdOrgIds.push(newOrg.id);
    const invitation = await service.inviteMember(
      owner,
      newOrg.id,
      memberEmail,
    );
    await service.acceptInvitation(
      principal(memberId, ownerOrgId, "OWNER"),
      await invitationToken(newOrg.id, ownerId),
    );
    const memberships = await inTenant(
      principal(memberId, ownerOrgId, "MEMBER"),
      () => service.listForUser(memberId),
    );
    expect(memberships.map(({ organization }) => organization.id)).toEqual(
      expect.arrayContaining([ownerOrgId, newOrg.id]),
    );
    await expect(
      inTenant(principal(outsiderId, newOrg.id, "MEMBER"), () =>
        service.getForUser(outsiderId, newOrg.id),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      auth.switchOrganization(outsiderId, newOrg.id, randomUUID(), {
        ipAddress: "127.0.0.1",
        userAgent: "mt-test",
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const switched = await auth.switchOrganization(
      memberId,
      newOrg.id,
      randomUUID(),
      { ipAddress: "127.0.0.1", userAgent: "mt-test" },
    );
    expect(switched.kind).toBe("success");
    if (switched.kind === "success")
      expect(switched.loginResult.organization.id).toBe(newOrg.id);
  });

  it("rejects an invitation whose email does not match the authenticated account", async () => {
    const owner = principal(ownerId, ownerOrgId, "OWNER");
    const invitation = await service.inviteMember(
      owner,
      foreignOrgId,
      `nobody-${Date.now()}@example.test`,
    );
    await expect(
      service.acceptInvitation(
        principal(outsiderId, foreignOrgId, "MEMBER"),
        await invitationToken(foreignOrgId, ownerId),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("rejects a member ID that belongs only to a different organization", async () => {
    const invitation = await service.inviteMember(
      principal(ownerId, foreignOrgId, "OWNER"),
      foreignOrgId,
      outsiderEmail,
    );
    await service.acceptInvitation(
      principal(outsiderId, foreignOrgId, "MEMBER"),
      await invitationToken(foreignOrgId, ownerId),
    );
    await expect(
      service.updateMemberRole(
        principal(ownerId, ownerOrgId, "OWNER"),
        ownerOrgId,
        outsiderId,
        "VIEWER",
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.removeMember(
        principal(ownerId, ownerOrgId, "OWNER"),
        ownerOrgId,
        outsiderId,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("manages masked organization API keys without allowing cross-org key IDs", async () => {
    const owner = principal(ownerId, ownerOrgId, "OWNER");
    const created = await service.createApiKey(owner, ownerOrgId, {
      name: "MT scoped key",
      permissions: ["tool:execute"],
    });
    const listed = await service.listApiKeys(owner, ownerOrgId);
    expect(listed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: created.id, keyPrefix: created.prefix }),
      ]),
    );
    expect(listed.find(({ id }) => id === created.id)).not.toHaveProperty(
      "key",
    );

    const otherOrgKey = await service.createApiKey(
      principal(ownerId, foreignOrgId, "OWNER"),
      foreignOrgId,
      { name: "Foreign key", permissions: ["tool:execute"] },
    );
    await expect(
      service.updateApiKey(owner, ownerOrgId, otherOrgKey.id, {
        name: "cross-org",
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const updated = await service.updateApiKey(owner, ownerOrgId, created.id, {
      name: "Updated scoped key",
      permissions: ["tool:execute", "tool:manage"],
    });
    expect(updated).toMatchObject({
      name: "Updated scoped key",
      permissions: ["tool:execute", "tool:manage"],
    });
    await service.revokeApiKey(owner, ownerOrgId, created.id);
    expect(
      (await service.listApiKeys(owner, ownerOrgId)).find(
        ({ id }) => id === created.id,
      )?.revokedAt,
    ).not.toBeNull();
  });
});
