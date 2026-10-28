import { MetricsService } from "../src/observability/metrics/metrics.service";

describe("MetricsService", () => {
  it("registers default process metrics on init", () => {
    const service = new MetricsService();
    service.onModuleInit();
    expect(service.registry.getMetricsAsArray().length).toBeGreaterThan(0);
  });

  it("createCounter returns the same instance for a repeated name", () => {
    const service = new MetricsService();
    const first = service.createCounter({
      name: "test_counter_total",
      help: "x",
    });
    const second = service.createCounter({
      name: "test_counter_total",
      help: "x",
    });
    expect(second).toBe(first);
  });

  it("createHistogram returns the same instance for a repeated name", () => {
    const service = new MetricsService();
    const first = service.createHistogram({
      name: "test_hist_seconds",
      help: "x",
    });
    const second = service.createHistogram({
      name: "test_hist_seconds",
      help: "x",
    });
    expect(second).toBe(first);
  });

  it("createGauge returns the same instance for a repeated name", () => {
    const service = new MetricsService();
    const first = service.createGauge({ name: "test_gauge", help: "x" });
    const second = service.createGauge({ name: "test_gauge", help: "x" });
    expect(second).toBe(first);
  });
});
