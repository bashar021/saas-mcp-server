import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "prom-client";

interface CounterConfig {
  name: string;
  help: string;
  labelNames?: string[];
}

interface HistogramConfig extends CounterConfig {
  buckets?: number[];
}

/**
 * observability-stack-plan.md section 7 (Metrics Registry): a single
 * registry shared by every module's metrics, with factory methods that
 * deduplicate by name so two modules can never crash the process by
 * registering the same metric twice (prom-client throws on a duplicate
 * registration otherwise).
 */
@Injectable()
export class MetricsService implements OnModuleInit {
  private readonly logger = new Logger(MetricsService.name);
  readonly registry = new Registry();

  onModuleInit(): void {
    collectDefaultMetrics({ register: this.registry, prefix: "mcp_" });
    this.logger.log(
      `Metrics registry initialized with ${this.registry.getMetricsAsArray().length} metrics.`,
    );
  }

  createCounter(config: CounterConfig): Counter {
    const existing = this.registry.getSingleMetric(config.name);
    if (existing) return existing as Counter;
    return new Counter({ ...config, registers: [this.registry] });
  }

  createHistogram(config: HistogramConfig): Histogram {
    const existing = this.registry.getSingleMetric(config.name);
    if (existing) return existing as Histogram;
    return new Histogram({ ...config, registers: [this.registry] });
  }

  createGauge(config: CounterConfig): Gauge {
    const existing = this.registry.getSingleMetric(config.name);
    if (existing) return existing as Gauge;
    return new Gauge({ ...config, registers: [this.registry] });
  }
}
