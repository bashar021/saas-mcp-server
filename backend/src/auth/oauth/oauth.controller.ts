import {
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { loadEnvironment } from "../../config/environment";
import { PrismaService } from "../../database/prisma.service";
import { AuthRateLimitGuard } from "../auth-rate-limit.guard";
import { CurrentUser } from "../decorators/current-user.decorator";
import { Public } from "../decorators/public.decorator";
import type { AuthenticatedUser } from "../interfaces/authenticated-user.interface";
import {
  REFRESH_TOKEN_COOKIE_NAME,
  refreshTokenCookieOptions,
} from "../refresh-token-cookie";
import { OAuthService } from "./oauth.service";

const OAUTH_STATE_COOKIE_NAME = "__mcp_oauth_state";
const OAUTH_STATE_COOKIE_PATH = "/api/v1/auth/oauth";

/**
 * AM plan section 16. The callback returns JSON directly (token pair or an
 * MFA challenge) rather than redirecting to a dashboard page — this project
 * has no frontend yet (every module so far is `mcp/backend` only); whatever
 * wires up the frontend later turns this JSON response into a redirect.
 */
@ApiTags("auth")
@Controller("auth/oauth")
@UseGuards(AuthRateLimitGuard)
export class OAuthController {
  constructor(
    private readonly oauthService: OAuthService,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Get(":provider")
  async initiate(
    @Param("provider") provider: string,
    @Res() response: Response,
  ): Promise<void> {
    const { authorizationUrl, stateCookieValue } =
      await this.oauthService.initiate(provider);
    const isProduction = loadEnvironment().NODE_ENV === "production";
    response.cookie(OAUTH_STATE_COOKIE_NAME, stateCookieValue, {
      httpOnly: true,
      secure: isProduction,
      // Lax, not Strict: this cookie must survive the IdP's top-level GET
      // redirect back to our callback, which SameSite=Strict would block.
      sameSite: "lax",
      path: OAUTH_STATE_COOKIE_PATH,
      maxAge: 10 * 60 * 1000,
    });
    response.redirect(authorizationUrl);
  }

  @Public()
  @Throttle({ oauthCallback: { limit: 20, ttl: 60 * 1000 } })
  @Get(":provider/callback")
  async callback(
    @Param("provider") provider: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const environment = loadEnvironment();
    const cookies = request.cookies as Record<string, string> | undefined;
    const stateCookieValue = cookies?.[OAUTH_STATE_COOKIE_NAME];
    response.clearCookie(OAUTH_STATE_COOKIE_NAME, {
      path: OAUTH_STATE_COOKIE_PATH,
    });

    const callbackUrl = new URL(request.originalUrl, environment.JWT_ISSUER);
    const outcome = await this.oauthService.handleCallback(
      provider,
      callbackUrl,
      stateCookieValue,
      {
        ipAddress: request.ip ?? request.socket.remoteAddress ?? "unknown",
        userAgent: request.header("user-agent") ?? "",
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
        environment.NODE_ENV === "production",
      ),
    );
    return outcome.loginResult;
  }

  @Get("accounts")
  listLinkedAccounts(@CurrentUser() user: AuthenticatedUser) {
    return this.prisma.oAuthAccount.findMany({
      where: { userId: user.userId },
      select: { id: true, provider: true, createdAt: true },
    });
  }

  /** AM plan section 13 "Account linking & lifecycle": never leave a user
   * with zero ways to authenticate. */
  @Delete("accounts/:id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async unlinkAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
  ): Promise<void> {
    const account = await this.prisma.oAuthAccount.findFirst({
      where: { id, userId: user.userId },
    });
    if (!account) throw new NotFoundException("Linked account not found");

    const [currentUser, otherOAuthAccountCount] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: user.userId } }),
      this.prisma.oAuthAccount.count({
        where: { userId: user.userId, id: { not: id } },
      }),
    ]);
    if (!currentUser.passwordHash && otherOAuthAccountCount === 0) {
      throw new ConflictException(
        "Cannot unlink your only authentication method. Set a password first.",
      );
    }

    await this.prisma.oAuthAccount.delete({ where: { id } });
  }
}
