import { z } from "zod";

// compose.yaml forwards unset optional vars as `${VAR:-}`, which is an
// EMPTY STRING, not an absent key — z.string().url().optional() only
// treats `undefined` as absent, so an empty string fails URL validation
// instead of being treated as "not set". This normalizes "" to undefined
// before the url() check runs.
const optionalUrl = () =>
  z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().url().optional(),
  );

const optionalSmtpUrl = () =>
  z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .string()
      .url()
      .refine((value) => {
        try {
          return ["smtp:", "smtps:"].includes(new URL(value).protocol);
        } catch {
          return false;
        }
      })
      .optional(),
  );

// PEM values in a .env file are conventionally written with literal `\n`
// escapes on one line (a real newline would break most .env parsers); this
// restores actual newlines before jose's importPKCS8/importSPKI parse the
// PEM. A value that already contains a real newline (e.g. a Docker secret
// mounted as a file and read via env var substitution) passes through
// unchanged.
const optionalPem = () =>
  z.preprocess(
    (value) =>
      value === "" || value === undefined
        ? undefined
        : String(value).includes("\n")
          ? value
          : String(value).replace(/\\n/g, "\n"),
    z.string().optional(),
  );

const environmentSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(4100),
    ALLOWED_HOSTS: z.string().default("localhost,127.0.0.1,::1"),
    DATABASE_URL: z.string().url(),
    REDIS_URL: optionalUrl(),
    JOBS_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    EMAIL_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    BILLING_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    STRIPE_SECRET_KEY: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^sk_(test|live)_[A-Za-z0-9]+$/)
        .optional(),
    ),
    STRIPE_WEBHOOK_SECRET: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^whsec_[A-Za-z0-9]+$/)
        .optional(),
    ),
    STRIPE_API_VERSION: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}(\.[a-z]+)?$/)
      .default("2025-04-30.basil"),
    BILLING_APP_URL: z.string().url().default("http://localhost:3000"),
    EMAIL_SMTP_URL: optionalSmtpUrl(),
    EMAIL_FROM: z.string().email().default("no-reply@example.invalid"),
    EMAIL_PAYLOAD_ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-f]{64}$/i, "must be 64 hex characters (32 bytes)")
      .default(
        "00000000000000000000000000000000000000000000000000000000000000e4",
      ),
    EMAIL_PAYLOAD_ENCRYPTION_KEY_PREVIOUS: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^[0-9a-f]{64}$/i)
        .optional(),
    ),
    WEBHOOK_ENCRYPTION_KEY: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^[0-9a-f]{64}$/i)
        .optional(),
    ),
    SECURITY_CONTACT_EMAIL: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().email().optional(),
    ),
    // DB plan section 8 (Read Replica Routing): optional connection string for
    // ReadReplicaPrismaService. Unset in every environment without a replica —
    // the service falls back to the primary connection when this is absent.
    DATABASE_REPLICA_URL: optionalUrl(),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    REQUEST_BODY_LIMIT: z
      .string()
      .regex(/^\d+(?:kb|mb)$/i, "must be a size such as 100kb or 2mb")
      .default("100kb"),
    REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(120_000)
      .default(30_000),
    RATE_LIMIT_TTL_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(3_600_000)
      .default(60_000),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100_000).default(100),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    CORS_MAX_AGE_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .max(86_400)
      .default(86_400),
    OUTBOUND_HTTP_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(120_000)
      .default(10_000),
    APP_VERSION: z.string().trim().min(1).max(64).default("0.1.0"),
    // observability-stack-plan.md section 5 (Metrics Endpoint): the acceptance
    // gate requires /metrics to use "an explicitly authorized scrape identity
    // or protected network route" — Prometheus scrapes with this as a bearer
    // token. A dev default exists so local tooling works out of the box; the
    // production branch below rejects the default.
    METRICS_SCRAPE_TOKEN: z
      .string()
      .min(16)
      .default("local-dev-metrics-token-change-me"),
    // Section 12/14: OTLP trace exporter endpoint (Tempo). Unset in an
    // environment without the observability compose stack running — the SDK
    // degrades gracefully (traces are dropped, not an application failure).
    OTEL_EXPORTER_OTLP_ENDPOINT: z
      .string()
      .url()
      .default("http://localhost:4318/v1/traces"),
    // Section 12 (Log Shipping): optional direct push to Loki. Absent by
    // default (no-op), matching the project's established pattern for
    // optional external dependencies (SENTRY_DSN, DATABASE_REPLICA_URL).
    LOKI_URL: optionalUrl(),
    // Section 18 (Error Tracking): optional Sentry DSN. Absent by default —
    // Sentry.init is never called, matching the no-op-when-unset pattern.
    SENTRY_DSN: optionalUrl(),
    // AUTH plan sections 5-7. Self-issued RS256 by default (Mode B — no
    // external identity provider configured); JWT_JWKS_URI switches
    // verification to an external IdP (Mode A) without any code change.
    // JWT_ISSUER defaults to a loopback URL that works for local development
    // only — production must set a real issuer (enforced below).
    JWT_ISSUER: z.string().url().default("http://localhost:4100/"),
    JWT_AUDIENCE: z.string().min(1).default("mcp-saas"),
    JWT_JWKS_URI: optionalUrl(),
    JWT_PRIVATE_KEY_PEM: optionalPem(),
    JWT_PUBLIC_KEY_PEM: optionalPem(),
    // JSON key ring: { activeKid, keys: [{ kid, privateKeyPem?, publicKeyPem, verifyUntil? }] }.
    // Inject the same version into every replica from the deployment secret store.
    JWT_KEY_RING_JSON: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().optional(),
    ),
    JWT_ACCESS_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(900)
      .default(900),
    JWT_REFRESH_TOKEN_TTL_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(90)
      .default(7),
    JWT_REMEMBER_ME_REFRESH_TOKEN_TTL_DAYS: z.coerce
      .number()
      .int()
      .min(7)
      .max(90)
      .default(30),
    SESSION_IDLE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(5 * 60 * 1000)
      .max(24 * 60 * 60 * 1000)
      .default(30 * 60 * 1000),
    SESSION_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    CORS_ORIGINS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .refine(
        (origins) => origins.every((origin) => URL.canParse(origin)),
        "must contain valid comma-separated origins",
      ),
    // authentication-methods-plan.md section 9/14: AES-256-GCM key for
    // encrypting TOTP secrets at rest (64 hex chars = 32 bytes). A dev default
    // exists so local tooling works out of the box; production rejects it
    // below, same pattern as METRICS_SCRAPE_TOKEN/JWT_PRIVATE_KEY_PEM.
    MFA_ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-f]{64}$/i, "must be 64 hex characters (32 bytes)")
      // Exactly 32 bytes (64 hex chars) — a prior version of this literal
      // was 60 characters, which `Buffer.from(_, "hex")` silently truncated
      // to a 30-byte key, failing AES-256-GCM with "Invalid key length" the
      // first time TOTP enrollment actually ran it (caught by
      // am-core-methods.integration.spec.ts; no unit test exercises this
      // default end-to-end against a real cipher).
      .default(
        "00000000000000000000000000000000000000000000000000000000000000de",
      ),
    // section 5: HMAC secret signing the OAuth PKCE/state cookie. Same
    // dev-default-rejected-in-production pattern as the keys above.
    OAUTH_STATE_SECRET: z
      .string()
      .min(32)
      .default("local-dev-oauth-state-secret-change-me-0000"),
    // section 5: provider credentials are individually optional — a provider
    // with no client ID/secret configured is simply unavailable (the plan's
    // own "unsupported methods remain disabled" acceptance criterion), not an
    // error. Redirect URIs default relative to JWT_ISSUER (this project's own
    // base origin — reused rather than adding a second "base URL" setting).
    OAUTH_GOOGLE_CLIENT_ID: z.string().optional(),
    OAUTH_GOOGLE_CLIENT_SECRET: z.string().optional(),
    // Overridable so integration tests can point "Google" at a disposable
    // mock OIDC server instead of the real https://accounts.google.com.
    OAUTH_GOOGLE_ISSUER: z
      .string()
      .url()
      .default("https://accounts.google.com"),
    OAUTH_GITHUB_CLIENT_ID: z.string().optional(),
    OAUTH_GITHUB_CLIENT_SECRET: z.string().optional(),
    // GitHub has no OIDC discovery document — these are its fixed real
    // endpoints by default, overridable the same way for tests.
    OAUTH_GITHUB_AUTHORIZATION_ENDPOINT: z
      .string()
      .url()
      .default("https://github.com/login/oauth/authorize"),
    OAUTH_GITHUB_TOKEN_ENDPOINT: z
      .string()
      .url()
      .default("https://github.com/login/oauth/access_token"),
    OAUTH_GITHUB_API_BASE_URL: z
      .string()
      .url()
      .default("https://api.github.com"),
    // section 6: the SP's own entity ID, sent in every AuthnRequest and
    // checked against the Audience restriction in the IdP's assertion.
    SAML_SP_ENTITY_ID: z.string().min(1).default("mcp-saas-sp"),
  })
  .superRefine((environment, context) => {
    if (
      environment.JWT_KEY_RING_JSON &&
      (environment.JWT_JWKS_URI ||
        environment.JWT_PRIVATE_KEY_PEM ||
        environment.JWT_PUBLIC_KEY_PEM)
    ) {
      context.addIssue({
        code: "custom",
        path: ["JWT_KEY_RING_JSON"],
        message:
          "JWT_KEY_RING_JSON cannot be combined with legacy PEM or remote JWKS settings",
      });
    }
    if (environment.NODE_ENV === "production" && !environment.EMAIL_ENABLED) {
      context.addIssue({
        code: "custom",
        path: ["EMAIL_ENABLED"],
        message: "production requires configured durable email delivery",
      });
    }
    if (
      environment.BILLING_ENABLED &&
      (!environment.STRIPE_SECRET_KEY || !environment.STRIPE_WEBHOOK_SECRET)
    ) {
      context.addIssue({
        code: "custom",
        path: ["STRIPE_SECRET_KEY"],
        message: "BILLING_ENABLED requires Stripe API and webhook secrets",
      });
    }
    if (environment.BILLING_ENABLED && !environment.JOBS_ENABLED) {
      context.addIssue({
        code: "custom",
        path: ["JOBS_ENABLED"],
        message: "BILLING_ENABLED requires durable background jobs",
      });
    }
    if (
      environment.NODE_ENV === "production" &&
      environment.BILLING_ENABLED &&
      new URL(environment.BILLING_APP_URL).protocol !== "https:"
    ) {
      context.addIssue({
        code: "custom",
        path: ["BILLING_APP_URL"],
        message: "production billing return URLs require HTTPS",
      });
    }
    if (
      environment.NODE_ENV === "production" &&
      environment.BILLING_ENABLED &&
      !environment.STRIPE_SECRET_KEY?.startsWith("sk_live_")
    ) {
      context.addIssue({
        code: "custom",
        path: ["STRIPE_SECRET_KEY"],
        message: "production billing requires a live Stripe secret key",
      });
    }
    if (environment.NODE_ENV === "production" && environment.JOBS_ENABLED) {
      const redisUrl = environment.REDIS_URL
        ? new URL(environment.REDIS_URL)
        : null;
      if (redisUrl && redisUrl.protocol !== "rediss:") {
        context.addIssue({
          code: "custom",
          path: ["REDIS_URL"],
          message: "production Redis connections must use TLS (rediss://)",
        });
      }
      if (redisUrl && !redisUrl.password) {
        context.addIssue({
          code: "custom",
          path: ["REDIS_URL"],
          message: "production Redis connections require authentication",
        });
      }
      const smtpUrl = environment.EMAIL_SMTP_URL
        ? new URL(environment.EMAIL_SMTP_URL)
        : null;
      if (smtpUrl && smtpUrl.protocol !== "smtps:") {
        context.addIssue({
          code: "custom",
          path: ["EMAIL_SMTP_URL"],
          message:
            "production email transport must use implicit TLS (smtps://)",
        });
      }
    }
    if (
      environment.NODE_ENV === "production" &&
      environment.EMAIL_PAYLOAD_ENCRYPTION_KEY ===
        "00000000000000000000000000000000000000000000000000000000000000e4"
    ) {
      context.addIssue({
        code: "custom",
        path: ["EMAIL_PAYLOAD_ENCRYPTION_KEY"],
        message:
          "the local email encryption key must not be used in production",
      });
    }
    if (
      environment.NODE_ENV === "production" &&
      environment.CORS_ORIGINS.length === 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["CORS_ORIGINS"],
        message: "at least one explicit origin is required in production",
      });
    }
    const productionHosts = environment.ALLOWED_HOSTS.split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean);
    if (
      environment.NODE_ENV === "production" &&
      productionHosts.every((host) =>
        ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host),
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["ALLOWED_HOSTS"],
        message: "an explicit host allowlist is required in production",
      });
    }
    if (environment.JOBS_ENABLED && !environment.REDIS_URL) {
      context.addIssue({
        code: "custom",
        path: ["REDIS_URL"],
        message: "JOBS_ENABLED requires REDIS_URL",
      });
    }
    if (environment.EMAIL_ENABLED) {
      if (!environment.JOBS_ENABLED) {
        context.addIssue({
          code: "custom",
          path: ["JOBS_ENABLED"],
          message: "EMAIL_ENABLED requires JOBS_ENABLED",
        });
      }
      if (!environment.EMAIL_SMTP_URL) {
        context.addIssue({
          code: "custom",
          path: ["EMAIL_SMTP_URL"],
          message: "EMAIL_ENABLED requires EMAIL_SMTP_URL",
        });
      }
      if (!environment.EMAIL_PAYLOAD_ENCRYPTION_KEY) {
        context.addIssue({
          code: "custom",
          path: ["EMAIL_PAYLOAD_ENCRYPTION_KEY"],
          message: "EMAIL_ENABLED requires a 32-byte payload encryption key",
        });
      }
    }
    if (
      environment.NODE_ENV === "production" &&
      environment.METRICS_SCRAPE_TOKEN === "local-dev-metrics-token-change-me"
    ) {
      context.addIssue({
        code: "custom",
        path: ["METRICS_SCRAPE_TOKEN"],
        message: "the default scrape token must not be used in production",
      });
    }
    // AUTH plan section 7: production must sign with a real, persisted key
    // pair — an ephemeral in-process key (the development fallback) would
    // invalidate every session on every restart/redeploy.
    if (
      environment.NODE_ENV === "production" &&
      !environment.JWT_PRIVATE_KEY_PEM &&
      !environment.JWT_KEY_RING_JSON
    ) {
      context.addIssue({
        code: "custom",
        path: ["JWT_PRIVATE_KEY_PEM"],
        message: "production requires a persisted JWT signing key",
      });
    }
    if (
      environment.NODE_ENV === "production" &&
      !environment.JWT_JWKS_URI &&
      !environment.JWT_PUBLIC_KEY_PEM &&
      !environment.JWT_KEY_RING_JSON
    ) {
      context.addIssue({
        code: "custom",
        path: ["JWT_PUBLIC_KEY_PEM"],
        message: "production requires JWT_JWKS_URI or JWT_PUBLIC_KEY_PEM",
      });
    }
    if (
      environment.NODE_ENV === "production" &&
      environment.MFA_ENCRYPTION_KEY ===
        "00000000000000000000000000000000000000000000000000000000000000de"
    ) {
      context.addIssue({
        code: "custom",
        path: ["MFA_ENCRYPTION_KEY"],
        message: "the default encryption key must not be used in production",
      });
    }
    if (
      environment.NODE_ENV === "production" &&
      environment.OAUTH_STATE_SECRET ===
        "local-dev-oauth-state-secret-change-me-0000"
    ) {
      context.addIssue({
        code: "custom",
        path: ["OAUTH_STATE_SECRET"],
        message:
          "the default OAuth state secret must not be used in production",
      });
    }
  });

export type Environment = z.infer<typeof environmentSchema>;

export function loadEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): Environment {
  const parsed = environmentSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map(
        ({ path, message }) => `${path.join(".") || "environment"}: ${message}`,
      )
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
