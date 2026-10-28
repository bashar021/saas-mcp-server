import {
  databaseMetricsRegistry,
  prismaQueryDurationSeconds,
  prismaQueryErrorsTotal,
} from "../src/database/extensions/metrics.extension";

describe("database metrics", () => {
  beforeEach(() => {
    databaseMetricsRegistry.resetMetrics();
  });

  it("records query duration observations against model and operation labels", async () => {
    const endTimer = prismaQueryDurationSeconds.startTimer({
      model: "User",
      operation: "findMany",
    });
    endTimer();

    const metric = await databaseMetricsRegistry
      .getSingleMetric("prisma_query_duration_seconds")!
      .get();
    expect(metric.values.some((v) => v.labels.model === "User")).toBe(true);
  });

  it("counts query errors against model, operation, and code labels", async () => {
    prismaQueryErrorsTotal.inc({
      model: "User",
      operation: "create",
      code: "P2002",
    });

    const metric = await databaseMetricsRegistry
      .getSingleMetric("prisma_query_errors_total")!
      .get();
    expect(
      metric.values.some((v) => v.labels.code === "P2002" && v.value === 1),
    ).toBe(true);
  });
});
