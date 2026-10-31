import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import {
  SignJWT,
  exportJWK,
  generateKeyPair,
  importPKCS8,
  importSPKI,
  type JWK,
} from "jose";
import type { MembershipRole } from "@prisma/client";
import { loadEnvironment } from "../config/environment";
import { JwtVerificationService } from "./jwt-verification.service";
import {
  exportPublicJwks,
  parseJwtKeyRing,
  validateActiveKeyPair,
} from "./jwt-key-ring";

const LEGACY_KEY_ID = "mcp-key-1";

export interface AccessTokenPayload {
  sub: string;
  org_id: string;
  role: MembershipRole;
  sid: string;
  email: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: Date;
  refreshTokenExpiresAt: Date;
}

/**
 * AUTH plan section 7: signs self-issued RS256 access tokens and generates
 * opaque refresh tokens. Refresh tokens are deliberately NOT JWTs — see the
 * plan's rationale (revocability, no claims leak on theft, token rotation) —
 * they are random bytes whose SHA-256 hash is the only thing ever persisted.
 */
@Injectable()
export class TokenService implements OnModuleInit {
  private readonly logger = new Logger(TokenService.name);
  private readonly issuer: string;
  private readonly audience: string;
  private readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlMs: number;
  readonly rememberMeRefreshTokenTtlMs: number;

  private privateKey: CryptoKey | null = null;
  private publicJwk: JWK | null = null;
  private publicJwks: JWK[] = [];
  private activeKid = LEGACY_KEY_ID;

  constructor(private readonly jwtVerificationService: JwtVerificationService) {
    const environment = loadEnvironment();
    this.issuer = environment.JWT_ISSUER;
    this.audience = environment.JWT_AUDIENCE;
    this.accessTokenTtlSeconds = environment.JWT_ACCESS_TOKEN_TTL_SECONDS;
    this.refreshTokenTtlMs =
      environment.JWT_REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
    this.rememberMeRefreshTokenTtlMs =
      environment.JWT_REMEMBER_ME_REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
  }

  async onModuleInit(): Promise<void> {
    const environment = loadEnvironment();

    if (environment.JWT_KEY_RING_JSON) {
      const ring = parseJwtKeyRing(environment.JWT_KEY_RING_JSON);
      this.privateKey = await validateActiveKeyPair(ring);
      this.activeKid = ring.activeKid;
      this.publicJwks = await exportPublicJwks(ring);
      this.publicJwk =
        this.publicJwks.find((key) => key.kid === ring.activeKid) ?? null;
      this.jwtVerificationService.setLocalJwks(this.publicJwks);
      this.logger.log(
        `Loaded JWT key ring (${this.publicJwks.length} verification keys)`,
      );
      return;
    }

    if (environment.JWT_PRIVATE_KEY_PEM) {
      this.privateKey = await importPKCS8(
        environment.JWT_PRIVATE_KEY_PEM,
        "RS256",
      );
      if (environment.JWT_PUBLIC_KEY_PEM) {
        const publicKey = await importSPKI(
          environment.JWT_PUBLIC_KEY_PEM,
          "RS256",
        );
        this.publicJwk = await this.toSigningJwk(publicKey);
        this.publicJwks = [this.publicJwk];
      }
      this.logger.log("Loaded RS256 signing key from environment");
      return;
    }

    if (environment.NODE_ENV === "production") {
      throw new Error(
        "Production requires JWT_PRIVATE_KEY_PEM (and JWT_PUBLIC_KEY_PEM for the JWKS endpoint).",
      );
    }

    // Development: an ephemeral key pair generated fresh every boot. Tokens
    // signed before a restart will fail verification after one — acceptable
    // for local development, never used when NODE_ENV=production (above).
    const { privateKey, publicKey } = await generateKeyPair("RS256", {
      modulusLength: 2048,
    });
    this.privateKey = privateKey;
    this.publicJwk = await this.toSigningJwk(publicKey);
    this.publicJwks = [this.publicJwk];
    this.jwtVerificationService.setDevelopmentJwks(this.publicJwk);
    this.logger.warn("Generated ephemeral RS256 key pair (development only)");
  }

  async signAccessToken(payload: AccessTokenPayload): Promise<string> {
    if (!this.privateKey) {
      throw new Error("Token signing key not initialized");
    }
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      type: "access",
      org_id: payload.org_id,
      role: payload.role,
      sid: payload.sid,
      email: payload.email,
    })
      .setProtectedHeader({ alg: "RS256", kid: this.activeKid })
      .setSubject(payload.sub)
      .setIssuer(this.issuer)
      .setAudience(this.audience)
      .setIssuedAt(now)
      .setJti(randomUUID())
      .setExpirationTime(now + this.accessTokenTtlSeconds)
      .sign(this.privateKey);
  }

  accessTokenExpiresAt(): Date {
    return new Date(Date.now() + this.accessTokenTtlSeconds * 1000);
  }

  /** Returns the raw token (sent to the client) and its hash (persisted). */
  generateRefreshToken(): { raw: string; hash: string } {
    const raw = randomBytes(64).toString("hex");
    return { raw, hash: this.hashRefreshToken(raw) };
  }

  hashRefreshToken(raw: string): string {
    return createHash("sha256").update(raw).digest("hex");
  }

  async generateTokenPair(payload: AccessTokenPayload): Promise<TokenPair> {
    const accessToken = await this.signAccessToken(payload);
    const { raw: refreshToken } = this.generateRefreshToken();
    const now = Date.now();
    return {
      accessToken,
      refreshToken,
      accessTokenExpiresAt: new Date(now + this.accessTokenTtlSeconds * 1000),
      refreshTokenExpiresAt: new Date(now + this.refreshTokenTtlMs),
    };
  }

  /** `/.well-known/jwks.json` — public key only, never the private key. */
  getPublicJwks(): { keys: JWK[] } {
    return { keys: this.publicJwks };
  }

  private async toSigningJwk(publicKey: CryptoKey): Promise<JWK> {
    const jwk = await exportJWK(publicKey);
    jwk.kid = this.activeKid;
    jwk.use = "sig";
    jwk.alg = "RS256";
    return jwk;
  }
}
