import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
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
import { Public } from "../decorators/public.decorator";
import {
  REFRESH_TOKEN_COOKIE_NAME,
  refreshTokenCookieOptions,
} from "../refresh-token-cookie";
import { ConsumeMagicLinkDto } from "./dto/consume-magic-link.dto";
import { RequestMagicLinkDto } from "./dto/request-magic-link.dto";
import { MagicLinkService } from "./magic-link.service";

/**
 * AM plan section 8/16. `verify` is POST (not the plan's `GET …?token=`) —
 * this is an API service, not a server-rendered page the user's browser
 * navigates to, and consuming a login token sets a cookie + returns a token
 * pair, which is the same POST-with-Set-Cookie shape every other
 * identity-establishing endpoint in this project already uses
 * (login/refresh).
 */
@ApiTags("auth")
@Controller("auth/magic-link")
@UseGuards(AuthRateLimitGuard)
export class MagicLinkController {
  constructor(
    private readonly magicLinkService: MagicLinkService,
  ) {}

  @Public()
  @Throttle({ magicLinkRequest: { limit: 3, ttl: 60 * 60 * 1000 } })
  @Post()
  @HttpCode(HttpStatus.OK)
  async request(@Body() dto: RequestMagicLinkDto, @Req() request: Request) {
    await this.magicLinkService.request(
      dto.email,
      request.ip ?? request.socket.remoteAddress ?? "unknown",
    );
    return { message: "If registered, a magic link was sent" };
  }

  @Public()
  @Throttle({ magicLinkVerify: { limit: 10, ttl: 60 * 60 * 1000 } })
  @Post("verify")
  @HttpCode(HttpStatus.OK)
  async verify(
    @Body() dto: ConsumeMagicLinkDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const environment = loadEnvironment();
    const outcome = await this.magicLinkService.consume(dto.token, {
      ipAddress: request.ip ?? request.socket.remoteAddress ?? "unknown",
      userAgent: request.header("user-agent") ?? "",
    });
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
}
