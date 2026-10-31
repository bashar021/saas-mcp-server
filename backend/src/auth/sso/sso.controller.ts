import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { loadEnvironment } from "../../config/environment";
import { AuthRateLimitGuard } from "../auth-rate-limit.guard";
import { CurrentUser } from "../decorators/current-user.decorator";
import { Public } from "../decorators/public.decorator";
import type { AuthenticatedUser } from "../interfaces/authenticated-user.interface";
import {
  REFRESH_TOKEN_COOKIE_NAME,
  refreshTokenCookieOptions,
} from "../refresh-token-cookie";
import { SetSsoConfigDto } from "./dto/set-sso-config.dto";
import { SsoService } from "./sso.service";
import { PermissionsGuard } from "../../rbac/permissions.guard";
import { RequirePermissions } from "../../rbac/require-permissions.decorator";

/**
 * AM plan section 16. Config CRUD is scoped to the caller's own
 * organization with no further RBAC check (RBAC module doesn't exist —
 * same deferral pattern as ApiKeyController).
 */
@ApiTags("auth")
@Controller("auth/sso")
@UseGuards(AuthRateLimitGuard)
export class SsoController {
  constructor(private readonly ssoService: SsoService) {}

  @Public()
  @Get(":orgSlug")
  async initiate(
    @Param("orgSlug") orgSlug: string,
    @Res() response: Response,
  ): Promise<void> {
    const redirectUrl = await this.ssoService.initiate(orgSlug);
    response.redirect(redirectUrl);
  }

  @Public()
  @Throttle({ samlAcs: { limit: 20, ttl: 60 * 1000 } })
  @Post(":orgSlug/saml/acs")
  @HttpCode(HttpStatus.OK)
  async acs(
    @Param("orgSlug") orgSlug: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const environment = loadEnvironment();
    const outcome = await this.ssoService.handleAcs(
      orgSlug,
      request.body as Record<string, unknown>,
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

  @Get("config")
  @UseGuards(PermissionsGuard)
  @RequirePermissions("sso:manage")
  getConfig(@CurrentUser() user: AuthenticatedUser) {
    return this.ssoService.getConfig(user.organizationId);
  }

  @Post("config")
  @UseGuards(PermissionsGuard)
  @RequirePermissions("sso:manage")
  @HttpCode(HttpStatus.OK)
  async setConfig(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SetSsoConfigDto,
  ) {
    await this.ssoService.setConfig(user.organizationId, dto);
    return { message: "SSO configuration saved" };
  }

  @Delete("config")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteConfig(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.ssoService.deleteConfig(user.organizationId);
  }
}
