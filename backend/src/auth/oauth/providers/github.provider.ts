import { Injectable } from "@nestjs/common";
import { Configuration } from "openid-client";
import { loadEnvironment } from "../../../config/environment";
import type {
  OAuthProviderAdapter,
  ResolvedOAuthIdentity,
} from "../oauth-provider.interface";

interface GitHubUser {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string;
}

interface GitHubEmail {
  email: string;
  primary: boolean;
  verified: boolean;
}

/**
 * AM plan section 5: GitHub is plain OAuth 2.0, not OIDC — there is no
 * discovery document and no id_token, so `Configuration` is constructed
 * manually with GitHub's fixed endpoints, and identity comes from two REST
 * calls to GitHub's own API using the access token, not from id_token claims.
 */
@Injectable()
export class GitHubOAuthProvider implements OAuthProviderAdapter {
  readonly key = "github" as const;
  readonly scope = "read:user user:email";
  private configuration: Configuration | null = null;

  isConfigured(): boolean {
    const environment = loadEnvironment();
    return Boolean(
      environment.OAUTH_GITHUB_CLIENT_ID &&
      environment.OAUTH_GITHUB_CLIENT_SECRET,
    );
  }

  async getConfiguration(): Promise<Configuration> {
    if (this.configuration) return this.configuration;
    const environment = loadEnvironment();
    if (
      !environment.OAUTH_GITHUB_CLIENT_ID ||
      !environment.OAUTH_GITHUB_CLIENT_SECRET
    ) {
      throw new Error("GitHub OAuth is not configured");
    }
    this.configuration = new Configuration(
      {
        issuer: "https://github.com",
        authorization_endpoint: environment.OAUTH_GITHUB_AUTHORIZATION_ENDPOINT,
        token_endpoint: environment.OAUTH_GITHUB_TOKEN_ENDPOINT,
      },
      environment.OAUTH_GITHUB_CLIENT_ID,
      environment.OAUTH_GITHUB_CLIENT_SECRET,
    );
    return this.configuration;
  }

  async resolveIdentity(
    _config: Configuration,
    tokens: { access_token: string },
  ): Promise<ResolvedOAuthIdentity> {
    const environment = loadEnvironment();
    const authHeaders = {
      Authorization: `Bearer ${tokens.access_token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "company-mcp-server",
    };

    const userResponse = await fetch(
      `${environment.OAUTH_GITHUB_API_BASE_URL}/user`,
      { headers: authHeaders },
    );
    if (!userResponse.ok) {
      throw new Error(`GitHub /user returned ${userResponse.status}`);
    }
    const user = (await userResponse.json()) as GitHubUser;

    const emailsResponse = await fetch(
      `${environment.OAUTH_GITHUB_API_BASE_URL}/user/emails`,
      { headers: authHeaders },
    );
    if (!emailsResponse.ok) {
      throw new Error(`GitHub /user/emails returned ${emailsResponse.status}`);
    }
    const emails = (await emailsResponse.json()) as GitHubEmail[];
    // A primary email that GitHub hasn't verified must NOT be trusted as a
    // verified identity — fall through to any other verified email instead.
    const primaryEmail =
      emails.find((entry) => entry.primary && entry.verified) ??
      emails.find((entry) => entry.verified);
    if (!primaryEmail) {
      throw new Error("GitHub account has no verified email");
    }

    return {
      providerUserId: String(user.id),
      email: primaryEmail.email,
      emailVerified: primaryEmail.verified,
      name: user.name ?? user.login,
      profile: { login: user.login, avatarUrl: user.avatar_url },
    };
  }
}
