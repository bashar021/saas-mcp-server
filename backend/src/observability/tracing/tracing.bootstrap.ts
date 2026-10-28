// observability-stack-plan.md section 14. MUST be the first thing required
// in main.ts (after dotenv/config, which populates the env vars this file
// reads) and BEFORE any NestJS/express/pg import — OpenTelemetry's
// auto-instrumentation monkey-patches Node's http and pg modules the first
// time they are required, so the patch must land before anything else pulls
// them in via require().
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { Resource } from "@opentelemetry/resources";
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";
import { PinoInstrumentation } from "@opentelemetry/instrumentation-pino";
import type { IncomingMessage } from "node:http";

const IGNORED_PATHS = new Set(["/health/live", "/health/ready", "/metrics"]);

// Section 15: HTTP, PostgreSQL (via Prisma's underlying driver), and Pino
// are auto-instrumented. fs/dns are disabled — high-volume, low-value spans
// per the plan's own guidance. The exporter target is optional in every
// environment without the observability compose stack running: a batch
// span processor that fails to reach its OTLP endpoint only logs a
// diagnostic warning, it never throws or crashes the process — this is the
// graceful degradation the plan's acceptance criteria for local dev require.
const sdk = new NodeSDK({
  resource: new Resource({
    [ATTR_SERVICE_NAME]: "mcp-server",
    [ATTR_SERVICE_VERSION]: process.env.APP_VERSION ?? "0.1.0",
  }),
  // NodeSDK wraps traceExporter in its own BatchSpanProcessor internally,
  // using the sdk-trace-base version that matches its own dependency tree.
  // Constructing BatchSpanProcessor directly from the project's own
  // @opentelemetry/sdk-trace-base import caused a type conflict: auto-
  // instrumentations-node pulls in a second, differently-versioned
  // sdk-trace-base transitively, and TypeScript sees two incompatible
  // Span/SpanProcessor types. Using traceExporter avoids ever touching that
  // second copy's types from this file.
  traceExporter: new OTLPTraceExporter({
    url:
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT ??
      "http://localhost:4318/v1/traces",
  }),
  instrumentations: [
    getNodeAutoInstrumentations({
      "@opentelemetry/instrumentation-http": {
        ignoreIncomingRequestHook: (request: IncomingMessage) =>
          IGNORED_PATHS.has((request.url ?? "").split("?")[0] ?? ""),
      },
      "@opentelemetry/instrumentation-fs": { enabled: false },
      "@opentelemetry/instrumentation-dns": { enabled: false },
    }),
    new PinoInstrumentation(),
  ],
});

sdk.start();

process.on("SIGTERM", () => {
  void sdk.shutdown();
});

export { sdk };
