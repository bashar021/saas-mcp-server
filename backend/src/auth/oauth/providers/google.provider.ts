import { Injectable } from "@nestjs/common";
import { Configuration, allowInsecureRequests, discovery } from "openid-client";
import { loadEnvironment } from "../../../config/environment";
import type {
  OAuthProviderAdapter,
  ResolvedOAuthIdentity,
} from "../oauth-provider.interface";

/**
 * AM plan section 5: Google is a real OIDC provider — discovery +
 * `tokens.claims()` gives a cryptographically-verified id_token's claims
 * directly, no separate userinfo round trip needed.
 */
@Injectable()
export class GoogleOAuthProvider implements OAuthProviderAdapter {
  readonly key = "google" as const;
  readonly scope = "openid email profile";
  private configuration: Configuration | null = null;

  isConfigured(): boolean {
    const environment = loadEnvironment();
    return Boolean(
      environment.OAUTH_GOOGLE_CLIENT_ID &&
      environment.OAUTH_GOOGLE_CLIENT_SECRET,
    );
  }

  async getConfiguration(): Promise<Configuration> {
    if (this.configuration) return this.configuration;
    const environment = loadEnvironment();
    if (
      !environment.OAUTH_GOOGLE_CLIENT_ID ||
      !environment.OAUTH_GOOGLE_CLIENT_SECRET
    ) {
      throw new Error("Google OAuth is not configured");
    }
    const issuerUrl = new URL(environment.OAUTH_GOOGLE_ISSUER);
    this.configuration = await discovery(
      issuerUrl,
      environment.OAUTH_GOOGLE_CLIENT_ID,
      environment.OAUTH_GOOGLE_CLIENT_SECRET,
      undefined,
      // AM plan section 5: HTTP is refused by default (correctly, for the
      // real https://accounts.google.com); the only legitimate case for
      // plain HTTP is OAUTH_GOOGLE_ISSUER overridden to a loopback address
      // for local/test use (see oauth-google.integration.spec.ts) — real
      // production traffic never hits this branch.
      issuerUrl.hostname === "127.0.0.1" || issuerUrl.hostname === "localhost"
        ? { execute: [allowInsecureRequests] }
        : undefined,
    );
    return this.configuration;
  }

  async resolveIdentity(
    _config: Configuration,
    tokens: { claims(): unknown },
  ): Promise<ResolvedOAuthIdentity> {
    const claims = tokens.claims() as
      | {
          sub?: string;
          email?: string;
          email_verified?: boolean;
          name?: string;
          picture?: string;
        }
      | undefined;
    if (!claims?.sub || !claims.email) {
      throw new Error("Google id_token missing sub/email claims");
    }
    return {
      providerUserId: claims.sub,
      email: claims.email,
      emailVerified: claims.email_verified === true,
      name: claims.name ?? claims.email.split("@")[0] ?? claims.email,
      profile: claims as Record<string, unknown>,
    };
  }
}
