import { Secret, TOTP } from "otpauth";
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
import { Logger, type ExecutionContext } from "@nestjs/common";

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
  let organizationId: string;
  let userId: string;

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
      data: { name: "AM Core Test Org", slug: `am-core-test-${Date.now()}` },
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

    const metricsService = new MetricsService();
    metricsService.onModuleInit();
    const authMetrics = new AuthMetricsService(metricsService);

    apiKeyService = new ApiKeyService(prisma, authMetrics);

    const jwtVerificationService = new JwtVerificationService();
    const tokenService = new TokenService(jwtVerificationService);
    await tokenService.onModuleInit();
    const sessionService = new SessionService(prisma);
    const accountLinkingService = new AccountLinkingService(prisma);
    const authService = new AuthService(
      prisma,
      tokenService,
      undefined as never,
      sessionService,
      authMetrics,
    );
    magicLinkService = new MagicLinkService(
      prisma,
      accountLinkingService,
      authService,
      authMetrics,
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
    await prisma.recoveryCode.deleteMany({ where: { userId } });
    await prisma.mfaDevice.deleteMany({ where: { userId } });
    await prisma.magicLinkToken.deleteMany({});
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
        ["tools:read"],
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
    const logSpy = jest.spyOn(Logger.prototype, "log");

    it("requests a link, consumes the logged token exactly once, and rejects a second use", async () => {
      logSpy.mockClear();
      const email = `magiclink-${Date.now()}@example.com`;
      await magicLinkService.request(email, "127.0.0.1");

      const logged = logSpy.mock.calls
        .map((call) => String(call[0]))
        .find((line) => line.includes("[EMAIL STUB] Magic link token"));
      expect(logged).toBeDefined();
      const token = logged!.split(": ").pop()!.trim();
      expect(token).toMatch(/^[0-9a-f]{64}$/);

      const outcome = await magicLinkService.consume(token, {
        ipAddress: "127.0.0.1",
        userAgent: "jest-integration-test",
      });
      expect(outcome.kind).toBe("success");
      if (outcome.kind !== "success") throw new Error("expected success");
      expect(outcome.loginResult.user.email).toBe(email);

      await expect(
        magicLinkService.consume(token, {
          ipAddress: "127.0.0.1",
          userAgent: "jest-integration-test",
        }),
      ).rejects.toThrow("Invalid or expired magic link");
    });

    it("rejects an expired token", async () => {
      const email = `magiclink-expired-${Date.now()}@example.com`;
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
      const setup = await totpService.setup(userId, "totp-test@example.com");
      const totp = new TOTP({
        secret: Secret.fromBase32(setup.secret),
        period: 30,
      });
      const code = totp.generate();

      const { recoveryCodes } = await totpService.confirmSetup(
        userId,
        setup.deviceId,
        code,
      );
      expect(recoveryCodes).toHaveLength(10);
      expect(recoveryCodes[0]).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

      // A code for the NEXT time-step — confirmSetup() above already
      // consumed the current step's code, and generating "now" again would
      // yield the identical code (same 30s window), which anti-replay
      // would correctly reject as a repeat rather than a fresh login.
      const freshCode = totp.generate({ timestamp: Date.now() + 30_000 });
      const verified = await totpService.verify(userId, freshCode);
      expect(verified).toBe(true);

      // Anti-replay: the SAME code must not verify a second time.
      const replayed = await totpService.verify(userId, freshCode);
      expect(replayed).toBe(false);

      const recoveryVerified = await recoveryCodesService.verify(
        userId,
        recoveryCodes[0],
      );
      expect(recoveryVerified).toBe(true);
      // Single-use: the same recovery code cannot be used twice.
      const recoveryReplay = await recoveryCodesService.verify(
        userId,
        recoveryCodes[0],
      );
      expect(recoveryReplay).toBe(false);
    });

    it("rejects an invalid TOTP code at confirm time", async () => {
      const setup = await totpService.setup(userId, "totp-test-2@example.com");
      await expect(
        totpService.confirmSetup(userId, setup.deviceId, "000000"),
      ).rejects.toThrow("Invalid verification code");
    });
  });
});
