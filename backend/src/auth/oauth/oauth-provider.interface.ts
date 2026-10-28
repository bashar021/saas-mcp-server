import type { Configuration, TokenEndpointResponse } from "openid-client";

export type OAuthProviderKey = "google" | "github";

export interface ResolvedOAuthIdentity {
  providerUserId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  profile: Record<string, unknown>;
}

/**
 * AM plan section 5: one adapter per provider. Google is a real OIDC
 * provider (discovery + `tokens.claims()`); GitHub is plain OAuth 2.0 (no
 * discovery document, no id_token — manual `Configuration` + a REST profile
 * fetch). Both converge on the same `ResolvedOAuthIdentity` shape so
 * OAuthService's account-linking step never branches on provider.
 */
export interface OAuthProviderAdapter {
  readonly key: OAuthProviderKey;
  readonly scope: string;
  isConfigured(): boolean;
  getConfiguration(): Promise<Configuration>;
  resolveIdentity(
    config: Configuration,
    tokens: TokenEndpointResponse & { claims(): unknown },
  ): Promise<ResolvedOAuthIdentity>;
}
