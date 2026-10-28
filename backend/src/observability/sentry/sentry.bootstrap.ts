import * as Sentry from "@sentry/nestjs";
import { nodeProfilingIntegration } from "@sentry/profiling-node";

const IGNORED_TRACE_PATHS = ["/health", "/ready", "/metrics"];

/**
 * observability-stack-plan.md section 18. No-op when SENTRY_DSN is unset —
 * this environment has no real Sentry account to verify against, matching
 * the project's established pattern for optional external dependencies
 * (DATABASE_REPLICA_URL, READONLY_DATABASE_USER). The integration code path
 * itself is what this delivers; live verification needs a real DSN.
 */
export function bootstrapSentry(): void {
  if (!process.env.SENTRY_DSN) return;

  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV ?? "development",
    release: process.env.APP_VERSION ?? "0.1.0",
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1.0,
    profilesSampleRate: process.env.NODE_ENV === "production" ? 0.01 : 0,
    integrations: [nodeProfilingIntegration()],
    sendDefaultPii: false,
    tracesSampler: (samplingContext) => {
      const name = samplingContext.name ?? "";
      if (IGNORED_TRACE_PATHS.some((path) => name.includes(path))) return 0;
      return process.env.NODE_ENV === "production" ? 0.1 : 1.0;
    },
    beforeSend(event) {
      if (event.request?.headers) {
        delete event.request.headers["authorization"];
        delete event.request.headers["cookie"];
        delete event.request.headers["x-api-key"];
      }
      return event;
    },
  });
}
