import { randomBytes } from "node:crypto";
import { loadEnvironment } from "../src/config/environment";

describe("loadEnvironment", () => {
  it("rejects a missing database URL before startup", () => {
    expect(() => loadEnvironment({ NODE_ENV: "test" })).toThrow(
      /Invalid environment configuration: DATABASE_URL:/,
    );
  });

  // AUTH plan section 7: a persisted signing key (or JWKS_URI/PUBLIC_KEY_PEM
  // for verification) is required in production — fixture shared by every
  // production-mode test below so each one only asserts its own concern.
  const PRODUCTION_JWT_FIXTURE = {
    JWT_PRIVATE_KEY_PEM:
      "-----BEGIN PRIVATE KEY-----\nstub\n-----END PRIVATE KEY-----\n",
    JWT_PUBLIC_KEY_PEM:
      "-----BEGIN PUBLIC KEY-----\nstub\n-----END PUBLIC KEY-----\n",
  };

  // authentication-methods-plan.md section 9/5: production also rejects the
  // default MFA encryption key / OAuth state secret, same pattern as above.
  const PRODUCTION_AM_FIXTURE = {
    MFA_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    OAUTH_STATE_SECRET: "a-real-production-oauth-state-secret-0123456789",
  };

  it("normalizes configured production CORS origins", () => {
    const environment = loadEnvironment({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://app:password@localhost:5432/mcp",
      CORS_ORIGINS: "https://console.example.com, https://admin.example.com",
      // observability-stack-plan.md section 5: production rejects the
      // default scrape token, so an explicit one is required here too.
      METRICS_SCRAPE_TOKEN: "production-metrics-token-0123456789",
      ...PRODUCTION_JWT_FIXTURE,
      ...PRODUCTION_AM_FIXTURE,
    });

    expect(environment.CORS_ORIGINS).toEqual([
      "https://console.example.com",
      "https://admin.example.com",
    ]);
  });

  it("rejects production startup without an explicit CORS origin", () => {
    expect(() =>
      loadEnvironment({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://app:password@localhost:5432/mcp",
        ...PRODUCTION_JWT_FIXTURE,
      }),
    ).toThrow(
      /CORS_ORIGINS: at least one explicit origin is required in production/,
    );
  });

  it("rejects production startup without a persisted JWT signing key", () => {
    expect(() =>
      loadEnvironment({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://app:password@localhost:5432/mcp",
        CORS_ORIGINS: "https://console.example.com",
      }),
    ).toThrow(
      /JWT_PRIVATE_KEY_PEM: production requires a persisted JWT signing key/,
    );
  });

  it("accepts a production JWKS URI in place of an inline public key", () => {
    const environment = loadEnvironment({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://app:password@localhost:5432/mcp",
      CORS_ORIGINS: "https://console.example.com",
      METRICS_SCRAPE_TOKEN: "production-metrics-token-0123456789",
      JWT_PRIVATE_KEY_PEM: PRODUCTION_JWT_FIXTURE.JWT_PRIVATE_KEY_PEM,
      JWT_JWKS_URI: "https://idp.example.com/.well-known/jwks.json",
      ...PRODUCTION_AM_FIXTURE,
    });

    expect(environment.JWT_JWKS_URI).toBe(
      "https://idp.example.com/.well-known/jwks.json",
    );
  });

  it("treats an empty-string optional URL as unset (compose ${VAR:-} forwards '', not absent)", () => {
    const environment = loadEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://app:password@localhost:5432/mcp",
      SENTRY_DSN: "",
      LOKI_URL: "",
      DATABASE_REPLICA_URL: "",
    });

    expect(environment.SENTRY_DSN).toBeUndefined();
    expect(environment.LOKI_URL).toBeUndefined();
    expect(environment.DATABASE_REPLICA_URL).toBeUndefined();
  });

  it("restores escaped newlines in a PEM env var", () => {
    const environment = loadEnvironment({
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://app:password@localhost:5432/mcp",
      JWT_PRIVATE_KEY_PEM:
        "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n",
    });

    expect(environment.JWT_PRIVATE_KEY_PEM).toBe(
      "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
    );
  });

  it("rejects malformed request body limits", () => {
    expect(() =>
      loadEnvironment({
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://app:password@localhost:5432/mcp",
        REQUEST_BODY_LIMIT: "unbounded",
      }),
    ).toThrow(/REQUEST_BODY_LIMIT:/);
  });
});
