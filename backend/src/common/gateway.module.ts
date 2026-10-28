import { randomUUID } from "node:crypto";
import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import type { IncomingMessage, ServerResponse } from "node:http";
import { trace } from "@opentelemetry/api";
import { LoggerModule } from "nestjs-pino";
import { loadEnvironment } from "../config/environment";
import { GlobalExceptionFilter } from "./filters/global-exception.filter";
import { GlobalIpRateLimitGuard } from "./guards/global-ip-rate-limit.guard";
import { AppHttpModule } from "./http/app-http.module";
import { RequestTimeoutInterceptor } from "./interceptors/request-timeout.interceptor";

@Module({
  imports: [
    LoggerModule.forRootAsync({
      useFactory: () => {
        const environment = loadEnvironment();
        return {
          pinoHttp: {
            level: environment.LOG_LEVEL,
            genReqId: (request: IncomingMessage, response: ServerResponse) => {
              const supplied =
                request.headers["x-request-id"] ??
                request.headers["x-correlation-id"];
              const requestId =
                typeof supplied === "string" ? supplied : randomUUID();
              response.setHeader("x-request-id", requestId);
              return requestId;
            },
            autoLogging: {
              // observability-stack-plan.md section 11: health and metrics
              // endpoints are excluded from request logging (high-volume,
              // zero debugging value).
              ignore: (request: IncomingMessage) =>
                request.url?.startsWith("/health/") ||
                request.url?.startsWith("/metrics") ||
                false,
            },
            redact: {
              paths: [
                "req.headers.authorization",
                "req.headers.cookie",
                "req.body.password",
                "req.body.token",
                "req.body.accessToken",
                "req.body.refreshToken",
              ],
              censor: "[REDACTED]",
            },
            // observability-stack-plan.md section 10 (Structured Log Format
            // & Correlation): injects traceId/spanId from the active
            // OpenTelemetry span into every log line, so a log line in Loki
            // can be correlated to a trace in Tempo. No-op (fields omitted)
            // when there is no active span — e.g. outside of an
            // HTTP-instrumented request, or when the OTel exporter has
            // nothing to report to.
            mixin: () => {
              const spanContext = trace.getActiveSpan()?.spanContext();
              return spanContext
                ? { traceId: spanContext.traceId, spanId: spanContext.spanId }
                : {};
            },
            // observability-stack-plan.md section 12 (Log Shipping): option
            // A, "pino-loki transport (push from app), chosen for dev" —
            // this single-container deployment has no Docker-log-scraping
            // Promtail sidecar, so a direct HTTP push is what's actually
            // verifiable here. No-op (plain stdout, unchanged behavior) when
            // LOKI_URL is unset. The explicit pino/file stdout target
            // replicates pino's own default destination, since specifying
            // *any* transport replaces that default.
            transport: environment.LOKI_URL
              ? {
                  targets: [
                    { target: "pino/file", options: { destination: 1 } },
                    {
                      target: "pino-loki",
                      options: {
                        host: environment.LOKI_URL,
                        labels: {
                          app: "mcp-server",
                          environment: environment.NODE_ENV,
                        },
                        batching: true,
                        interval: 5,
                      },
                      level: "info",
                    },
                  ],
                }
              : undefined,
          },
        };
      },
    }),
    ThrottlerModule.forRootAsync({
      useFactory: () => {
        const environment = loadEnvironment();
        return [
          {
            ttl: environment.RATE_LIMIT_TTL_MS,
            limit: environment.RATE_LIMIT_MAX,
          },
        ];
      },
    }),
    AppHttpModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: GlobalIpRateLimitGuard },
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: RequestTimeoutInterceptor },
  ],
  exports: [AppHttpModule],
})
export class GatewayModule {}
