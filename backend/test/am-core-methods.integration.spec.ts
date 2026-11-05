import { Secret, TOTP } from "otpauth";
import { createDecipheriv, createHash, randomBytes } from "node:crypto";
import { PrismaService } from "../src/database/prisma.service";
import { AuthMetricsService } from "../src/auth/auth-metrics.service";
import { MetricsService } from "../src/observability/metrics/metrics.service";
import { ApiKeyService } from "../src/auth/api-key/api-key.service";
import { MagicLinkService } from "../src/auth/magic-link/magic-link.service";
import { AccountLinkingService } from "../src/auth/account-linking.service";
import { AuthService } from "../src/auth/auth.service";
import { TokenService } from "../src/auth/token.service";
import { JwtVerificationService } from "../src/auth/jwt-verification.service";
import { SessionService } from "../src/session/session.service";
import { EncryptionService } from "../src/auth/mfa/encryption.service";
import { MfaTotpService } from "../src/auth/mfa/mfa-totp.service";
import { RecoveryCodesService } from "../src/auth/mfa/recovery-codes.service";
import { AuthGuard } from "../src/auth/auth.guard";
import type { Reflector } from "@nestjs/core";
import { type ExecutionContext } from "@nestjs/common";
import { runWithTenant } from "../src/database/tenant-context.store";
import type { TenantContext } from "../src/database/tenant-context.store";
import { AuditService } from "../src/audit/audit.service";
import { EmailDeliveryService } from "../src/email/email-delivery.service";
import { OutboxService } from "../src/jobs/outbox.service";
import { loadEnvironment } from "../src/config/environment";
import { MfaService } from "../src/auth/mfa/mfa.service";
import { MfaWebauthnService } from "../src/auth/mfa/mfa-webauthn.service";

/**
 * authentication-methods-plan.md sections 7, 8, 9: fully self-contained
 * methods (no external IdP), verified end-to-end against a real database —
 * create a real API key and use it through the actual unified guard,
 * request/consume a real magic link, enroll/confirm/verify a real TOTP
 * device including anti-replay, and consume a real recovery code.
 */
