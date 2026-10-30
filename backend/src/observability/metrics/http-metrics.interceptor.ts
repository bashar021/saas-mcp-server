import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { Observable } from "rxjs";
import { Counter, Histogram } from "prom-client";
import { MetricsService } from "./metrics.service";

const EXCLUDED_PATHS = new Set(["/health/live", "/health/ready", "/metrics"]);

/**
 * observability-stack-plan.md section 8 (http_requests_total /
 * http_request_duration_seconds — the API Gateway module's share of the
 * metrics catalog, which GW itself did not emit). Labels by route template
 * (Express's req.route.path, set once routing matches), never the raw URL,
 * to avoid unbounded cardinality from path parameters.
 */
@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
  private readonly requestsTotal: Counter;
  private readonly requestDuration: Histogram;

  constructor(private readonly metrics: MetricsService) {
    this.requestsTotal = metrics.createCounter({
      name: "http_requests_total",
      help: "Total HTTP requests",
      labelNames: ["method", "path", "status"],
    });
    this.requestDuration = metrics.createHistogram({
      name: "http_request_duration_seconds",
      help: "HTTP request duration in seconds",
      labelNames: ["method", "path", "status"],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    });
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    if (EXCLUDED_PATHS.has(request.path)) {
      return next.handle();
    }

    const response = context.switchToHttp().getResponse<Response>();
    const endTimer = this.requestDuration.startTimer();
    // The GlobalExceptionFilter sets the final status code AFTER this
    // interceptor's RxJS chain completes (it runs on the error path, outside
    // next.handle()), so a tap()/catchError() here would read the wrong
    // status for non-2xx responses. response.on("finish") fires once the
    // response is actually sent, after the filter (if any) has run, so the
    // status code is always correct regardless of success or error path.
    response.once("finish", () => {
      const labels = {
        method: request.method,
        path: this.routeLabel(request),
        status: String(response.statusCode),
      };
      this.requestsTotal.inc(labels);
      endTimer(labels);
    });

    return next.handle();
  }

  private routeLabel(request: Request): string {
    const routePath = (request.route as { path?: string } | undefined)?.path;
    // Never fall back to request.path: an unmatched route may contain
    // arbitrary user-controlled IDs, creating an unbounded number of label
    // values in Prometheus. A single stable bucket preserves visibility into
    // unmatched traffic without adding cardinality.
    return typeof routePath === "string" ? routePath : "__unmatched__";
  }
}
