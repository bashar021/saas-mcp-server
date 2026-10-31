import { createHash } from "node:crypto";
import {
  ForbiddenException,
  Injectable,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import type { MfaChallenge } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../database/prisma.service";
import { AuthMetricsService } from "../auth-metrics.service";
import { AuthService, type SuccessLoginOutcome } from "../auth.service";
import { MfaTotpService } from "./mfa-totp.service";
import { MfaWebauthnService } from "./mfa-webauthn.service";
import { RecoveryCodesService } from "./recovery-codes.service";
import { AuditService } from "../../audit/audit.service";

export type MfaMethod = "totp" | "webauthn" | "recovery";

type ChallengeTransactionResult =
  | { status: "invalid"; challenge: MfaChallenge | null }
  | { status: "failed" | "verified"; challenge: MfaChallenge };

class MfaChallengeConsumeRace extends Error {
  constructor(readonly challenge: MfaChallenge) {
    super("MFA challenge was consumed concurrently");
  }
}

/**
 * AM plan section 9 "MFA During Login": completes the MfaChallenge
 * AuthService.establishSession issued, by whichever second factor the user
 * presents, then issues the real session/token pair — the one place all
 * three MFA verification paths converge before a token is ever produced.
 */
@Injectable()
export class MfaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly totpService: MfaTotpService,
    private readonly webauthnService: MfaWebauthnService,
    private readonly recoveryCodesService: RecoveryCodesService,
    private readonly metrics: AuthMetricsService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  /** Resolves which user an in-flight MFA challenge belongs to, WITHOUT
   * consuming it — used by the WebAuthn authentication-options endpoint,
   * which must run before the credential/assertion exists to complete the
   * challenge with. */
  async resolveChallengeUserId(mfaToken: string): Promise<string> {
    const tokenHash = createHash("sha256").update(mfaToken).digest("hex");
    const challenge = await this.prisma.mfaChallenge.findUnique({
      where: { tokenHash },
    });
    if (
      !challenge ||
      challenge.consumedAt ||
      challenge.expiresAt < new Date()
    ) {
      throw new UnauthorizedException("Invalid or expired MFA challenge");
    }
    return challenge.userId;
  }

  async status(userId: string) {
    const devices = await this.prisma.mfaDevice.findMany({
      where: { userId },
      select: {
        id: true,
        type: true,
        name: true,
        verified: true,
        lastUsedAt: true,
      },
    });
    return {
      enabled: devices.some((d) => d.verified),
      devices,
    };
  }

  async completeChallenge(
    mfaToken: string,
    method: MfaMethod,
    payload: { code?: string; assertionResponse?: AuthenticationResponseJSON },
    meta: { ipAddress: string; userAgent: string },
  ): Promise<SuccessLoginOutcome> {
    const tokenHash = createHash("sha256").update(mfaToken).digest("hex");
    let result: ChallengeTransactionResult;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const challenge = await tx.mfaChallenge.findUnique({
          where: { tokenHash },
        });
        if (
          !challenge ||
          challenge.consumedAt ||
          challenge.expiresAt < new Date()
        ) {
          return { status: "invalid" as const, challenge };
        }

        let verified = false;
        if (method === "totp" && payload.code) {
          verified = await this.totpService.verify(
            challenge.userId,
            payload.code,
            tx,
          );
        } else if (method === "recovery" && payload.code) {
          verified = await this.recoveryCodesService.verify(
            challenge.userId,
            payload.code,
            tx,
          );
        } else if (method === "webauthn" && payload.assertionResponse) {
          verified = await this.webauthnService.verifyAuthentication(
            challenge.userId,
            payload.assertionResponse,
            tx,
          );
        }

        if (!verified) {
          if (challenge.organizationId && this.audit) {
            await this.audit.recordForOrganizationInTransaction(
              tx,
              challenge.organizationId,
              {
                actorId: challenge.userId,
                actorType: "user",
                eventType: "auth.mfa.failed",
                category: "AUTH",
                severity: "HIGH",
                outcome: "FAILURE",
                resourceType: "user",
                resourceId: challenge.userId,
                metadata: { reasonCode: "verification_failed" },
              },
            );
          }
          return { status: "failed" as const, challenge };
        }

        const consumed = await tx.mfaChallenge.updateMany({
          where: {
            id: challenge.id,
            consumedAt: null,
            expiresAt: { gt: new Date() },
          },
          data: { consumedAt: new Date() },
        });
        if (consumed.count !== 1) {
          throw new MfaChallengeConsumeRace(challenge);
        }
        if (challenge.organizationId && this.audit) {
          await this.audit.recordForOrganizationInTransaction(
            tx,
            challenge.organizationId,
            {
              actorId: challenge.userId,
              actorType: "user",
              eventType: "auth.mfa.succeeded",
              category: "AUTH",
              severity: "INFO",
              outcome: "SUCCESS",
              resourceType: "user",
              resourceId: challenge.userId,
              metadata: { reasonCode: method },
            },
          );
        }
        return { status: "verified" as const, challenge };
      });
    } catch (error) {
      if (!(error instanceof MfaChallengeConsumeRace)) throw error;
      result = { status: "invalid", challenge: error.challenge };
    }

    if (result.status === "invalid") {
      this.metrics.mfaVerificationTotal.inc({
        method,
        status: "challenge_invalid",
      });
      if (result.challenge?.organizationId) {
        await this.recordMfaOutcome(
          result.challenge.organizationId,
          result.challenge.userId,
          "auth.mfa.failed",
          "challenge_invalid",
          "FAILURE",
        );
      }
      throw new UnauthorizedException("Invalid or expired MFA challenge");
    }
    if (result.status === "failed") {
      this.metrics.mfaVerificationTotal.inc({ method, status: "failed" });
      throw new UnauthorizedException("MFA verification failed");
    }
    const challenge = result.challenge;
    if (method === "recovery") {
      this.metrics.mfaVerificationTotal.inc({
        method: "recovery",
        status: "recovery_code_used",
      });
    }
    this.metrics.mfaVerificationTotal.inc({ method, status: "success" });

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: challenge.userId },
    });
    const membership = challenge.organizationId
      ? await this.authService.resolveMembershipForOrganization(
          user.id,
          challenge.organizationId,
        )
      : await this.authService.resolvePrimaryMembership(user.id);
    if (!membership) {
      throw new ForbiddenException("No active organization membership");
    }
    return this.authService.issueSessionAndTokens(
      { id: user.id, name: user.name, email: user.email },
      membership,
      {
        ...meta,
        mfaVerified: true,
        mfaMethod: method,
        authMethod: "MFA",
        rememberMe: challenge.rememberMe,
      },
    );
  }

  private async recordMfaOutcome(
    organizationId: string,
    userId: string,
    eventType: string,
    reasonCode: string,
    outcome: "SUCCESS" | "FAILURE",
  ): Promise<void> {
    await this.audit?.recordForOrganization(organizationId, {
      actorId: userId,
      actorType: "user",
      eventType,
      category: "AUTH",
      severity: outcome === "FAILURE" ? "HIGH" : "INFO",
      outcome,
      resourceType: "user",
      resourceId: userId,
      metadata: { reasonCode },
    });
  }
}
