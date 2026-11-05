import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { loadEnvironment } from "../config/environment";
import { PrismaService } from "../database/prisma.service";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import { AuthService } from "./auth.service";
import { AuthRateLimitGuard } from "./auth-rate-limit.guard";
import { CurrentUser } from "./decorators/current-user.decorator";
import { Public } from "./decorators/public.decorator";
import { DeviceFingerprintService } from "./device-fingerprint.service";
import { ForgotPasswordDto } from "./dto/forgot-password.dto";
import { LoginDto } from "./dto/login.dto";
import { RegisterDto } from "./dto/register.dto";
import { ResendVerificationDto } from "./dto/resend-verification.dto";
import { ResetPasswordDto } from "./dto/reset-password.dto";
import { SetPasswordDto } from "./dto/set-password.dto";
import { SwitchOrganizationDto } from "./dto/switch-organization.dto";
import { VerifyEmailDto } from "./dto/verify-email.dto";
import { isApiKeySessionId } from "./api-key/api-key.service";
import type { AuthenticatedUser } from "./interfaces/authenticated-user.interface";
import {
  REFRESH_TOKEN_COOKIE_NAME,
  clearedRefreshTokenCookieOptions,
  refreshTokenCookieOptions,
} from "./refresh-token-cookie";
import { TokenService } from "./token.service";

function requestMeta(request: Request): {
  ipAddress: string;
  userAgent: string;
} {
  return {
    ipAddress: request.ip ?? request.socket.remoteAddress ?? "unknown",
    userAgent: request.header("user-agent") ?? "",
  };
}

/**
 * AUTH plan section 23. Mounted under the project's existing `/api/v1`
 * convention (configure-application.ts) rather than the plan's literal
 * unprefixed `/auth/*` paths — that convention postdates this plan.
 */
