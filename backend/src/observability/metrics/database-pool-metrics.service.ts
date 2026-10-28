import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { Gauge } from "prom-client";
import { PrismaService } from "../../database/prisma.service";
import { MetricsService } from "./metrics.service";

const POLL_INTERVAL_MS = 10_000;

/**
 * observability-stack-plan.md section 25 (Infrastructure & Dependencies
 * dashboard) expects a PostgreSQL connection-pool panel. There is no
 * postgres_exporter in this deployment (database-operations-plan.md defers
 * it to this module; not yet built, since it would conflict with a parallel
 * monitoring stack per plan-execution-contract.md ownership rules) — this
 * polls the same pg_stat_activity-derived counts PrismaService already
 * exposes on /health/ready and republishes them as gauges, reusing existing
 * data rather than standing up a second collector.
 */
@Injectable()
export class DatabasePoolMetricsService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(DatabasePoolMetricsService.name);
  private readonly gauge: Gauge;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    metrics: MetricsService,
  ) {
    this.gauge = metrics.createGauge({
      name: "postgres_connection_pool",
      help: "PostgreSQL connections by state, from pg_stat_activity",
      labelNames: ["state"],
    });
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async poll(): Promise<void> {
    try {
      const stats = await this.prisma.getConnectionPoolStats();
      this.gauge.set({ state: "active" }, stats.active);
      this.gauge.set({ state: "idle" }, stats.idle);
      this.gauge.set({ state: "idle_in_transaction" }, stats.idleInTransaction);
      this.gauge.set({ state: "total" }, stats.total);
    } catch (error) {
      this.logger.warn(
        `Failed to poll connection pool stats: ${(error as Error).message}`,
      );
    }
  }
}
