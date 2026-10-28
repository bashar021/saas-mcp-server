import { createHash, randomBytes } from "node:crypto";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { AccountLinkingService } from "../src/auth/account-linking.service";
import { AuthMetricsService } from "../src/auth/auth-metrics.service";
import { AuthService } from "../src/auth/auth.service";
import { JwtVerificationService } from "../src/auth/jwt-verification.service";
import { OAuthStateService } from "../src/auth/oauth/oauth-state.service";
import { OAuthService } from "../src/auth/oauth/oauth.service";
import { GitHubOAuthProvider } from "../src/auth/oauth/providers/github.provider";
import { GoogleOAuthProvider } from "../src/auth/oauth/providers/google.provider";
import { SessionService } from "../src/session/session.service";
import { PrismaService } from "../src/database/prisma.service";
import { MetricsService } from "../src/observability/metrics/metrics.service";
import { TokenService } from "../src/auth/token.service";

const CLIENT_ID = "mock-client-id";
const CLIENT_SECRET = "mock-client-secret";

/**
 * authentication-methods-plan.md section 5: "stand up a minimal mock OIDC
 * provider... run the full authorization-code+PKCE+callback+account-linking
 * cycle against it as a live integration test." No real Google credentials
 * exist in this environment; this disposable server implements real OIDC
 * discovery, a real RS256-signed id_token, and real PKCE verification, so
 * every protocol/crypto step OAuthService actually performs is exercised for
 * real — only "is this specific id_token issuer really google.com" differs
 * from production, which the GOOGLE_OAUTH_ISSUER env override exists for.
 */
class MockOidcServer {
  private server: Server | null = null;
  private pendingCodes = new Map<
    string,
    { codeChallenge: string; redirectUri: string; nonce: string }
  >();
  issuer = "";

  constructor(
    private readonly privateKey: CryptoKey,
    private readonly publicJwk: Record<string, unknown>,
  ) {}

  async start(): Promise<void> {
    this.server = http.createServer((request, response) => {
      void this.handle(request, response);
    });
    await new Promise<void>((resolve) => {
      this.server!.listen(0, "127.0.0.1", resolve);
    });
    const { port } = this.server.address() as AddressInfo;
    this.issuer = `http://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server!.close((error) => (error ? reject(error) : resolve()));
    });
  }

  private async handle(
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): Promise<void> {
    const url = new URL(request.url ?? "/", this.issuer);

    if (url.pathname === "/.well-known/openid-configuration") {
      this.json(response, 200, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        jwks_uri: `${this.issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        grant_types_supported: ["authorization_code"],
        token_endpoint_auth_methods_supported: [
          "client_secret_post",
          "client_secret_basic",
        ],
        scopes_supported: ["openid", "email", "profile"],
      });
      return;
    }

    if (url.pathname === "/jwks") {
      this.json(response, 200, { keys: [this.publicJwk] });
      return;
    }

    if (url.pathname === "/authorize") {
      const redirectUri = url.searchParams.get("redirect_uri")!;
      const state = url.searchParams.get("state")!;
      const codeChallenge = url.searchParams.get("code_challenge")!;
      const nonce = url.searchParams.get("nonce") ?? "";
      const code = randomBytes(16).toString("hex");
      this.pendingCodes.set(code, { codeChallenge, redirectUri, nonce });

      const callback = new URL(redirectUri);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", state);
      response.writeHead(302, { Location: callback.toString() });
      response.end();
      return;
    }

    if (url.pathname === "/token" && request.method === "POST") {
      const body = await this.readBody(request);
      const params = new URLSearchParams(body);
      const code = params.get("code") ?? "";
      const codeVerifier = params.get("code_verifier") ?? "";
      const pending = this.pendingCodes.get(code);
      if (!pending) {
        this.json(response, 400, { error: "invalid_grant" });
        return;
      }
      const expectedChallenge = createHash("sha256")
        .update(codeVerifier)
        .digest("base64url");
      if (expectedChallenge !== pending.codeChallenge) {
        this.json(response, 400, { error: "invalid_grant: PKCE mismatch" });
        return;
      }
      this.pendingCodes.delete(code);

      const now = Math.floor(Date.now() / 1000);
      const idToken = await new SignJWT({
        email: "oauthuser@example.com",
        email_verified: true,
        name: "OAuth Test User",
        nonce: pending.nonce,
      })
        .setProtectedHeader({ alg: "RS256", kid: "mock-key" })
        .setSubject("mock-google-subject-1")
        .setIssuer(this.issuer)
        .setAudience(CLIENT_ID)
        .setIssuedAt(now)
        .setExpirationTime(now + 3600)
        .sign(this.privateKey);

      this.json(response, 200, {
        access_token: "mock-access-token",
        id_token: idToken,
        token_type: "Bearer",
        expires_in: 3600,
      });
      return;
    }

    response.writeHead(404);
    response.end();
  }

  private json(
    response: http.ServerResponse,
    status: number,
    body: unknown,
  ): void {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  }

  private readBody(request: http.IncomingMessage): Promise<string> {
    return new Promise((resolve) => {
      let data = "";
      request.on("data", (chunk) => (data += chunk));
      request.on("end", () => resolve(data));
    });
  }
}

