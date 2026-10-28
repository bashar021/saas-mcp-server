import { randomBytes } from "node:crypto";
import {
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import {
  authorizationCodeGrant,
  buildAuthorizationUrl,
  calculatePKCECodeChallenge,
  randomPKCECodeVerifier,
} from "openid-client";
import { loadEnvironment } from "../../config/environment";
import { PrismaService } from "../../database/prisma.service";
import { AccountLinkingService } from "../account-linking.service";
import { AuthMetricsService } from "../auth-metrics.service";
import { AuthService, type LoginOutcome } from "../auth.service";
import { OAuthStateService } from "./oauth-state.service";
import type {
  OAuthProviderAdapter,
  OAuthProviderKey,
} from "./oauth-provider.interface";
import { GitHubOAuthProvider } from "./providers/github.provider";
import { GoogleOAuthProvider } from "./providers/google.provider";

export interface OAuthInitiation {
  authorizationUrl: string;
  stateCookieValue: string;
}

/**
 * AM plan section 5: provider-agnostic orchestration. Every adapter resolves
 * to the same identity shape, so this service never branches on provider
 * beyond looking one up by key.
 */
@Injectable()
export class OAuthService {
  private readonly providers: Map<OAuthProviderKey, OAuthProviderAdapter>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly accountLinking: AccountLinkingService,
    private readonly authService: AuthService,
    private readonly stateService: OAuthStateService,
    private readonly metrics: AuthMetricsService,
    google: GoogleOAuthProvider,
    github: GitHubOAuthProvider,
  ) {
    this.providers = new Map<OAuthProviderKey, OAuthProviderAdapter>([
      ["google", google],
      ["github", github],
    ]);
  }

  private getProvider(key: string): OAuthProviderAdapter {
    const provider = this.providers.get(key as OAuthProviderKey);
    if (!provider || !provider.isConfigured()) {
      // Plan's own acceptance criterion: "unsupported methods remain
      // disabled" — an unconfigured provider looks like it doesn't exist,
      // not like a server error.
      throw new NotFoundException(`OAuth provider '${key}' is not available`);
    }
    return provider;
  }

  private redirectUri(providerKey: string): string {
    const base = loadEnvironment().JWT_ISSUER;
    return new URL(
      `/api/v1/auth/oauth/${providerKey}/callback`,
      base,
    ).toString();
  }

  async initiate(providerKey: string): Promise<OAuthInitiation> {
    const provider = this.getProvider(providerKey);
    const config = await provider.getConfiguration();

    const codeVerifier = randomPKCECodeVerifier();
    const codeChallenge = await calculatePKCECodeChallenge(codeVerifier);
    const state = randomBytes(16).toString("hex");
    const nonce = randomBytes(16).toString("hex");

    const authorizationUrl = buildAuthorizationUrl(config, {
      redirect_uri: this.redirectUri(providerKey),
      scope: provider.scope,
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    });

    const stateCookieValue = this.stateService.sign({
      provider: provider.key,
      codeVerifier,
      nonce,
      state,
      issuedAt: Date.now(),
    });

    return { authorizationUrl: authorizationUrl.toString(), stateCookieValue };
  }

  async handleCallback(
    providerKey: string,
    callbackUrl: URL,
    stateCookieValue: string | undefined,
    meta: { ipAddress: string; userAgent: string },
  ): Promise<LoginOutcome> {
    if (!stateCookieValue) {
      throw new UnauthorizedException("Missing OAuth state cookie");
    }
    const provider = this.getProvider(providerKey);
    const queryState = callbackUrl.searchParams.get("state") ?? "";
    const statePayload = this.stateService.verify(stateCookieValue, queryState);
    if (statePayload.provider !== provider.key) {
      throw new UnauthorizedException("OAuth state/provider mismatch");
    }

    const config = await provider.getConfiguration();
    let tokens;
    try {
      tokens = await authorizationCodeGrant(config, callbackUrl, {
        pkceCodeVerifier: statePayload.codeVerifier,
        expectedState: statePayload.state,
        // GitHub issues no id_token; nonce validation only applies to OIDC
        // providers that return one, so it's conditional per-provider.
        ...(provider.key === "google"
          ? { expectedNonce: statePayload.nonce }
          : {}),
      });
    } catch (error) {
      this.metrics.oauthLoginTotal.inc({
        provider: provider.key,
        status: "token_exchange_failed",
      });
      throw error;
    }

    const identity = await provider.resolveIdentity(config, tokens);
    if (!identity.emailVerified) {
      // AM plan section 5 "Account Linking Strategy": an unverified email
      // on the provider's side cannot be trusted to prove ownership — this
      // is exactly the account-takeover vector the plan calls out.
      this.metrics.oauthLoginTotal.inc({
        provider: provider.key,
        status: "email_unverified",
      });
      throw new UnauthorizedException(
        "Provider did not confirm this email address is verified",
      );
    }

    const existingLink = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerUserId: {
          provider: provider.key.toUpperCase() as "GOOGLE" | "GITHUB",
          providerUserId: identity.providerUserId,
        },
      },
      include: { user: true },
    });

    let userId: string;
    if (existingLink) {
      userId = existingLink.userId;
      await this.prisma.oAuthAccount.update({
        where: { id: existingLink.id },
        data: { profile: identity.profile as Prisma.InputJsonValue },
      });
    } else {
      const { user, created } =
        await this.accountLinking.findOrCreateUserByEmail(
          identity.email,
          identity.name,
        );
      userId = user.id;
      await this.prisma.oAuthAccount.create({
        data: {
          userId,
          provider: provider.key.toUpperCase() as "GOOGLE" | "GITHUB",
          providerUserId: identity.providerUserId,
          profile: identity.profile as Prisma.InputJsonValue,
        },
      });
      this.metrics.oauthLoginTotal.inc({
        provider: provider.key,
        status: created ? "account_created" : "account_linked",
      });
    }

    const membership = await this.authService.resolvePrimaryMembership(userId);
    if (!membership) {
      throw new UnauthorizedException("No active organization membership");
    }
    const user =
      existingLink?.user ??
      (await this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
      }));

    const outcome = await this.authService.establishSession(
      { id: user.id, name: user.name, email: user.email },
      membership,
      { ...meta, authMethod: `OAUTH_${provider.key.toUpperCase()}` },
    );
    this.metrics.oauthLoginTotal.inc({
      provider: provider.key,
      status: outcome.kind === "mfa_required" ? "mfa_required" : "success",
    });
    return outcome;
  }
}
