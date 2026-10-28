import { Prisma } from "@prisma/client";
import { Counter, Histogram, Registry } from "prom-client";

/**
 * DB plan section 5/13/20 (Prisma Client Extensions — Metrics; Query
 * Optimization Infrastructure). Times every Prisma operation and records it
 * against a dedicated registry so OBS (not yet built) can scrape it once the
 * observability-stack-plan.md module exists; this extension only produces the
 * metrics, it does not expose a `/metrics` route itself.
 */
export const databaseMetricsRegistry = new Registry();

export const prismaQueryDurationSeconds = new Histogram({
  name: "prisma_query_duration_seconds",
  help: "Prisma query duration in seconds",
  labelNames: ["model", "operation"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [databaseMetricsRegistry],
});

export const prismaQueryErrorsTotal = new Counter({
  name: "prisma_query_errors_total",
  help: "Prisma query errors by model, operation, and error code",
  labelNames: ["model", "operation", "code"],
  registers: [databaseMetricsRegistry],
});

function errorCode(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code;
  }
  return "unknown";
}

export const metricsExtension = Prisma.defineExtension((client) =>
  client.$extends({
    name: "query-metrics",
    query: {
      $allOperations({ model, operation, args, query }) {
        const modelLabel = model ?? "raw";
        const endTimer = prismaQueryDurationSeconds.startTimer({
          model: modelLabel,
          operation,
        });
        return query(args).then(
          (result) => {
            endTimer();
            return result;
          },
          (error: unknown) => {
            endTimer();
            prismaQueryErrorsTotal.inc({
              model: modelLabel,
              operation,
              code: errorCode(error),
            });
            throw error;
          },
        );
      },
    },
  }),
);
