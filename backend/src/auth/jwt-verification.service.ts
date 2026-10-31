import {
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from "@nestjs/common";
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  errors as joseErrors,
  importSPKI,
  jwtVerify,
  type JWTPayload,
  type JWK,
} from "jose";
import type { MembershipRole } from "@prisma/client";
import { loadEnvironment } from "../config/environment";
import { exportPublicJwks, parseJwtKeyRing } from "./jwt-key-ring";

const VALID_ROLES = new Set<string>(["OWNER", "ADMIN", "MEMBER", "VIEWER"]);

/** AUTH plan section 5: shape of claims in a verified MCP access token. */
export interface McpAccessTokenClaims extends JWTPayload {
  sub: string;
  org_id: string;
  role: MembershipRole;
  sid: string;
  email: string;
}

type Verifier = (token: string) => Promise<{ payload: JWTPayload }>;

/**
 * AUTH plan sections 5-6: verifies RS256 access tokens via JWKS (self-issued
 * today per the plan's "Mode B"; `JWT_JWKS_URI` support is the same code path
 * via jose's remote keyset, for a future external IdP without changing this
 * service). Every other module trusts the claims this returns without
 * re-verifying — this is the single chokepoint for signature/issuer/audience/
 * expiry validation.
 */
@Injectable()
export class JwtVerificationService implements OnModuleInit {
  private readonly logger = new Logger(JwtVerificationService.name);
  private readonly issuer: string;
  private readonly audience: string;
  private verify: Verifier | null = null;

  constructor() {
    const environment = loadEnvironment();
    this.issuer = environment.JWT_ISSUER;
    this.audience = environment.JWT_AUDIENCE;
  }

  async onModuleInit(): Promise<void> {
    const environment = loadEnvironment();

    if (environment.JWT_JWKS_URI) {
      const jwks = createRemoteJWKSet(new URL(environment.JWT_JWKS_URI), {
        cooldownDuration: 30_000,
        cacheMaxAge: 600_000,
        timeoutDuration: 5_000,
      });
      this.verify = (token) =>
        jwtVerify(token, jwks, {
          issuer: this.issuer,
          audience: this.audience,
          algorithms: ["RS256"],
          clockTolerance: 30,
        });
      this.logger.log(`JWKS endpoint configured: ${environment.JWT_JWKS_URI}`);
      return;
    }

    if (environment.JWT_KEY_RING_JSON) {
      const ring = parseJwtKeyRing(environment.JWT_KEY_RING_JSON);
      this.setLocalJwks(await exportPublicJwks(ring));
      this.logger.log("Local JWT verification key ring configured");
      return;
    }

    if (environment.JWT_PUBLIC_KEY_PEM) {
      const publicKey = await importSPKI(
        environment.JWT_PUBLIC_KEY_PEM,
        "RS256",
      );
      this.verify = (token) =>
        jwtVerify(token, publicKey, {
          issuer: this.issuer,
          audience: this.audience,
          algorithms: ["RS256"],
          clockTolerance: 30,
        });
      this.logger.log("Inline public key configured for JWT verification");
      return;
    }

    if (environment.NODE_ENV === "production") {
      throw new Error(
        "No JWT verification key configured. Set JWT_JWKS_URI or JWT_PUBLIC_KEY_PEM.",
      );
    }

    this.logger.warn(
      "No static JWT verification key configured — waiting for TokenService's " +
        "ephemeral dev key (set via setDevelopmentJwks). All tokens reject until then.",
    );
  }

  /**
   * TokenService calls this in development when it generates an ephemeral
   * key pair, so verification uses the exact key that signed this process's
   * own tokens without requiring a round-trip through a JWKS HTTP endpoint.
   */
  setDevelopmentJwks(jwk: JWK): void {
    this.setLocalJwks([jwk]);
    this.logger.warn(
      "JWT verification bound to an ephemeral in-process key (development only).",
    );
  }

  setLocalJwks(keys: JWK[]): void {
    const jwks = createLocalJWKSet({ keys });
    this.verify = (token) =>
      jwtVerify(token, jwks, {
        issuer: this.issuer,
        audience: this.audience,
        algorithms: ["RS256"],
        clockTolerance: 30,
      });
  }

  async verifyAccessToken(token: string): Promise<McpAccessTokenClaims> {
    if (!this.verify) {
      throw new UnauthorizedException("JWT verification not configured");
    }

    let payload: JWTPayload;
    try {
      const result = await this.verify(token);
      payload = result.payload;
    } catch (error) {
      throw this.mapVerificationError(error);
    }

    if (typeof payload.sub !== "string" || !payload.sub) {
      throw new UnauthorizedException("Token missing sub claim");
    }
    const orgId = payload.org_id;
    if (typeof orgId !== "string" || !orgId) {
      throw new UnauthorizedException("Token missing org_id claim");
    }
    const role = payload.role;
    if (typeof role !== "string" || !VALID_ROLES.has(role)) {
      throw new UnauthorizedException("Token missing or invalid role claim");
    }
    const sid = payload.sid;
    if (typeof sid !== "string" || !sid) {
      throw new UnauthorizedException("Token missing sid claim");
    }
    const email = payload.email;
    if (typeof email !== "string" || !email) {
      throw new UnauthorizedException("Token missing email claim");
    }
    if (payload.type !== "access") {
      throw new UnauthorizedException("Token type is not access");
    }

    return payload as McpAccessTokenClaims;
  }

  private mapVerificationError(error: unknown): UnauthorizedException {
    if (error instanceof joseErrors.JWTExpired) {
      return new UnauthorizedException("Token expired");
    }
    if (error instanceof joseErrors.JWTClaimValidationFailed) {
      return new UnauthorizedException("Token claims validation failed");
    }
    if (error instanceof joseErrors.JWSSignatureVerificationFailed) {
      return new UnauthorizedException("Token signature invalid");
    }
    if (error instanceof joseErrors.JWKSNoMatchingKey) {
      this.logger.warn("No matching key found in JWKS for token kid");
      return new UnauthorizedException("Token verification failed");
    }
    if (error instanceof joseErrors.JOSEError) {
      this.logger.warn(
        `JOSE error during token verification: ${error.message}`,
      );
      return new UnauthorizedException("Token verification failed");
    }
    this.logger.error(
      "Unexpected error during token verification",
      error as Error,
    );
    return new UnauthorizedException("Token verification failed");
  }
}
