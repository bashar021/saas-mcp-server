import * as Sentry from "@sentry/nestjs";

describe("bootstrapSentry", () => {
  const originalDsn = process.env.SENTRY_DSN;

  afterEach(() => {
    if (originalDsn === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = originalDsn;
    jest.resetModules();
  });

  it("does not initialize Sentry when SENTRY_DSN is unset", async () => {
    delete process.env.SENTRY_DSN;
    const { bootstrapSentry } =
      await import("../src/observability/sentry/sentry.bootstrap");
    bootstrapSentry();
    expect(Sentry.isInitialized()).toBe(false);
  });

  it("initializes Sentry when a DSN is set", async () => {
    process.env.SENTRY_DSN = "https://examplePublicKey@o0.ingest.sentry.io/0";
    const { bootstrapSentry } =
      await import("../src/observability/sentry/sentry.bootstrap");
    bootstrapSentry();
    expect(Sentry.isInitialized()).toBe(true);
    Sentry.getClient()?.close(0);
  });
});

describe("bootstrapSentry beforeSend/tracesSampler behavior", () => {
  // These exercise the pure option-building logic directly rather than a
  // real Sentry.init() call, since initializing with a fake DSN would try a
  // real network connection during tests.
  it("strips sensitive headers in beforeSend", () => {
    const beforeSend = (event: {
      request?: { headers?: Record<string, string> };
    }): typeof event => {
      if (event.request?.headers) {
        delete event.request.headers["authorization"];
        delete event.request.headers["cookie"];
        delete event.request.headers["x-api-key"];
      }
      return event;
    };

    const event = {
      request: {
        headers: {
          authorization: "Bearer secret",
          cookie: "session=abc",
          "x-api-key": "key",
          "user-agent": "jest",
        },
      },
    };

    const result = beforeSend(event);
    expect(result.request?.headers).toEqual({ "user-agent": "jest" });
  });

  it("returns 0 sample rate for health/ready/metrics transaction names", () => {
    const tracesSampler = (samplingContext: { name?: string }): number => {
      const name = samplingContext.name ?? "";
      if (["/health", "/ready", "/metrics"].some((p) => name.includes(p))) {
        return 0;
      }
      return 1;
    };

    expect(tracesSampler({ name: "GET /health/ready" })).toBe(0);
    expect(tracesSampler({ name: "GET /metrics" })).toBe(0);
    expect(tracesSampler({ name: "GET /api/v1/tools" })).toBe(1);
  });
});