describe("API Key, Magic Link, TOTP, and Recovery Codes (live database)", () => {
  let prisma: PrismaService;
  let apiKeyService: ApiKeyService;
  let magicLinkService: MagicLinkService;
  let totpService: MfaTotpService;
  let recoveryCodesService: RecoveryCodesService;
  let guard: AuthGuard;
  let authService: AuthService;
  let organizationId: string;
  let userId: string;
  let tenantContext: TenantContext;
  const magicLinkEmails: string[] = [];
  const magicLinkedUserIds: string[] = [];
  const magicLinkOutboxEventIds: string[] = [];

  const inTenant = <T>(work: () => T): T => runWithTenant(tenantContext, work);

  function buildContext(request: Record<string, unknown>): ExecutionContext {
    return {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => undefined,
      getClass: () => undefined,
    } as unknown as ExecutionContext;
  }

  beforeAll(async () => {
    process.env.JWT_ISSUER = "http://localhost:4100/";
    prisma = new PrismaService();

    const organization = await prisma.organization.create({
      data: {
        name: "AM Core Test Org",
        slug: `am-core-test-${Date.now()}`,
        status: "ACTIVE",
      },
    });
    organizationId = organization.id;
    const user = await prisma.user.create({
      data: {
        email: `am-core-${Date.now()}@example.com`,
        normalizedEmail: `am-core-${Date.now()}@example.com`,
        name: "AM Core Test User",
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
    tenantContext = {
      organizationId,
      orgSlug: organization.slug,
      orgStatus: organization.status,
      userId,
      role: "OWNER",
      resolvedVia: "jwt",
      resolvedAt: Date.now(),
    };

    const metricsService = new MetricsService();
    metricsService.onModuleInit();
    const authMetrics = new AuthMetricsService(metricsService);

    apiKeyService = new ApiKeyService(prisma, authMetrics);

    const jwtVerificationService = new JwtVerificationService();
    const tokenService = new TokenService(jwtVerificationService);
    await tokenService.onModuleInit();
    const sessionService = new SessionService(prisma);
    const accountLinkingService = new AccountLinkingService(prisma);
    authService = new AuthService(
      prisma,
      tokenService,
      undefined as never,
      sessionService,
      authMetrics,
    );
    const emailDelivery = new EmailDeliveryService(new OutboxService(prisma));
    magicLinkService = new MagicLinkService(
      prisma,
      accountLinkingService,
      authService,
      authMetrics,
      emailDelivery,
    );

    const encryptionService = new EncryptionService();
    recoveryCodesService = new RecoveryCodesService(prisma);
    totpService = new MfaTotpService(
      prisma,
      encryptionService,
      recoveryCodesService,
    );

    guard = new AuthGuard(
      { getAllAndOverride: () => false } as unknown as Reflector,
      jwtVerificationService,
      apiKeyService,
      sessionService,
    );
  });

  afterAll(async () => {
    await prisma.mfaChallenge.deleteMany({
      where: { userId, organizationId },
    });
    await prisma.recoveryCode.deleteMany({ where: { userId } });
    await prisma.mfaDevice.deleteMany({ where: { userId } });
    await prisma.magicLinkToken.deleteMany({
      where: { email: { in: magicLinkEmails } },
    });
    if (magicLinkEmails.length) {
      await prisma.invitation.deleteMany({
        where: { normalizedEmail: { in: magicLinkEmails.map((email) => email.toLowerCase()) } },
      });
    }
    if (magicLinkedUserIds.length) {
      await prisma.user.deleteMany({
        where: { id: { in: magicLinkedUserIds } },
      });
    }
    if (magicLinkOutboxEventIds.length) {
      await prisma.outboxEvent.deleteMany({
        where: { id: { in: magicLinkOutboxEventIds } },
      });
    }
    await prisma.apiKey.deleteMany({ where: { organizationId } });
    await prisma.membership.deleteMany({ where: { organizationId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.organization.delete({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  describe("API Key", () => {
    it("creates a key, authenticates with it through the real unified guard, then rejects it once revoked", async () => {
      const created = await apiKeyService.create(
        organizationId,
        userId,
        "CI test key",
        ["tool:execute"],
      );
      expect(created.key).toMatch(/^mcp_(live|dev)_/);

      const request: Record<string, unknown> = {
        header: () => `Bearer ${created.key}`,
      };
      await expect(guard.canActivate(buildContext(request))).resolves.toBe(
        true,
      );
      expect(request.user).toMatchObject({
        userId,
        organizationId,
        role: "OWNER",
        sessionId: `api-key:${created.id}`,
      });

      await apiKeyService.revoke(organizationId, created.id);

      const requestAfterRevoke: Record<string, unknown> = {
        header: () => `Bearer ${created.key}`,
      };
      await expect(
        guard.canActivate(buildContext(requestAfterRevoke)),
      ).rejects.toThrow("API key revoked");
    });

    it("rejects an unknown key", async () => {
      const request: Record<string, unknown> = {
        header: () =>
          "Bearer mcp_dev_doesnotexist00000000000000000000000000000000",
      };
      await expect(guard.canActivate(buildContext(request))).rejects.toThrow(
        "Invalid API key",
      );
    });
  });

  describe("Magic Link", () => {
    it("requests a link, consumes the logged token exactly once, and rejects a second use", async () => {
      const email = `magiclink-${Date.now()}@example.com`;
      magicLinkEmails.push(email);
      const invitationRawToken = randomBytes(32).toString("hex");
      await prisma.invitation.create({
        data: {
          email,
          normalizedEmail: email.toLowerCase(),
          organizationId,
          role: "MEMBER",
          invitedByUserId: userId,
          tokenHash: createHash("sha256").update(invitationRawToken).digest("hex"),
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const requestedAt = new Date();
      await magicLinkService.request(email, "127.0.0.1");

      const event = await prisma.outboxEvent.findFirstOrThrow({
        where: {
          eventType: "email.delivery.requested",
          createdAt: { gte: requestedAt },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      magicLinkOutboxEventIds.push(event.id);
      const payload = event.payload as {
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
      const emailPayload = JSON.parse(clear) as {
        to: string;
        data: { token: string };
      };
      expect(emailPayload.to).toBe(email);
      const token = emailPayload.data.token;
      expect(token).toMatch(/^[0-9a-f]{64}$/);

      const outcome = await magicLinkService.consume(token, {
        ipAddress: "127.0.0.1",
        userAgent: "jest-integration-test",
      });
      expect(outcome.kind).toBe("success");
      if (outcome.kind !== "success") throw new Error("expected success");
      expect(outcome.loginResult.user.email).toBe(email);
      magicLinkedUserIds.push(outcome.loginResult.user.id);
      expect(outcome.loginResult.organization.id).toBe(organizationId);

      await expect(
        magicLinkService.consume(token, {
          ipAddress: "127.0.0.1",
          userAgent: "jest-integration-test",
        }),
      ).rejects.toThrow("Invalid or expired magic link");
    });

    it("rejects an expired token", async () => {
      const email = `magiclink-expired-${Date.now()}@example.com`;
      magicLinkEmails.push(email);
      const { createHash, randomBytes } = await import("node:crypto");
      const rawToken = randomBytes(32).toString("hex");
      await prisma.magicLinkToken.create({
        data: {
          email,
          tokenHash: createHash("sha256").update(rawToken).digest("hex"),
          expiresAt: new Date(Date.now() - 1000),
        },
      });
      await expect(
        magicLinkService.consume(rawToken, {
          ipAddress: "127.0.0.1",
          userAgent: "jest-integration-test",
        }),
      ).rejects.toThrow("Invalid or expired magic link");
    });
  });

  describe("TOTP MFA", () => {
    it("enrolls, confirms with a real generated code, issues recovery codes, verifies live, and rejects anti-replay", async () => {
      const setup = await inTenant(() =>
        totpService.setup(userId, "totp-test@example.com"),
      );
      const totp = new TOTP({
        secret: Secret.fromBase32(setup.secret),
        period: 30,
      });
      const code = totp.generate();

      const { recoveryCodes } = await inTenant(() =>
        totpService.confirmSetup(userId, setup.deviceId, code),
      );
      expect(recoveryCodes).toHaveLength(10);
      expect(recoveryCodes[0]).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

      // A code for the NEXT time-step — confirmSetup() above already
      // consumed the current step's code, and generating "now" again would
      // yield the identical code (same 30s window), which anti-replay
      // would correctly reject as a repeat rather than a fresh login.
      const freshCode = totp.generate({ timestamp: Date.now() + 30_000 });
      const verified = await prisma.$transaction((tx) =>
        totpService.verify(userId, freshCode, tx),
      );
      expect(verified).toBe(true);

      // Anti-replay: the SAME code must not verify a second time.
      const replayed = await prisma.$transaction((tx) =>
        totpService.verify(userId, freshCode, tx),
      );
      expect(replayed).toBe(false);

      const recoveryVerified = await prisma.$transaction((tx) =>
        recoveryCodesService.verify(userId, recoveryCodes[0], tx),
      );
      expect(recoveryVerified).toBe(true);
      // Single-use: the same recovery code cannot be used twice.
      const recoveryReplay = await prisma.$transaction((tx) =>
        recoveryCodesService.verify(userId, recoveryCodes[0], tx),
      );
      expect(recoveryReplay).toBe(false);
    });

    it("rejects an invalid TOTP code at confirm time", async () => {
      const setup = await inTenant(() =>
        totpService.setup(userId, "totp-test-2@example.com"),
      );
      await expect(
        inTenant(() =>
          totpService.confirmSetup(userId, setup.deviceId, "000000"),
        ),
      ).rejects.toThrow("Invalid verification code");
    });

    it("rolls back enrollment and recovery codes when the audit write fails", async () => {
      const setup = await inTenant(() =>
        totpService.setup(userId, "totp-audit-failure@example.com"),
      );
      const totp = new TOTP({ secret: Secret.fromBase32(setup.secret) });
      const failingAudit = {
        recordInTransaction: jest
          .fn()
          .mockRejectedValue(new Error("audit unavailable")),
      } as unknown as AuditService;
      const serviceWithFailingAudit = new MfaTotpService(
        prisma,
        new EncryptionService(),
        recoveryCodesService,
        failingAudit,
      );

      await expect(
        inTenant(() =>
          serviceWithFailingAudit.confirmSetup(
            userId,
            setup.deviceId,
            totp.generate(),
          ),
        ),
      ).rejects.toThrow("audit unavailable");

      const device = await prisma.mfaDevice.findUniqueOrThrow({
        where: { id: setup.deviceId },
      });
      expect(device.verified).toBe(false);
      expect(device.counter).toBe(0);
      expect(await prisma.recoveryCode.count({ where: { userId } })).toBe(0);
    });

    it("rolls back factor replay state and challenge consumption when the success audit fails", async () => {
      const setup = await inTenant(() =>
        totpService.setup(userId, "totp-login-transaction@example.com"),
      );
      const totp = new TOTP({ secret: Secret.fromBase32(setup.secret) });
      await inTenant(() =>
        totpService.confirmSetup(userId, setup.deviceId, totp.generate()),
      );
      const before = await prisma.mfaDevice.findUniqueOrThrow({
        where: { id: setup.deviceId },
      });
      const mfaToken = randomBytes(32).toString("hex");
      const tokenHash = createHash("sha256").update(mfaToken).digest("hex");
      const challenge = await prisma.mfaChallenge.create({
        data: {
          userId,
          organizationId,
          tokenHash,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const failingAudit = {
        recordForOrganizationInTransaction: jest
          .fn()
          .mockRejectedValue(new Error("audit unavailable")),
      } as unknown as AuditService;
      const mfaService = new MfaService(
        prisma,
        authService,
        totpService,
        new MfaWebauthnService(prisma),
        recoveryCodesService,
        new AuthMetricsService(new MetricsService()),
        failingAudit,
      );

      await expect(
        mfaService.completeChallenge(
          mfaToken,
          "totp",
          { code: totp.generate({ timestamp: Date.now() + 30_000 }) },
          { ipAddress: "127.0.0.1", userAgent: "mfa-transaction-test" },
        ),
      ).rejects.toThrow("audit unavailable");

      const [after, challengeAfter] = await Promise.all([
        prisma.mfaDevice.findUniqueOrThrow({ where: { id: setup.deviceId } }),
        prisma.mfaChallenge.findUniqueOrThrow({ where: { id: challenge.id } }),
      ]);
      expect(after.counter).toBe(before.counter);
      expect(challengeAfter.consumedAt).toBeNull();
      await prisma.mfaChallenge.delete({ where: { id: challenge.id } });
    });
  });
});
