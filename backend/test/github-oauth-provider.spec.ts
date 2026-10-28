import { GitHubOAuthProvider } from "../src/auth/oauth/providers/github.provider";

/**
 * authentication-methods-plan.md section 5: GitHub is plain OAuth 2.0, not
 * OIDC — its profile-mapping step (two REST calls, no id_token) is the only
 * GitHub-specific logic; the PKCE/state/token-exchange machinery it shares
 * with Google is already live-verified end-to-end in
 * oauth-google.integration.spec.ts, so this is a focused unit test of just
 * the profile-resolution mapping, not a second full mock-server round trip.
 */
describe("GitHubOAuthProvider.resolveIdentity", () => {
  const originalFetch = global.fetch;
  const originalClientId = process.env.OAUTH_GITHUB_CLIENT_ID;
  const originalClientSecret = process.env.OAUTH_GITHUB_CLIENT_SECRET;

  beforeAll(() => {
    process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
    process.env.OAUTH_GITHUB_CLIENT_ID = "test-client-id";
    process.env.OAUTH_GITHUB_CLIENT_SECRET = "test-client-secret";
  });

  afterAll(() => {
    global.fetch = originalFetch;
    process.env.OAUTH_GITHUB_CLIENT_ID = originalClientId;
    process.env.OAUTH_GITHUB_CLIENT_SECRET = originalClientSecret;
  });

  it("maps the primary verified email and profile fields", async () => {
    const fetchMock = jest.fn(async (url: string | URL) => {
      const path = url.toString();
      if (path.endsWith("/user")) {
        return new Response(
          JSON.stringify({
            id: 42,
            login: "octocat",
            name: "The Octocat",
            avatar_url: "https://example.com/avatar.png",
          }),
          { status: 200 },
        );
      }
      if (path.endsWith("/user/emails")) {
        return new Response(
          JSON.stringify([
            { email: "secondary@example.com", primary: false, verified: true },
            { email: "primary@example.com", primary: true, verified: true },
          ]),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${path}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GitHubOAuthProvider();
    expect(provider.isConfigured()).toBe(true);

    const identity = await provider.resolveIdentity(
      undefined as never,
      { access_token: "mock-token" } as never,
    );

    expect(identity).toEqual({
      providerUserId: "42",
      email: "primary@example.com",
      emailVerified: true,
      name: "The Octocat",
      profile: {
        login: "octocat",
        avatarUrl: "https://example.com/avatar.png",
      },
    });
  });

  it("falls back to a verified non-primary email when no primary is verified", async () => {
    global.fetch = jest.fn(async (url: string | URL) => {
      const path = url.toString();
      if (path.endsWith("/user")) {
        return new Response(
          JSON.stringify({
            id: 7,
            login: "nameless",
            name: null,
            avatar_url: "",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify([
          {
            email: "unverified-primary@example.com",
            primary: true,
            verified: false,
          },
          { email: "verified@example.com", primary: false, verified: true },
        ]),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const provider = new GitHubOAuthProvider();
    const identity = await provider.resolveIdentity(
      undefined as never,
      { access_token: "mock-token" } as never,
    );
    expect(identity.email).toBe("verified@example.com");
    expect(identity.name).toBe("nameless"); // falls back to login when name is null
  });

  it("throws when no verified email exists at all", async () => {
    global.fetch = jest.fn(async (url: string | URL) => {
      const path = url.toString();
      if (path.endsWith("/user")) {
        return new Response(
          JSON.stringify({ id: 1, login: "x", name: "X", avatar_url: "" }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify([
          { email: "nope@example.com", primary: true, verified: false },
        ]),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const provider = new GitHubOAuthProvider();
    await expect(
      provider.resolveIdentity(
        undefined as never,
        {
          access_token: "mock-token",
        } as never,
      ),
    ).rejects.toThrow("no verified email");
  });

  it("reports unconfigured when client credentials are absent", () => {
    delete process.env.OAUTH_GITHUB_CLIENT_ID;
    const provider = new GitHubOAuthProvider();
    expect(provider.isConfigured()).toBe(false);
    process.env.OAUTH_GITHUB_CLIENT_ID = "test-client-id";
  });
});
