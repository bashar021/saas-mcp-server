import { Controller, Get, VERSION_NEUTRAL } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import type { JWK } from "jose";
import { Public } from "./decorators/public.decorator";
import { TokenService } from "./token.service";
import { loadEnvironment } from "../config/environment";

/**
 * AUTH plan section 6 ("Mode B — Self-Issued"): this server signs its own
 * access tokens and serves its own public key here so JwtVerificationService
 * (or any future external verifier) can validate them without a shared
 * secret. Unversioned and excluded from the global "api" prefix (see
 * configure-application.ts), matching the standard `/.well-known/` path
 * convention the same way `/health` and `/metrics` are unversioned.
 */
@ApiExcludeController()
@Controller({ path: ".well-known", version: VERSION_NEUTRAL })
@SkipThrottle()
export class JwksController {
  constructor(private readonly tokenService: TokenService) {}

  @Public()
  @Get("jwks.json")
  getJwks(): { keys: JWK[] } {
    return this.tokenService.getPublicJwks();
  }

  @Public()
  @Get("openid-configuration")
  getOpenIdConfiguration() {
    const environment = loadEnvironment();
    const issuer = environment.JWT_ISSUER.replace(/\/$/, "");
    return {
      issuer: environment.JWT_ISSUER,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      token_endpoint: `${issuer}/api/v1/auth/refresh`,
      id_token_signing_alg_values_supported: ["RS256"],
      response_types_supported: ["token"],
      subject_types_supported: ["public"],
    };
  }
}
