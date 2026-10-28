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
import { ConfirmTotpSetupDto } from "./dto/confirm-totp-setup.dto";
import { VerifyMfaDto } from "./dto/verify-mfa.dto";
import { VerifyWebauthnRegistrationDto } from "./dto/verify-webauthn-registration.dto";
import { WebauthnAuthenticateOptionsDto } from "./dto/webauthn-authenticate-options.dto";
import { MfaTotpService } from "./mfa-totp.service";
import { MfaWebauthnService } from "./mfa-webauthn.service";
import { MfaService } from "./mfa.service";
import { RecoveryCodesService } from "./recovery-codes.service";

/**
 * AM plan section 16. Setup/management endpoints are authenticated; the
 * single `POST /auth/mfa/verify` completion endpoint and the WebAuthn
 * authentication-options endpoint are `@Public()` — they run BEFORE a
 * session exists, authorized instead by possession of the short-lived
 * `mfaToken` from `AuthService.establishSession`, never by a Bearer token.
 */
@ApiTags("auth")
@Controller("auth/mfa")
@UseGuards(AuthRateLimitGuard)
export class MfaController {
  constructor(
    private readonly mfaService: MfaService,
    private readonly totpService: MfaTotpService,
    private readonly webauthnService: MfaWebauthnService,
    private readonly recoveryCodesService: RecoveryCodesService,
  ) {}

  @Get("status")
  status(@CurrentUser() user: AuthenticatedUser) {
    return this.mfaService.status(user.userId);
  }

  @Post("totp/setup")
  setupTotp(@CurrentUser() user: AuthenticatedUser) {
    return this.totpService.setup(user.userId, user.email);
  }

  @Post("totp/setup/verify")
  @HttpCode(HttpStatus.OK)
  confirmTotpSetup(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ConfirmTotpSetupDto,
  ) {
    return this.totpService.confirmSetup(user.userId, dto.deviceId, dto.code);
  }

  @Delete("totp/:deviceId")
  @HttpCode(HttpStatus.NO_CONTENT)
  async disableTotp(
    @CurrentUser() user: AuthenticatedUser,
    @Param("deviceId") deviceId: string,
  ): Promise<void> {
    await this.totpService.disable(user.userId, deviceId);
  }

  @Post("webauthn/register/options")
  registerOptions(@CurrentUser() user: AuthenticatedUser) {
    return this.webauthnService.generateRegistrationOptions(
      user.userId,
      user.email,
      user.email,
    );
  }

  @Post("webauthn/register/verify")
  @HttpCode(HttpStatus.OK)
  verifyRegistration(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: VerifyWebauthnRegistrationDto,
  ) {
    return this.webauthnService.verifyRegistration(
      user.userId,
      dto.name ?? "Security key",
      dto.response,
    );
  }

  @Delete("webauthn/:deviceId")
  @HttpCode(HttpStatus.NO_CONTENT)
  async disableWebauthn(
    @CurrentUser() user: AuthenticatedUser,
    @Param("deviceId") deviceId: string,
  ): Promise<void> {
    await this.webauthnService.disable(user.userId, deviceId);
  }

  @Public()
  @Throttle({ webauthnAuthOptions: { limit: 10, ttl: 60 * 1000 } })
  @Post("webauthn/authenticate/options")
  async authenticateOptions(@Body() dto: WebauthnAuthenticateOptionsDto) {
    const userId = await this.mfaService.resolveChallengeUserId(dto.mfaToken);
    return this.webauthnService.generateAuthenticationOptions(userId);
  }

  @Post("recovery/regenerate")
  regenerateRecoveryCodes(@CurrentUser() user: AuthenticatedUser) {
    return this.recoveryCodesService
      .generate(user.userId)
      .then((codes) => ({ recoveryCodes: codes }));
  }

  @Public()
  @Throttle({ mfaVerify: { limit: 5, ttl: 15 * 60 * 1000 } })
  @Post("verify")
  @HttpCode(HttpStatus.OK)
  async verify(
    @Body() dto: VerifyMfaDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const environment = loadEnvironment();
    const outcome = await this.mfaService.completeChallenge(
      dto.mfaToken,
      dto.method,
      { code: dto.code, assertionResponse: dto.assertionResponse },
      {
        ipAddress: request.ip ?? request.socket.remoteAddress ?? "unknown",
        userAgent: request.header("user-agent") ?? "",
      },
    );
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
}
