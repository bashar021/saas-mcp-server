import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../src/database/prisma.service";
import { SessionService } from "../src/session/session.service";

describe("SESSION architecture (live PostgreSQL)", () => {
  let prisma: PrismaService;
  let sessions: SessionService;
  let userId: string;
  let organizationId: string;

  beforeAll(async () => {
    process.env.SESSION_IDLE_TIMEOUT_MS = "1800000";
    prisma = new PrismaService();
    await prisma.$connect();
    sessions = new SessionService(prisma);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const organization = await prisma.organization.create({
      data: {
        name: "SESSION integration organization",
        slug: `session-it-${suffix}`,
        status: "ACTIVE",
      },
    });
    organizationId = organization.id;
    const user = await prisma.user.create({
      data: {
        email: `session-it-${suffix}@example.com`,
        normalizedEmail: `session-it-${suffix}@example.com`,
        name: "SESSION integration user",
        status: "ACTIVE",
        emailVerified: true,
      },
    });
    userId = user.id;
    await prisma.membership.create({
      data: {
        userId,
        organizationId,
        role: "OWNER",
        status: "ACTIVE",
        joinedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.organization.delete({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  it("detects concurrent refresh reuse and leaves no valid successor", async () => {
    const initialHash = `initial-${randomUUID()}`;
    const session = await sessions.create({
      userId,
      organizationId,
      role: "OWNER",
      orgSlug: "session-it",
      refreshTokenHash: initialHash,
      expiresAt: new Date(Date.now() + 86_400_000),
    });

    const attempts = await Promise.allSettled([
      sessions.rotateRefreshToken({
        currentHash: initialHash,
        newHash: `successor-a-${randomUUID()}`,
        newExpiresAt: new Date(Date.now() + 86_400_000),
      }),
      sessions.rotateRefreshToken({
        currentHash: initialHash,
        newHash: `successor-b-${randomUUID()}`,
        newExpiresAt: new Date(Date.now() + 86_400_000),
      }),
    ]);

    expect(
      attempts.filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    expect(attempts.filter(({ status }) => status === "rejected")).toHaveLength(
      1,
    );
    const persisted = await prisma.session.findUniqueOrThrow({
      where: { id: session.id },
      include: { refreshTokens: true },
    });
    expect(persisted.revokedReason).toBe("theft_detected");
    expect(persisted.refreshTokens).toHaveLength(2);
    expect(
      persisted.refreshTokens.filter(
        (token) => !token.consumedAt && !token.revokedAt,
      ),
    ).toHaveLength(0);
    await expect(
      sessions.validateAccessPrincipal({
        userId,
        organizationId,
        role: "OWNER",
        sessionId: session.id,
        email: `session-it@example.com`,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("rejects an access session immediately after membership suspension", async () => {
    const session = await sessions.create({
      userId,
      organizationId,
      role: "OWNER",
      orgSlug: "session-it",
      refreshTokenHash: `membership-${randomUUID()}`,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const principal = {
      userId,
      organizationId,
      role: "OWNER" as const,
      sessionId: session.id,
      email: `session-it@example.com`,
    };
    await expect(sessions.validateAccessPrincipal(principal)).resolves.toEqual(
      principal,
    );
    await prisma.membership.update({
      where: { userId_organizationId: { userId, organizationId } },
      data: { status: "SUSPENDED" },
    });
    await expect(
      sessions.validateAccessPrincipal(principal),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await prisma.membership.update({
      where: { userId_organizationId: { userId, organizationId } },
      data: { status: "ACTIVE" },
    });
  });

  it("persists the organization and remember-me choice on an MFA challenge", async () => {
    const challenge = await prisma.mfaChallenge.create({
      data: {
        userId,
        organizationId,
        tokenHash: `mfa-${randomUUID()}`,
        rememberMe: true,
        expiresAt: new Date(Date.now() + 5 * 60_000),
      },
    });

    expect(challenge.organizationId).toBe(organizationId);
    expect(challenge.rememberMe).toBe(true);

    await prisma.mfaChallenge.delete({ where: { id: challenge.id } });
  });
});
