import { Global, Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { DatabaseModule } from "../database/database.module";
import { MetricsController } from "./metrics/metrics.controller";
import { DatabasePoolMetricsService } from "./metrics/database-pool-metrics.service";
import { HttpMetricsInterceptor } from "./metrics/http-metrics.interceptor";
import { MetricsScrapeGuard } from "./metrics/metrics-scrape.guard";
import { MetricsService } from "./metrics/metrics.service";

/**
 * observability-stack-plan.md section 27. @Global so MetricsService is
 * injectable anywhere (any future module creates its own metrics via its
 * factory methods) without every module importing this one explicitly.
 */
@Global()
@Module({
  imports: [DatabaseModule],
  controllers: [MetricsController],
  providers: [
    MetricsService,
    MetricsScrapeGuard,
    DatabasePoolMetricsService,
    { provide: APP_INTERCEPTOR, useClass: HttpMetricsInterceptor },
  ],
  exports: [MetricsService],
})
export class ObservabilityModule {}
