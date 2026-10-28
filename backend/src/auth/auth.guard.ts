import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { IS_PUBLIC_KEY } from "./decorators/public.decorator";
import { JwtVerificationService } from "./jwt-verification.service";
import type { AuthenticatedUser } from "./interfaces/authenticated-user.interface";
import { ApiKeyService } from "./api-key/api-key.service";
import { SessionService } from "../session/session.service";

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;
/** AM plan section 7/16: the unified-guard decision tree keys off this
 * prefix to route between the API-key and JWT verification paths. */
const API_KEY_PREFIX = "mcp_";

/**
 * AUTH plan section 8, extended by AM plan section 16 (Unified Authentication
 * Guard): global guard verifying every request's credential, registered as
 * APP_GUARD in AuthModule. `@Public()` routes (login, register, refresh,
 * password reset, JWKS, plus health/metrics already registered elsewhere)
 * skip verification entirely. A bearer value starting with `mcp_` is an API
 * key (M2M); anything else is a JWT access token — both resolve to the same
 * AuthenticatedUser shape so downstream code never needs to know which one
 * authenticated the request.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtVerificationService: JwtVerificationService,
    private readonly apiKeyService: ApiKeyService,
    private readonly sessionService: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const authorization = request.header("authorization")?.trim();
    const match = authorization ? BEARER_PATTERN.exec(authorization) : null;
    if (!match) {
      throw new UnauthorizedException("Bearer token is required");
    }
    const token = match[1];

    const user: AuthenticatedUser = token.startsWith(API_KEY_PREFIX)
      ? await this.apiKeyService.verifyAndResolvePrincipal(token)
      : await this.resolveFromJwt(token);
    request.user = user;
    return true;
  }

  private async resolveFromJwt(token: string): Promise<AuthenticatedUser> {
    const claims = await this.jwtVerificationService.verifyAccessToken(token);
    return this.sessionService.validateAccessPrincipal({
      userId: claims.sub,
      organizationId: claims.org_id,
      role: claims.role,
      sessionId: claims.sid,
      email: claims.email,
    });
  }
}
