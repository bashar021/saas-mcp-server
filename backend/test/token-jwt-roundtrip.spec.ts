import { UnauthorizedException } from "@nestjs/common";
import { JwtVerificationService } from "../src/auth/jwt-verification.service";
import { TokenService } from "../src/auth/token.service";

// AUTH plan sections 5-7: proves the self-issued ("Mode B") signing path and
// the verification path agree, end to end, without a JWKS HTTP round trip —
// TokenService's ephemeral dev key is handed directly to
// JwtVerificationService via setDevelopmentJwks, exactly as main.ts boots it.
describe("TokenService + JwtVerificationService round trip", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@localhost:5432/test",
      JWT_ISSUER: "https://mcp.test/",
      JWT_AUDIENCE: "company-mcp-test",
    });
    delete process.env.JWT_PRIVATE_KEY_PEM;
    delete process.env.JWT_PUBLIC_KEY_PEM;
    delete process.env.JWT_JWKS_URI;
  });

  async function buildServices(): Promise<{
    tokenService: TokenService;
    jwtVerificationService: JwtVerificationService;
  }> {
    const jwtVerificationService = new JwtVerificationService();
    await jwtVerificationService.onModuleInit(); // warns, no key configured yet
    const tokenService = new TokenService(jwtVerificationService);
    await tokenService.onModuleInit(); // generates ephemeral key, pushes JWKS in
    return { tokenService, jwtVerificationService };
  }

  it("verifies a token this process signed itself", async () => {
    const { tokenService, jwtVerificationService } = await buildServices();

    const pair = await tokenService.generateTokenPair({
      sub: "user-1",
      org_id: "org-1",
      role: "ADMIN",
      sid: "session-1",
      email: "user@example.com",
    });

    const claims = await jwtVerificationService.verifyAccessToken(
      pair.accessToken,
    );
    expect(claims.sub).toBe("user-1");
    expect(claims.org_id).toBe("org-1");
    expect(claims.role).toBe("ADMIN");
    expect(claims.sid).toBe("session-1");
    expect(claims.email).toBe("user@example.com");
  });

  it("rejects a token verified against a different process's key", async () => {
    const { tokenService } = await buildServices();
    const pair = await tokenService.generateTokenPair({
      sub: "user-1",
      org_id: "org-1",
      role: "MEMBER",
      sid: "session-1",
      email: "user@example.com",
    });

    const { jwtVerificationService: otherVerifier } = await buildServices();
    await expect(
      otherVerifier.verifyAccessToken(pair.accessToken),
    ).rejects.toThrow(UnauthorizedException);
  });

  it("rejects a malformed token outright", async () => {
    const { jwtVerificationService } = await buildServices();
    await expect(
      jwtVerificationService.verifyAccessToken("not-a-jwt"),
    ).rejects.toThrow(UnauthorizedException);
  });

  it("refresh tokens are opaque (not JWTs) and hash deterministically", () => {
    const tokenService = new TokenService(new JwtVerificationService());
    const { raw, hash } = tokenService.generateRefreshToken();
    expect(raw).toMatch(/^[0-9a-f]{128}$/);
    expect(hash).toBe(tokenService.hashRefreshToken(raw));
    expect(hash).not.toBe(raw);
  });

  it("exposes a public JWKS containing only public key material", async () => {
    const { tokenService } = await buildServices();
    const jwks = tokenService.getPublicJwks();
    expect(jwks.keys).toHaveLength(1);
    const [key] = jwks.keys;
    expect(key.kid).toBe("mcp-key-1");
    expect(key.alg).toBe("RS256");
    // Private-key JWK fields (d, p, q, dp, dq, qi) must never be present.
    expect(key.d).toBeUndefined();
  });
});