@ApiTags("auth")
@Controller("auth")
@UseGuards(AuthRateLimitGuard)
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly tokenService: TokenService,
    private readonly deviceFingerprintService: DeviceFingerprintService,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Throttle({ login: { limit: 5, ttl: 15 * 60 * 1000 } })
  @Post("login")
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const environment = loadEnvironment();
    const meta = {
      ...requestMeta(request),
      deviceFingerprint: this.deviceFingerprintService.generate(request),
      rememberMe: dto.rememberMe,
    };
    const outcome = await this.authService.login(dto.email, dto.password, meta);
    if (outcome.kind === "mfa_required") {
      return {
        mfaRequired: true,
        mfaToken: outcome.mfaToken,
        methods: outcome.methods,
      };
    }
    response.cookie(
      REFRESH_TOKEN_COOKIE_NAME,
      outcome.refreshToken,
      refreshTokenCookieOptions(
        Math.max(0, outcome.refreshTokenExpiresAt.getTime() - Date.now()),
        environment.NODE_ENV === "production",
      ),
    );
    return outcome.loginResult;
  }

  @Public()
  @Throttle({ register: { limit: 3, ttl: 60 * 60 * 1000 } })
  @Post("register")
  @HttpCode(HttpStatus.CREATED)
  register(@Body() dto: RegisterDto) {
    return this.authService.register(
      dto.email,
      dto.password,
      dto.name,
      dto.invitationToken,
    );
  }

  @Public()
  @Throttle({ refresh: { limit: 30, ttl: 60 * 60 * 1000 } })
  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const environment = loadEnvironment();
    const cookies = request.cookies as Record<string, string> | undefined;
    const rawRefreshToken = cookies?.[REFRESH_TOKEN_COOKIE_NAME];
    if (!rawRefreshToken) {
      throw new UnauthorizedException("Refresh token cookie is required");
    }

    const { loginResult, refreshToken, refreshTokenExpiresAt } =
      await this.authService.refreshTokens(
        rawRefreshToken,
        requestMeta(request),
      );
    response.cookie(
      REFRESH_TOKEN_COOKIE_NAME,
      refreshToken,
      refreshTokenCookieOptions(
        Math.max(0, refreshTokenExpiresAt.getTime() - Date.now()),
        environment.NODE_ENV === "production",
      ),
    );
    return loginResult;
  }

  @Post("switch-org")
  @HttpCode(HttpStatus.OK)
  async switchOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SwitchOrganizationDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (isApiKeySessionId(user.sessionId)) {
      throw new UnauthorizedException(
        "Organization switching requires an interactive session",
      );
    }
    const outcome = await this.authService.switchOrganization(
      user.userId,
      dto.organizationId,
      user.sessionId,
      {
        ...requestMeta(request),
        deviceFingerprint: this.deviceFingerprintService.generate(request),
      },
    );
    if (outcome.kind === "mfa_required") {
      return {
        mfaRequired: true,
        mfaToken: outcome.mfaToken,
        methods: outcome.methods,
      };
    }
    response.cookie(
      REFRESH_TOKEN_COOKIE_NAME,
      outcome.refreshToken,
      refreshTokenCookieOptions(
        Math.max(0, outcome.refreshTokenExpiresAt.getTime() - Date.now()),
        loadEnvironment().NODE_ENV === "production",
      ),
    );
    return outcome.loginResult;
  }

  @Post("logout")
  @HttpCode(HttpStatus.OK)
  async logout(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    // Same reasoning as `me()` — an API key has no Session row to revoke,
    // and "logging out" an M2M credential isn't a meaningful operation
    // (use DELETE /auth/api-keys/:id to revoke the key itself instead).
    if (isApiKeySessionId(user.sessionId)) {
      throw new UnauthorizedException(
        "Cannot log out an API-key-authenticated request; revoke the key instead",
      );
    }
    await this.authService.logout(user.sessionId);
    response.cookie(
      REFRESH_TOKEN_COOKIE_NAME,
      "",
      clearedRefreshTokenCookieOptions(
        loadEnvironment().NODE_ENV === "production",
      ),
    );
    return { message: "Logged out successfully" };
  }

  @Post("logout-all")
  @HttpCode(HttpStatus.OK)
  async logoutAll(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    const sessionsRevoked = await this.authService.logoutAll(user.userId);
    response.cookie(
      REFRESH_TOKEN_COOKIE_NAME,
      "",
      clearedRefreshTokenCookieOptions(
        loadEnvironment().NODE_ENV === "production",
      ),
    );
    return { message: "Logged out from all devices", sessionsRevoked };
  }

  @Public()
  @Throttle({ forgotPassword: { limit: 3, ttl: 60 * 60 * 1000 } })
  @Post("forgot-password")
  @HttpCode(HttpStatus.OK)
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    await this.authService.forgotPassword(dto.email);
    return { message: "If registered, a reset link was sent" };
  }

  @Public()
  @Throttle({ resetPassword: { limit: 5, ttl: 60 * 60 * 1000 } })
  @Post("reset-password")
  @HttpCode(HttpStatus.OK)
  async resetPassword(@Body() dto: ResetPasswordDto) {
    await this.authService.resetPassword(dto.token, dto.newPassword);
    return { message: "Password reset successful. Please log in." };
  }

  @Public()
  @Throttle({ verifyEmail: { limit: 10, ttl: 60 * 60 * 1000 } })
  @Post("verify-email")
  @HttpCode(HttpStatus.OK)
  async verifyEmail(@Body() dto: VerifyEmailDto) {
    await this.authService.verifyEmail(dto.token);
    return { message: "Email verified. You can now log in." };
  }

  @Public()
  @Throttle({ resendVerification: { limit: 3, ttl: 60 * 60 * 1000 } })
  @Post("resend-verification")
  @HttpCode(HttpStatus.OK)
  async resendVerification(@Body() dto: ResendVerificationDto) {
    await this.authService.resendVerification(dto.email);
    return {
      message:
        "If this email is registered and pending verification, a new link was sent.",
    };
  }

  @Post("password/set")
  @HttpCode(HttpStatus.OK)
  async setPassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SetPasswordDto,
  ) {
    await this.authService.setPassword(
      user.userId,
      dto.newPassword,
      dto.currentPassword,
    );
    return { message: "Password set successfully" };
  }

  @Get("me")
  async me(@CurrentUser() user: AuthenticatedUser) {
    // AM plan section 7: an API-key-authenticated request has no real
    // Session row — its sessionId is a pseudo-id (see
    // isApiKeySessionId's doc comment for why this check is required, not
    // optional: found live, this crashed with an "Error creating UUID"
    // Prisma error before the guard was added).
    return withTenantTransaction(this.prisma, async (tx) => {
      const sessionLookup = isApiKeySessionId(user.sessionId)
        ? Promise.resolve(null)
        : tx.session.findUnique({ where: { id: user.sessionId } });

      const [record, membership, activeSession] = await Promise.all([
        tx.user.findUnique({ where: { id: user.userId } }),
        tx.membership.findUnique({
          where: {
            userId_organizationId: {
              userId: user.userId,
              organizationId: user.organizationId,
            },
          },
          include: { organization: true },
        }),
        sessionLookup,
      ]);

      return {
        user: { id: user.userId, name: record?.name ?? "", email: user.email },
        organization: membership
          ? {
              id: membership.organizationId,
              name: membership.organization.name,
              role: membership.role,
            }
          : undefined,
        session: activeSession
          ? {
              id: activeSession.id,
              createdAt: activeSession.createdAt,
              ipAddress: activeSession.ipAddress,
              userAgent: activeSession.userAgent,
            }
          : undefined,
      };
    });
  }
}
