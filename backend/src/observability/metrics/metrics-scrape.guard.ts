import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request } from "express";
import { loadEnvironment } from "../../config/environment";

const BEARER_PREFIX = "Bearer ";

/**
 * observability-stack-plan.md section 5 (Metrics Endpoint) acceptance gate:
 * "Configured Prometheus scrape returns metrics with an explicitly
 * authorized scrape identity ... no public bypass is introduced." Prometheus
 * natively supports a bearer_token scrape config, so this guard checks for
 * that standard mechanism rather than a bespoke header.
 */
@Injectable()
export class MetricsScrapeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const header = request.header("authorization") ?? "";
    const token = header.startsWith(BEARER_PREFIX)
      ? header.slice(BEARER_PREFIX.length)
      : undefined;
    const expected = loadEnvironment().METRICS_SCRAPE_TOKEN;

    if (!token || token !== expected) {
      throw new UnauthorizedException(
        "Metrics scrape token is missing or invalid",
      );
    }
    return true;
  }
}
