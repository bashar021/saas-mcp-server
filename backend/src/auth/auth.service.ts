import { randomBytes, createHash } from "node:crypto";
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import type { MembershipRole, Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { SessionService } from "../session/session.service";
import { AuthMetricsService } from "./auth-metrics.service";
import { EmailDeliveryService } from "../email/email-delivery.service";
import { PasswordService } from "./password.service";
import { TokenService, type AccessTokenPayload } from "./token.service";
import { IpSecurityService } from "../ip-security/ip-security.service";
import { AuditService } from "../audit/audit.service";
import { withOrganizationTransaction } from "../database/with-tenant-transaction";

const LOGIN_LOCKOUT_THRESHOLD = 5;
const LOGIN_LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const PASSWORD_HISTORY_LIMIT = 5;
// AM plan section 9 "MFA During Login": short-lived — long enough for a user
// to read a 6-digit code off an authenticator app, short enough that an
// intercepted mfaToken is useless a few minutes later.
const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;

export interface LoginResult {
  accessToken: string;
  expiresAt: Date;
  user: { id: string; name: string; email: string };
  organization: {
    id: string;
    name: string;
    slug: string;
    role: MembershipRole;
  };
}

export interface RegisterResult {
  user: { id: string; name: string; email: string };
  message: string;
}

export interface ResolvedMembership {
  organizationId: string;
  role: MembershipRole;
  organization: { name: string; slug: string };
}

/** AM plan section 9 "MFA During Login": the discriminated outcome every
 * identity-establishing flow (password login, OAuth callback, SAML ACS,
 * magic-link consume) returns — either a full session/token pair, or a
 * short-lived MfaChallenge the caller must complete via
 * `MfaService.completeChallenge` before any token is issued. */
export interface SuccessLoginOutcome {
  kind: "success";
  loginResult: LoginResult;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}
export type LoginOutcome =
  | SuccessLoginOutcome
  | {
      kind: "mfa_required";
      mfaToken: string;
      methods: ("totp" | "webauthn")[];
    };

/**
 * AUTH plan sections 10-14: orchestrates every auth flow. Each flow is
 * read top-to-bottom against the plan's flow diagrams; deviations are
 * commented where they occur.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenService: TokenService,
    private readonly passwordService: PasswordService,
    private readonly sessionService: SessionService,
    private readonly metrics: AuthMetricsService,
    @Optional() private readonly ipSecurity?: IpSecurityService,
    @Optional() private readonly email?: EmailDeliveryService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async login(
    email: string,
    password: string,
    meta: {
      ipAddress: string;
      userAgent: string;
      deviceFingerprint?: string;
      authMethod?: string;
      mfaVerified?: boolean;
      mfaMethod?: string;
      rememberMe?: boolean;
    },
  ): Promise<LoginOutcome> {
    const normalizedEmail = this.normalizeEmail(email);

    const user = await this.prisma.user.findUnique({
      where: { normalizedEmail },
      include: {
        memberships: {
          where: { status: "ACTIVE" },
          include: { organization: true },
          take: 1,
          orderBy: { joinedAt: "asc" },
        },
      },
    });

    if (!user || !user.passwordHash) {
      await this.passwordService.dummyVerify();
      this.metrics.loginTotal.inc({ status: "invalid_credentials" });
      throw new UnauthorizedException("Invalid email or password");
    }

    if (user.status === "SUSPENDED") {
      this.metrics.loginTotal.inc({ status: "account_suspended" });
      await this.recordLoginOutcome(user.id, user.memberships[0]?.organizationId, "auth.login.failed", "account_suspended");
      throw new ForbiddenException("Account suspended. Contact support.");
    }
    if (user.status === "DEACTIVATED") {
      this.metrics.loginTotal.inc({ status: "invalid_credentials" });
      await this.recordLoginOutcome(user.id, user.memberships[0]?.organizationId, "auth.login.failed", "account_inactive");
      throw new UnauthorizedException("Invalid email or password");
    }
    if (user.status === "PENDING_VERIFICATION") {
      this.metrics.loginTotal.inc({ status: "email_not_verified" });
      await this.recordLoginOutcome(user.id, user.memberships[0]?.organizationId, "auth.login.failed", "verification_required");
      throw new ForbiddenException(
        "Please verify your email before logging in",
      );
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutesLeft = Math.ceil(
        (user.lockedUntil.getTime() - Date.now()) / 60_000,
      );
      this.metrics.loginTotal.inc({ status: "account_locked" });
      await this.recordLoginOutcome(user.id, user.memberships[0]?.organizationId, "auth.login.failed", "account_locked");
      throw new UnauthorizedException(
        `Account temporarily locked. Try again in ${minutesLeft} minutes.`,
      );
    }

    const isValid = await this.passwordService.verify(
      user.passwordHash,
      password,
    );
    if (!isValid) {
      const lockUntil = await this.recordFailedPasswordAttempt(
        user.id,
        user.memberships[0]?.organizationId,
      );
      if (lockUntil) {
        this.metrics.securityEventTotal.inc({ event: "account_locked" });
        this.logger.warn({
          event: "auth.security.account_locked",
          userId: user.id,
          lockedUntil: lockUntil.toISOString(),
        });
      }
      this.metrics.loginTotal.inc({ status: "invalid_credentials" });
      throw new UnauthorizedException("Invalid email or password");
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
      },
    });

    const membership = user.memberships[0];
    if (!membership) {
      throw new ForbiddenException("No active organization membership");
    }

    const outcome = await this.establishSession(
      { id: user.id, name: user.name, email: user.email },
      membership,
      meta,
    );
    if (outcome.kind === "mfa_required") {
      this.metrics.loginTotal.inc({ status: "mfa_required" });
      await this.recordLoginOutcome(user.id, membership.organizationId, "auth.login.mfa_required", "second_factor_required", "SUCCESS");
    } else {
      this.metrics.loginTotal.inc({ status: "success" });
      await this.recordLoginOutcome(user.id, membership.organizationId, "auth.login.succeeded", "password", "SUCCESS");
      this.logger.log({
        event: "auth.login.success",
        userId: user.id,
        organizationId: membership.organizationId,
      });
    }
    return outcome;
  }

  /**
   * AM plan section 9 "MFA During Login": the single gate every
   * identity-establishing flow (password login above; OAuth/SAML/magic-link
   * in their own services) passes through before a token is ever issued. A
   * user with no verified MfaDevice skips straight to `issueSessionAndTokens`.
   */
  async establishSession(
    user: { id: string; name: string; email: string },
    membership: ResolvedMembership,
    meta: {
      ipAddress: string;
      userAgent: string;
      deviceFingerprint?: string;
      authMethod?: string;
      mfaVerified?: boolean;
      mfaMethod?: string;
      rememberMe?: boolean;
    },
  ): Promise<LoginOutcome> {
    await this.ipSecurity?.assertOrganizationIpAllowed(
      membership.organizationId,
      meta.ipAddress,
    );
    const mfaDevices = await this.prisma.mfaDevice.findMany({
      where: { userId: user.id, verified: true },
      select: { type: true },
    });
    if (mfaDevices.length > 0) {
      const rawToken = this.generateSecureToken();
      await this.prisma.mfaChallenge.create({
        data: {
          userId: user.id,
          organizationId: membership.organizationId,
          tokenHash: this.hashToken(rawToken),
          rememberMe: meta.rememberMe ?? false,
          expiresAt: new Date(Date.now() + MFA_CHALLENGE_TTL_MS),
        },
      });
      const methods = Array.from(
        new Set(mfaDevices.map((device) => device.type.toLowerCase())),
      ) as ("totp" | "webauthn")[];
      return { kind: "mfa_required", mfaToken: rawToken, methods };
    }
    return this.issueSessionAndTokens(user, membership, meta);
  }

  /** The common tail of every successful authentication: create a Session,
   * sign a token pair, and bind the refresh token's hash to that session. */
  async issueSessionAndTokens(
    user: { id: string; name: string; email: string },
    membership: ResolvedMembership,
    meta: {
      ipAddress: string;
      userAgent: string;
      deviceFingerprint?: string;
      authMethod?: string;
      mfaVerified?: boolean;
      mfaMethod?: string;
      rememberMe?: boolean;
    },
  ): Promise<SuccessLoginOutcome> {
    const refresh = this.tokenService.generateRefreshToken();
    const refreshTokenTtlMs = meta.rememberMe
      ? this.tokenService.rememberMeRefreshTokenTtlMs
      : this.tokenService.refreshTokenTtlMs;
    const now = Date.now();
    const policy = await this.organizationSecurityPolicy(membership.organizationId);
    const refreshExpiresAt = new Date(Math.min(
      now + refreshTokenTtlMs,
      now + policy.sessionTimeoutMinutes * 60_000,
    ));
    const session = await this.sessionService.create({
      userId: user.id,
      organizationId: membership.organizationId,
      role: membership.role,
      orgSlug: membership.organization.slug,
      authMethod: meta.authMethod,
      mfaVerified: meta.mfaVerified,
      mfaMethod: meta.mfaMethod,
      refreshTokenHash: refresh.hash,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      deviceFingerprint: meta.deviceFingerprint,
      rememberMe: meta.rememberMe,
      expiresAt: refreshExpiresAt,
    });
    const authMethod = meta.authMethod ?? "PASSWORD";
    this.metrics.sessionCreatedTotal.inc({ auth_method: authMethod });
    this.metrics.tokenIssuedTotal.inc({
      type: "access",
      auth_method: authMethod,
    });
    this.metrics.tokenIssuedTotal.inc({
      type: "refresh",
      auth_method: authMethod,
    });

    const tokenPayload: AccessTokenPayload = {
      sub: user.id,
      org_id: membership.organizationId,
      role: membership.role,
      sid: session.id,
      email: user.email,
    };
    const accessToken = await this.tokenService.signAccessToken(tokenPayload);
    const accessTokenExpiresAt = this.tokenService.accessTokenExpiresAt();

    return {
      kind: "success",
      loginResult: {
        accessToken,
        expiresAt: accessTokenExpiresAt,
        user: { id: user.id, name: user.name, email: user.email },
        organization: {
          id: membership.organizationId,
          name: membership.organization.name,
          slug: membership.organization.slug,
          role: membership.role,
        },
      },
      refreshToken: refresh.raw,
      refreshTokenExpiresAt: refreshExpiresAt,
    };
  }

  /** Reusable primary-membership resolution — the same "first active
   * membership, oldest first" rule `login`/`refreshTokens` already apply,
   * exposed for OAuth/SAML/magic-link flows that create-or-find a user
   * outside this class. */
  async resolvePrimaryMembership(
    userId: string,
  ): Promise<ResolvedMembership | null> {
    return this.prisma.membership.findFirst({
      where: { userId, status: "ACTIVE" },
      include: { organization: { select: { name: true, slug: true } } },
      orderBy: { joinedAt: "asc" },
    });
  }

  async resolveMembershipForOrganization(
    userId: string,
    organizationId: string,
  ): Promise<ResolvedMembership | null> {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      include: {
        organization: { select: { name: true, slug: true, status: true } },
      },
    });
    if (
      !membership ||
      membership.status !== "ACTIVE" ||
      membership.organization.status !== "ACTIVE"
    )
      return null;
    return {
      organizationId: membership.organizationId,
      role: membership.role,
      organization: {
        name: membership.organization.name,
        slug: membership.organization.slug,
      },
    };
  }

  async switchOrganization(
    userId: string,
    organizationId: string,
    currentSessionId: string,
    meta: { ipAddress: string; userAgent: string; deviceFingerprint?: string },
  ): Promise<LoginOutcome> {
    const [user, membership, currentSession] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId } }),
      this.prisma.membership.findUnique({
        where: { userId_organizationId: { userId, organizationId } },
        include: {
          organization: { select: { name: true, slug: true, status: true } },
        },
      }),
      this.prisma.session.findFirst({
        where: { id: currentSessionId, userId, revokedAt: null },
        select: { rememberMe: true },
      }),
    ]);
    if (!user || user.status !== "ACTIVE") {
      throw new ForbiddenException("Account is not active");
    }
    if (
      !membership ||
      membership.status !== "ACTIVE" ||
      membership.organization.status !== "ACTIVE"
    ) {
      throw new ForbiddenException("Organization membership is not active");
    }
    return this.establishSession(
      { id: user.id, name: user.name, email: user.email },
      {
        organizationId: membership.organizationId,
        role: membership.role,
        organization: {
          name: membership.organization.name,
          slug: membership.organization.slug,
        },
      },
      {
        ...meta,
        authMethod: "ORG_SWITCH",
        rememberMe: currentSession?.rememberMe ?? false,
      },
    );
  }

  async register(
    email: string,
    password: string,
    name: string,
    invitationToken: string,
  ): Promise<RegisterResult> {
    const normalizedEmail = this.normalizeEmail(email);
    this.passwordService.validateStrength(password);
    const passwordHash = await this.passwordService.hash(password);
    const verificationToken = this.generateSecureToken();

    const user = await this.prisma.$transaction(async (tx) => {
      const invitation = await tx.invitation.findFirst({
        where: {
          tokenHash: this.hashToken(invitationToken),
          normalizedEmail,
          acceptedAt: null,
          expiresAt: { gt: new Date() },
          organization: { status: "ACTIVE", deletedAt: null },
        },
        include: { organization: { select: { id: true } } },
      });
      if (!invitation) {
        throw new UnauthorizedException("Invitation is invalid or expired");
      }

      const claimed = await tx.invitation.updateMany({
        where: {
          id: invitation.id,
          acceptedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new ConflictException("Invitation has already been accepted");
      }

      const existingUser = await tx.user.findUnique({ where: { normalizedEmail } });
      if (existingUser && (existingUser.status === "SUSPENDED" || existingUser.status === "DEACTIVATED")) {
        throw new ForbiddenException("Account is not active");
      }
      const existingMembership = existingUser
        ? await tx.membership.findUnique({
            where: { userId_organizationId: { userId: existingUser.id, organizationId: invitation.organizationId } },
          })
        : null;
      const bootstrapOwner = Boolean(
        existingUser &&
          existingUser.status === "PENDING_VERIFICATION" &&
          !existingUser.passwordHash &&
          existingMembership?.status === "ACTIVE" &&
          existingMembership.role === "OWNER" &&
          invitation.role === "OWNER" &&
          invitation.invitedByUserId === existingUser.id,
      );
      if (existingMembership?.status === "ACTIVE" && !bootstrapOwner) {
        throw new ConflictException("This account is already a member of the workspace");
      }
      const newUser = existingUser ?? await tx.user.create({
        data: {
          email,
          normalizedEmail,
          name: name.trim(),
          passwordHash,
          status: "PENDING_VERIFICATION",
          verificationToken: this.hashToken(verificationToken),
          verificationExpiry: new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS),
        },
      });
      const needsVerification = !newUser.emailVerified;
      if (existingUser && (!existingUser.passwordHash || needsVerification)) {
        await tx.user.update({
          where: { id: newUser.id },
          data: {
            ...(needsVerification ? { status: "PENDING_VERIFICATION" as const } : {}),
            passwordHash,
            ...(needsVerification
              ? {
                  verificationToken: this.hashToken(verificationToken),
                  verificationExpiry: new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS),
                }
              : {}),
          },
        });
      } else if (existingUser?.status === "PENDING_VERIFICATION") {
        await tx.user.update({ where: { id: newUser.id }, data: { status: "ACTIVE" } });
      }
      const membership = await tx.membership.upsert({
        where: { userId_organizationId: { userId: newUser.id, organizationId: invitation.organizationId } },
        create: {
          userId: newUser.id,
          organizationId: invitation.organizationId,
          role: invitation.role,
          status: "ACTIVE",
          invitedBy: invitation.invitedByUserId,
          invitedAt: invitation.createdAt,
          joinedAt: new Date(),
        },
        update: {
          role: invitation.role,
          status: "ACTIVE",
          invitedBy: invitation.invitedByUserId,
          invitedAt: invitation.createdAt,
          joinedAt: new Date(),
        },
      });

      await this.audit?.recordForOrganizationInTransaction(
        tx,
        invitation.organizationId,
        {
          actorId: newUser.id,
          actorType: "user",
          eventType: existingUser ? "membership.invitation_accepted" : "identity.registered",
          category: existingUser ? "MEMBERSHIP" : "AUTH",
          severity: "MEDIUM",
          resourceType: "membership",
          resourceId: membership.id,
          metadata: { authMethod: "password" },
        },
      );

      if (!existingUser || !existingUser.passwordHash || needsVerification) {
        await tx.passwordHistory.create({ data: { userId: newUser.id, passwordHash } });
      }
      if (needsVerification) {
        await this.email?.enqueue(tx, normalizedEmail, "verification", { token: verificationToken });
      }

      await this.audit?.recordForOrganizationInTransaction(
        tx,
        invitation.organizationId,
        {
          actorId: newUser.id,
          actorType: "user",
          eventType: "membership.invitation_accepted",
          category: "MEMBERSHIP",
          severity: "MEDIUM",
          resourceType: "membership",
          resourceId: newUser.id,
          metadata: { role: invitation.role },
        },
      );

      return { user: newUser, needsVerification };
    });

    this.metrics.registrationTotal.inc({ status: "success" });

    return {
      user: { id: user.user.id, name: user.user.name, email: user.user.email },
      message: user.needsVerification
        ? "Your invitation is accepted. Check your company email to verify your account."
        : "Your invitation is accepted. Sign in with your company account.",
    };
  }

  async refreshTokens(
    rawRefreshToken: string,
    meta: { ipAddress: string; userAgent: string },
  ): Promise<{
    loginResult: LoginResult;
    refreshToken: string;
    refreshTokenExpiresAt: Date;
  }> {
    const tokenHash = this.tokenService.hashRefreshToken(rawRefreshToken);
    const successor = this.tokenService.generateRefreshToken();
    const rotated = await this.sessionService.rotateRefreshToken({
      currentHash: tokenHash,
      newHash: successor.hash,
      // SessionService caps this at the absolute expiry for the session; the
      // maximum TTL permits both standard and remember-me sessions to rotate.
      newExpiresAt: new Date(
        Date.now() + this.tokenService.rememberMeRefreshTokenTtlMs,
      ),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    const accessToken = await this.tokenService.signAccessToken({
      sub: rotated.principal.userId,
      org_id: rotated.principal.organizationId,
      role: rotated.principal.role,
      sid: rotated.principal.sessionId,
      email: rotated.principal.email,
    });
    this.metrics.tokenIssuedTotal.inc({
      type: "access",
      auth_method: "refresh",
    });
    this.metrics.tokenIssuedTotal.inc({
      type: "refresh",
      auth_method: "refresh",
    });

    this.metrics.tokenRefreshTotal.inc({ status: "success" });

    return {
      loginResult: {
        accessToken,
        expiresAt: this.tokenService.accessTokenExpiresAt(),
        user: rotated.user,
        organization: rotated.organization,
      },
      refreshToken: successor.raw,
      refreshTokenExpiresAt: rotated.refreshTokenExpiresAt,
    };
  }

  async logout(sessionId: string): Promise<void> {
    await this.sessionService.revoke(sessionId, "user_logout");
    this.metrics.logoutTotal.inc({ type: "single" });
  }

  async logoutAll(userId: string): Promise<number> {
    const count = await this.sessionService.revokeAllForUser(
      userId,
      "user_logout_all",
    );
    this.metrics.logoutTotal.inc({ type: "all_devices" });
    return count;
  }

  async forgotPassword(email: string): Promise<void> {
    const normalizedEmail = this.normalizeEmail(email);
    const user = await this.prisma.user.findUnique({
      where: { normalizedEmail },
    });

    // Always behave the same whether the user exists or not — prevents
    // email enumeration via response timing/content.
    if (!user || user.status === "DEACTIVATED") {
      this.metrics.securityEventTotal.inc({
        event: "password_reset_unknown_email",
      });
      return;
    }

    const resetToken = this.generateSecureToken();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordResetToken: this.hashToken(resetToken),
          passwordResetExpiry: new Date(Date.now() + RESET_TOKEN_TTL_MS),
        },
      });
      await this.email?.enqueue(tx, normalizedEmail, "password_reset", {
        token: resetToken,
      });
    });
  }

  async resetPassword(token: string, newPassword: string): Promise<void> {
    const tokenHash = this.hashToken(token);
    const user = await this.prisma.user.findFirst({
      where: {
        passwordResetToken: tokenHash,
        passwordResetExpiry: { gt: new Date() },
      },
      include: {
        passwordHistory: {
          orderBy: { createdAt: "desc" },
          take: PASSWORD_HISTORY_LIMIT,
        },
        memberships: {
          where: { status: "ACTIVE" },
          select: { organizationId: true },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException("Invalid or expired reset token");
    }

    await this.validateUserPasswordPolicy(newPassword, user.memberships.map((membership) => membership.organizationId));

    for (const entry of user.passwordHistory) {
      if (await this.passwordService.verify(entry.passwordHash, newPassword)) {
        throw new ConflictException(
          `Cannot reuse any of your last ${PASSWORD_HISTORY_LIMIT} passwords`,
        );
      }
    }

    const newPasswordHash = await this.passwordService.hash(newPassword);

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: newPasswordHash,
          passwordResetToken: null,
          passwordResetExpiry: null,
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      });
      await tx.passwordHistory.create({
        data: { userId: user.id, passwordHash: newPasswordHash },
      });

      const stale = await tx.passwordHistory.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        skip: PASSWORD_HISTORY_LIMIT,
      });
      if (stale.length > 0) {
        await tx.passwordHistory.deleteMany({
          where: { id: { in: stale.map((h) => h.id) } },
        });
      }

      await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: "password_reset" },
      });
      for (const membership of user.memberships) {
        await this.audit?.recordForOrganizationInTransaction(
          tx,
          membership.organizationId,
          {
            actorId: user.id,
            actorType: "user",
            eventType: "identity.password.reset",
            category: "AUTH",
            severity: "HIGH",
            resourceType: "user",
            resourceId: user.id,
          },
        );
      }
    });
  }

  async verifyEmail(token: string): Promise<void> {
    const tokenHash = this.hashToken(token);
    const user = await this.prisma.user.findFirst({
      where: {
        verificationToken: tokenHash,
        verificationExpiry: { gt: new Date() },
        status: "PENDING_VERIFICATION",
      },
    });

    if (!user) {
      throw new UnauthorizedException("Invalid or expired verification token");
    }

    const membership = await this.prisma.membership.findFirst({
      where: { userId: user.id, role: "OWNER", status: "ACTIVE" },
    });
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          status: "ACTIVE",
          emailVerified: true,
          emailVerifiedAt: new Date(),
          verificationToken: null,
          verificationExpiry: null,
        },
      });
      if (membership) {
        await tx.organization.update({
          where: { id: membership.organizationId },
          data: { status: "ACTIVE" },
        });
        await this.audit?.recordForOrganizationInTransaction(
          tx,
          membership.organizationId,
          {
            actorId: user.id,
            actorType: "user",
            eventType: "identity.email.verified",
            category: "AUTH",
            severity: "MEDIUM",
            resourceType: "user",
            resourceId: user.id,
          },
        );
      }
    });
  }

  /**
   * AM plan section 13 "Account linking & lifecycle": lets a user who signed
   * up via OAuth/SAML/magic-link (no passwordHash) add a password, or an
   * existing password-auth user change theirs. `currentPassword` is required
   * whenever a password already exists; omitting it is only valid the first
   * time a passwordless account adds one.
   */
  async setPassword(
    userId: string,
    newPassword: string,
    currentPassword?: string,
  ): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        passwordHistory: {
          orderBy: { createdAt: "desc" },
          take: PASSWORD_HISTORY_LIMIT,
        },
        memberships: {
          where: { status: "ACTIVE" },
          select: { organizationId: true },
        },
      },
    });

    if (user.passwordHash) {
      if (!currentPassword) {
        throw new UnauthorizedException("Current password is required");
      }
      const valid = await this.passwordService.verify(
        user.passwordHash,
        currentPassword,
      );
      if (!valid) {
        throw new UnauthorizedException("Current password is incorrect");
      }
    }

    await this.validateUserPasswordPolicy(newPassword, user.memberships.map((membership) => membership.organizationId));
    for (const entry of user.passwordHistory) {
      if (await this.passwordService.verify(entry.passwordHash, newPassword)) {
        throw new ConflictException(
          `Cannot reuse any of your last ${PASSWORD_HISTORY_LIMIT} passwords`,
        );
      }
    }

    const newPasswordHash = await this.passwordService.hash(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash: newPasswordHash },
      });
      await tx.passwordHistory.create({
        data: { userId, passwordHash: newPasswordHash },
      });
      const stale = await tx.passwordHistory.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        skip: PASSWORD_HISTORY_LIMIT,
      });
      if (stale.length > 0) {
        await tx.passwordHistory.deleteMany({
          where: { id: { in: stale.map((h) => h.id) } },
        });
      }
      for (const membership of user.memberships) {
        await this.audit?.recordForOrganizationInTransaction(
          tx,
          membership.organizationId,
          {
            actorId: userId,
            actorType: "user",
            eventType: "identity.password.changed",
            category: "AUTH",
            severity: "HIGH",
            resourceType: "user",
            resourceId: userId,
          },
        );
      }
    });
    this.metrics.securityEventTotal.inc({ event: "password_set_or_changed" });
  }

  async resendVerification(email: string): Promise<void> {
    const normalizedEmail = this.normalizeEmail(email);
    const user = await this.prisma.user.findUnique({
      where: { normalizedEmail },
    });
    if (!user || user.status !== "PENDING_VERIFICATION") {
      return;
    }

    const verificationToken = this.generateSecureToken();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          verificationToken: this.hashToken(verificationToken),
          verificationExpiry: new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS),
        },
      });
      await this.email?.enqueue(tx, normalizedEmail, "verification", {
        token: verificationToken,
      });
    });
  }

  private normalizeEmail(email: string): string {
    return email.toLowerCase().trim();
  }

  private async validateUserPasswordPolicy(password: string, organizationIds: string[]) {
    const policies = await Promise.all([...new Set(organizationIds)].map(async (organizationId) =>
      (await this.organizationSecurityPolicy(organizationId)).passwordPolicy,
    ));
    const effective = {
      minLength: Math.max(8, ...policies.map((policy) => policy.minLength)),
      requireUppercase: policies.some((policy) => policy.requireUppercase),
      requireNumber: policies.some((policy) => policy.requireNumber),
      requireSpecialChar: policies.some((policy) => policy.requireSpecialChar),
    };
    this.passwordService.validateStrength(password, effective);
  }

  private async organizationSecurityPolicy(organizationId: string) {
    return withOrganizationTransaction(this.prisma, organizationId, async (tx) => {
      const organization = await tx.organization.findUnique({ where: { id: organizationId }, select: { settings: true } });
      const settings = organization?.settings && typeof organization.settings === "object" && !Array.isArray(organization.settings)
        ? organization.settings as Record<string, unknown>
        : {};
      const security = settings.security && typeof settings.security === "object" && !Array.isArray(settings.security)
        ? settings.security as Record<string, unknown>
        : {};
      const passwordPolicy = security.passwordPolicy && typeof security.passwordPolicy === "object" && !Array.isArray(security.passwordPolicy)
        ? security.passwordPolicy as Record<string, unknown>
        : {};
      const numberOr = (value: unknown, fallback: number) => Number.isInteger(value) && Number(value) >= 8 && Number(value) <= 128 ? Number(value) : fallback;
      const sessionTimeout = security.sessionTimeoutMinutes;
      return {
        sessionTimeoutMinutes: Number.isInteger(sessionTimeout) && Number(sessionTimeout) >= 15 && Number(sessionTimeout) <= 43200 ? Number(sessionTimeout) : 1440,
        mfaRequired: security.mfaRequired === true,
        passwordPolicy: {
          minLength: numberOr(passwordPolicy.minLength, 8),
          requireUppercase: typeof passwordPolicy.requireUppercase === "boolean" ? passwordPolicy.requireUppercase : true,
          requireNumber: typeof passwordPolicy.requireNumber === "boolean" ? passwordPolicy.requireNumber : true,
          requireSpecialChar: passwordPolicy.requireSpecialChar === true,
        },
      };
    });
  }

  private async recordLoginOutcome(
    userId: string,
    organizationId: string | undefined,
    eventType: string,
    reasonCode: string,
    outcome: "SUCCESS" | "FAILURE" = "FAILURE",
  ): Promise<void> {
    if (!organizationId) return;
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

  /** Keep lockout state and its tenant audit event in one commit. Row locking
   * makes simultaneous bad-password attempts count toward the same threshold. */
  private recordFailedPasswordAttempt(
    userId: string,
    organizationId?: string,
  ): Promise<Date | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { failedLoginAttempts: true },
      });
      if (!user) return null;
      const newAttempts = user.failedLoginAttempts + 1;
      const lockUntil =
        newAttempts >= LOGIN_LOCKOUT_THRESHOLD
          ? new Date(Date.now() + LOGIN_LOCKOUT_DURATION_MS)
          : null;
      await tx.user.update({
        where: { id: userId },
        data: { failedLoginAttempts: newAttempts, lockedUntil: lockUntil },
      });
      if (organizationId && this.audit) {
        await this.audit.recordForOrganizationInTransaction(
          tx,
          organizationId,
          {
            actorId: userId,
            actorType: "user",
            eventType: "auth.login.failed",
            category: "AUTH",
            severity: lockUntil ? "HIGH" : "MEDIUM",
            outcome: "FAILURE",
            resourceType: "user",
            resourceId: userId,
            metadata: { reasonCode: "invalid_credentials" },
          },
        );
      }
      return lockUntil;
    });
  }

  private generateSecureToken(): string {
    return randomBytes(32).toString("hex");
  }

  private hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }
}