describe("OAuth (Google adapter) against a real mock OIDC server", () => {
  let mockServer: MockOidcServer;
  let prisma: PrismaService;
  let oauthService: OAuthService;
  const createdOrganizationIds: string[] = [];

  beforeAll(async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256", {
      modulusLength: 2048,
    });
    const publicJwk = await exportJWK(publicKey);
    publicJwk.kid = "mock-key";
    publicJwk.alg = "RS256";
    publicJwk.use = "sig";

    mockServer = new MockOidcServer(privateKey, publicJwk);
    await mockServer.start();

    process.env.OAUTH_GOOGLE_ISSUER = mockServer.issuer;
    process.env.OAUTH_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.OAUTH_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.JWT_ISSUER = "http://localhost:4100/";

    prisma = new PrismaService();
    // Defensive cleanup: a prior run that failed before reaching afterAll's
    // cascade-delete of the Organization can leave the User/OAuthAccount
    // rows orphaned (Organization deletion cascades the Membership away, but
    // User/OAuthAccount are not owned by Organization) — start from a known
    // empty state rather than let that leftover `existingLink` short-circuit
    // account-linking with no active membership.
    await prisma.oAuthAccount.deleteMany({
      where: { user: { email: "oauthuser@example.com" } },
    });
    await prisma.user.deleteMany({ where: { email: "oauthuser@example.com" } });

    const metricsService = new MetricsService();
    metricsService.onModuleInit();
    const authMetrics = new AuthMetricsService(metricsService);
    const jwtVerificationService = new JwtVerificationService();
    const tokenService = new TokenService(jwtVerificationService);
    await tokenService.onModuleInit();
    const sessionService = new SessionService(prisma);
    const accountLinkingService = new AccountLinkingService(prisma);
    const authService = new AuthService(
      prisma,
      tokenService,
      // PasswordService is unused by the OAuth path — not constructed.
      undefined as never,
      sessionService,
      authMetrics,
    );
    const stateService = new OAuthStateService();
    oauthService = new OAuthService(
      prisma,
      accountLinkingService,
      authService,
      stateService,
      authMetrics,
      new GoogleOAuthProvider(),
      new GitHubOAuthProvider(),
    );
  });

  afterAll(async () => {
    await mockServer.stop();
    await prisma.oAuthAccount.deleteMany({
      where: { user: { email: "oauthuser@example.com" } },
    });
    await prisma.user.deleteMany({ where: { email: "oauthuser@example.com" } });
    await prisma.organization.deleteMany({
      where: { id: { in: createdOrganizationIds } },
    });
    await prisma.$disconnect();
  });

  it("completes the full PKCE authorization-code flow and creates an account", async () => {
    const { authorizationUrl, stateCookieValue } =
      await oauthService.initiate("google");

    // Simulate the browser: follow the real HTTP redirect chain through the
    // mock IdP's /authorize endpoint to get a real authorization code.
    const authorizeResponse = await fetch(authorizationUrl, {
      redirect: "manual",
    });
    expect(authorizeResponse.status).toBe(302);
    const callbackLocation = authorizeResponse.headers.get("location")!;
    expect(callbackLocation).toContain("/api/v1/auth/oauth/google/callback");

    const callbackUrl = new URL(callbackLocation);
    const outcome = await oauthService.handleCallback(
      "google",
      callbackUrl,
      stateCookieValue,
      { ipAddress: "127.0.0.1", userAgent: "jest-integration-test" },
    );

    expect(outcome.kind).toBe("success");
    if (outcome.kind !== "success") throw new Error("expected success");
    expect(outcome.loginResult.user.email).toBe("oauthuser@example.com");
    expect(outcome.refreshToken).toEqual(expect.any(String));

    const createdUser = await prisma.user.findUniqueOrThrow({
      where: { email: "oauthuser@example.com" },
    });
    expect(createdUser.emailVerified).toBe(true);
    expect(createdUser.status).toBe("ACTIVE");

    const linkedAccount = await prisma.oAuthAccount.findUnique({
      where: {
        provider_providerUserId: {
          provider: "GOOGLE",
          providerUserId: "mock-google-subject-1",
        },
      },
    });
    expect(linkedAccount?.userId).toBe(createdUser.id);

    const membership = await prisma.membership.findFirstOrThrow({
      where: { userId: createdUser.id },
    });
    createdOrganizationIds.push(membership.organizationId);

    // Second login with the same provider identity must sign in as the SAME
    // user, not create a duplicate (AM plan section 5 "Account Linking").
    const second = await oauthService.initiate("google");
    const secondAuthorize = await fetch(second.authorizationUrl, {
      redirect: "manual",
    });
    const secondCallbackUrl = new URL(secondAuthorize.headers.get("location")!);
    const secondOutcome = await oauthService.handleCallback(
      "google",
      secondCallbackUrl,
      second.stateCookieValue,
      { ipAddress: "127.0.0.1", userAgent: "jest-integration-test" },
    );
    expect(secondOutcome.kind).toBe("success");
    if (secondOutcome.kind !== "success") throw new Error("expected success");
    expect(secondOutcome.loginResult.user.id).toBe(createdUser.id);

    const accountCount = await prisma.oAuthAccount.count({
      where: { userId: createdUser.id },
    });
    expect(accountCount).toBe(1);
  });

  it("rejects a callback whose state does not match the signed cookie", async () => {
    const { stateCookieValue } = await oauthService.initiate("google");
    const forgedUrl = new URL(
      "http://localhost:4100/api/v1/auth/oauth/google/callback?code=anything&state=forged-state",
    );
    await expect(
      oauthService.handleCallback("google", forgedUrl, stateCookieValue, {
        ipAddress: "127.0.0.1",
        userAgent: "jest-integration-test",
      }),
    ).rejects.toThrow(/state/i);
  });
});
