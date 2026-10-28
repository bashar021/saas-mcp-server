import {
  Controller,
  Get,
  Header,
  UseGuards,
  VERSION_NEUTRAL,
} from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { Registry } from "prom-client";
import { Public } from "../../auth/decorators/public.decorator";
import { databaseMetricsRegistry } from "../../database/extensions/metrics.extension";
import { MetricsScrapeGuard } from "./metrics-scrape.guard";
import { MetricsService } from "./metrics.service";

/**
 * observability-stack-plan.md section 5. This module does not own any
 * business metrics itself (section 8: "This module adds no new business
 * metrics") — it merges this process's own registry (default Node metrics,
 * HTTP metrics) with the registries other modules already created (today:
 * database-operations-plan.md's Prisma query-duration/error registry) at
 * scrape time, so every module's metrics are exposed from one endpoint
 * without this controller needing to know about them individually.
 */
@ApiExcludeController()
@Controller({ path: "metrics", version: VERSION_NEUTRAL })
@UseGuards(MetricsScrapeGuard)
@SkipThrottle()
@Public()
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get()
  @Header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
  async getMetrics(): Promise<string> {
    const merged = Registry.merge([
      this.metrics.registry,
      databaseMetricsRegistry,
    ]);
    return merged.metrics();
  }
}
