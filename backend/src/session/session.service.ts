import { randomUUID } from "node:crypto";
import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import type {
  MembershipRole,
  OrganizationPlan,
  Prisma,
  Session,
} from "@prisma/client";
import { loadEnvironment } from "../config/environment";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { AuthMetricsService } from "../auth/auth-metrics.service";

const PLAN_SESSION_LIMITS: Record<OrganizationPlan, number> = {
  FREE: 3,
  STARTER: 5,
  PROFESSIONAL: 10,
  ENTERPRISE: 25,
};

export interface SessionPrincipal {
  userId: string;
  organizationId: string;
  role: MembershipRole;
  sessionId: string;
  email: string;
}

export interface RotatedSession {
  principal: SessionPrincipal;
  refreshTokenExpiresAt: Date;
  user: { id: string; name: string; email: string };
  organization: {
    id: string;
    name: string;
    slug: string;
    role: MembershipRole;
  };
}

type RotationOutcome =
  | { kind: "success"; value: RotatedSession }
  | { kind: "invalid" | "expired" | "inactive" | "reuse" };

/**
 * SESSION plan: PostgreSQL is the authoritative session/revocation store.
 * Redis remains an optional accelerator owned by REDIS; correctness never
 * depends on a cache.
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);
  private readonly idleTimeoutMs: number;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly metrics?: AuthMetricsService,
    @Optional() private readonly audit?: AuditService,
  ) {
    this.idleTimeoutMs = loadEnvironment().SESSION_IDLE_TIMEOUT_MS;
  }

  create(data: {
    userId: string;
    organizationId: string;
    role: MembershipRole;
    orgSlug: string;
    authMethod?: string;
    mfaVerified?: boolean;
    mfaMethod?: string;
    refreshTokenHash: string;
    ipAddress?: string;
    userAgent?: string;
    deviceFingerprint?: string;
    expiresAt: Date;
    rememberMe?: boolean;
  }): Promise<Session> {
    const now = new Date();
    const familyId = randomUUID();
    return this.prisma.$transaction(async (tx) => {
      await this.enforceSessionLimit(tx, data.userId, data.organizationId);
      const session = await tx.session.create({
        data: {
          ...data,
          authMethod: data.authMethod ?? "PASSWORD",
          mfaVerified: data.mfaVerified ?? false,
          familyId,
          lastIp: data.ipAddress,
          idleExpiresAt: new Date(
            Math.min(
              data.expiresAt.getTime(),
              now.getTime() + this.idleTimeoutMs,
            ),
          ),
          refreshLifetimeMs: BigInt(data.expiresAt.getTime() - now.getTime()),
          idleTimeoutMs: BigInt(this.idleTimeoutMs),
          rememberMe: data.rememberMe ?? false,
        },
      });
      await tx.refreshToken.create({
        data: {
          tokenHash: data.refreshTokenHash,
          userId: data.userId,
          organizationId: data.organizationId,
          sessionId: session.id,
          familyId,
          generation: 1,
          expiresAt: data.expiresAt,
          ipAddress: data.ipAddress,
          userAgent: data.userAgent,
        },
      });
      await this.audit?.recordForOrganizationInTransaction(
        tx,
        data.organizationId,
        {
          actorId: data.userId,
          actorType: "user",
          eventType: "identity.session.created",
          category: "AUTH",
          severity: "INFO",
          resourceType: "Session",
          resourceId: session.id,
          metadata: { authMethod: data.authMethod ?? "PASSWORD" },
        },
      );
      return session;
    });
  }

  /** Consumes one generation atomically. A concurrent loser observes count=0,
   * revokes the whole family, and cannot persist a second valid successor. */
  async rotateRefreshToken(data: {
    currentHash: string;
    newHash: string;
    newExpiresAt: Date;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<RotatedSession> {
    const now = new Date();
    const outcome = await this.prisma.$transaction<RotationOutcome>(
      async (tx) => {
        const token = await tx.refreshToken.findUnique({
          where: { tokenHash: data.currentHash },
          include: { session: true, user: true, organization: true },
        });
        if (!token) return { kind: "invalid" };
        if (token.consumedAt || token.revokedAt || token.session.revokedAt) {
          await this.revokeFamily(
            tx,
            token.familyId,
            token.sessionId,
            "theft_detected",
            now,
          );
          return { kind: "reuse" };
        }
        if (
          token.expiresAt <= now ||
          token.session.expiresAt <= now ||
          token.session.idleExpiresAt <= now
        ) {
          await this.revokeFamily(
            tx,
            token.familyId,
            token.sessionId,
            "expired",
            now,
          );
          return { kind: "expired" };
        }
        if (
          token.user.status !== "ACTIVE" ||
          token.organization.status !== "ACTIVE"
        ) {
          await this.revokeFamily(
            tx,
            token.familyId,
            token.sessionId,
            "principal_inactive",
            now,
          );
          return { kind: "inactive" };
        }
        const membership = await tx.membership.findUnique({
          where: {
            userId_organizationId: {
              userId: token.userId,
              organizationId: token.organizationId,
            },
          },
        });
        if (!membership || membership.status !== "ACTIVE") {
          await this.revokeFamily(
            tx,
            token.familyId,
            token.sessionId,
            "membership_inactive",
            now,
          );
          return { kind: "inactive" };
        }

        const consumed = await tx.refreshToken.updateMany({
          where: { id: token.id, consumedAt: null, revokedAt: null },
          data: { consumedAt: now },
        });
        if (consumed.count !== 1) {
          await this.revokeFamily(
            tx,
            token.familyId,
            token.sessionId,
            "theft_detected",
            now,
          );
          return { kind: "reuse" };
        }

        const generation = token.generation + 1;
        const absoluteExpiry = token.session.expiresAt;
        const successorExpiry = new Date(
          Math.min(data.newExpiresAt.getTime(), absoluteExpiry.getTime()),
        );
        await tx.refreshToken.create({
          data: {
            tokenHash: data.newHash,
            userId: token.userId,
            organizationId: token.organizationId,
            sessionId: token.sessionId,
            familyId: token.familyId,
            generation,
            expiresAt: successorExpiry,
            ipAddress: data.ipAddress,
            userAgent: data.userAgent,
          },
        });
        await tx.session.update({
          where: { id: token.sessionId },
          data: {
            refreshTokenHash: data.newHash,
            previousRefreshTokenHash: data.currentHash,
            tokenGeneration: generation,
            role: membership.role,
            lastActiveAt: now,
            lastIp: data.ipAddress,
            idleExpiresAt: new Date(
              Math.min(
                absoluteExpiry.getTime(),
                now.getTime() + Number(token.session.idleTimeoutMs),
              ),
            ),
          },
        });
        return {
          kind: "success",
          value: {
            refreshTokenExpiresAt: successorExpiry,
            principal: {
              userId: token.userId,
              organizationId: token.organizationId,
              role: membership.role,
              sessionId: token.sessionId,
              email: token.user.email,
            },
            user: {
              id: token.user.id,
              name: token.user.name,
              email: token.user.email,
            },
            organization: {
              id: token.organization.id,
              name: token.organization.name,
              slug: token.organization.slug,
              role: membership.role,
            },
          },
        };
      },
    );

    if (outcome.kind === "reuse") {
      this.metrics?.securityEventTotal.inc({ event: "refresh_token_reuse" });
      this.logger.error({ event: "session.refresh_token_reuse" });
      throw new UnauthorizedException(
        "Session revoked due to refresh token reuse",
      );
    }
    if (outcome.kind === "expired") {
      throw new UnauthorizedException("Refresh token expired");
    }
    if (outcome.kind === "inactive") {
      throw new ForbiddenException("Account or membership is not active");
    }
    if (outcome.kind === "invalid") {
      throw new UnauthorizedException("Invalid refresh token");
    }
    if (outcome.kind === "success") return outcome.value;
    throw new UnauthorizedException("Refresh token rotation failed");
  }

  /** Authoritative check on every JWT request. The documented revocation
   * bound is therefore one database round trip (no stale cache window). */
  async validateAccessPrincipal(
    principal: SessionPrincipal,
  ): Promise<SessionPrincipal> {
    const now = new Date();
    const session = await this.prisma.session.findUnique({
      where: { id: principal.sessionId },
      include: { user: true, organization: true },
    });
    if (
      !session ||
      session.userId !== principal.userId ||
      session.organizationId !== principal.organizationId ||
      session.revokedAt ||
      session.expiresAt <= now ||
      session.idleExpiresAt <= now
    ) {
      throw new UnauthorizedException("Session is not active");
    }
    if (
      session.user.status !== "ACTIVE" ||
      session.organization.status !== "ACTIVE"
    ) {
      throw new ForbiddenException("Account or organization is not active");
    }
    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_organizationId: {
          userId: principal.userId,
          organizationId: principal.organizationId,
        },
      },
    });
    if (!membership || membership.status !== "ACTIVE") {
      throw new ForbiddenException("Membership is not active");
    }
    return { ...principal, role: membership.role };
  }

  async revoke(sessionId: string, reason: string): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { userId: true, organizationId: true },
      });
      await tx.session.update({
        where: { id: sessionId },
        data: { revokedAt: now, revokedReason: reason },
      });
      await tx.refreshToken.updateMany({
        where: { sessionId, revokedAt: null },
        data: { revokedAt: now, revokeReason: reason },
      });
      if (session) {
        await this.audit?.recordForOrganizationInTransaction(
          tx,
          session.organizationId,
          {
            actorId: session.userId,
            actorType: "user",
            eventType: "identity.session.revoked",
            category: "AUTH",
            severity: "MEDIUM",
            resourceType: "Session",
            resourceId: sessionId,
            metadata: { reasonCode: this.safeReasonCode(reason) },
          },
        );
      }
    });
    this.logger.log(`Session ${sessionId} revoked: ${reason}`);
  }

  async revokeAllForUser(
    userId: string,
    reason: string,
    exceptSessionId?: string,
  ): Promise<number> {
    const now = new Date();
    const count = await this.prisma.$transaction(async (tx) => {
      const sessions = await tx.session.findMany({
        where: {
          userId,
          revokedAt: null,
          ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
        },
        select: { id: true, userId: true, organizationId: true },
      });
      const ids = sessions.map(({ id }) => id);
      if (!ids.length) return 0;
      await tx.session.updateMany({
        where: { id: { in: ids } },
        data: { revokedAt: now, revokedReason: reason },
      });
      await tx.refreshToken.updateMany({
        where: { sessionId: { in: ids }, revokedAt: null },
        data: { revokedAt: now, revokeReason: reason },
      });
      for (const session of sessions) {
        await this.audit?.recordForOrganizationInTransaction(
          tx,
          session.organizationId,
          {
            actorId: session.userId,
            actorType: reason === "user_logout_all" ? "user" : "system",
            eventType: "identity.session.revoked",
            category: "AUTH",
            severity: "MEDIUM",
            resourceType: "Session",
            resourceId: session.id,
            metadata: { reasonCode: this.safeReasonCode(reason) },
          },
        );
      }
      return ids.length;
    });
    this.logger.log(`Revoked ${count} sessions for user ${userId}: ${reason}`);
    return count;
  }

  getActiveSessionsForUser(
    userId: string,
    organizationId: string,
  ): Promise<Session[]> {
    return this.prisma.session.findMany({
      where: {
        userId,
        organizationId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        idleExpiresAt: { gt: new Date() },
      },
      orderBy: [{ lastActiveAt: "desc" }, { id: "asc" }],
    });
  }

  async revokeOwned(
    userId: string,
    organizationId: string,
    sessionId: string,
    reason: string,
  ): Promise<void> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId, organizationId },
    });
    if (!session) throw new NotFoundException("Session not found");
    await this.revoke(sessionId, reason);
  }

  countActive(): Promise<number> {
    return this.prisma.session.count({
      where: {
        revokedAt: null,
        expiresAt: { gt: new Date() },
        idleExpiresAt: { gt: new Date() },
      },
    });
  }

  async cleanupExpiredSessions(): Promise<number> {
    const cutoff = new Date(
      Date.now() - loadEnvironment().SESSION_RETENTION_DAYS * 86_400_000,
    );
    const result = await this.prisma.session.deleteMany({
      where: {
        OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }],
      },
    });
    this.logger.log(`Cleaned up ${result.count} expired/revoked sessions`);
    return result.count;
  }

  private async enforceSessionLimit(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string,
  ): Promise<void> {
    // Serialize concurrent logins for the same user+organization. Without this
    // lock two requests can both count N-1 sessions and both create, exceeding
    // the plan limit even though each transaction looked correct in isolation.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${organizationId}`}, 0))`;
    const organization = await tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
    });
    const max = PLAN_SESSION_LIMITS[organization.plan];
    const active = await tx.session.findMany({
      where: {
        userId,
        organizationId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: [{ lastActiveAt: "asc" }, { id: "asc" }],
    });
    const overflow = active.length - max + 1;
    for (const session of active.slice(0, Math.max(0, overflow))) {
      await this.revokeFamily(
        tx,
        session.familyId,
        session.id,
        "session_limit",
        new Date(),
      );
    }
  }

  private async revokeFamily(
    tx: Prisma.TransactionClient,
    familyId: string,
    sessionId: string,
    reason: string,
    now: Date,
  ): Promise<void> {
    await tx.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: now, revokeReason: reason },
    });
    await tx.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason },
    });
  }

  private safeReasonCode(reason: string): string {
    const value = reason.toLowerCase().replace(/[^a-z0-9_]/g, "_");
    return value.slice(0, 64) || "unspecified";
  }
}
