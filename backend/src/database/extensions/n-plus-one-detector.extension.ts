import { Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";

/**
 * DB plan section 14 (N+1 Detection & Prevention). Development-only signal:
 * if the same model+operation runs 5+ times within a 100ms window, something
 * is likely looping and querying per-item instead of batching with
 * `include`/`findMany({ where: { id: { in: [...] } } })`. This is a heuristic,
 * not a correctness guarantee — it never runs in production (zero overhead
 * there) and it never blocks a query, only logs a warning.
 */
const WINDOW_MS = 100;
const THRESHOLD = 5;

/** Pure, DB-free counting logic — extracted so it can be unit tested without
 * constructing a Prisma extension or client. */
export class NPlusOneTracker {
  private readonly log = new Map<string, { count: number; firstAt: number }>();

  constructor(
    private readonly windowMs = WINDOW_MS,
    private readonly threshold = THRESHOLD,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns true the moment `key` first crosses the threshold within the window. */
  recordCall(key: string): boolean {
    const now = this.now();
    const existing = this.log.get(key);

    if (existing && now - existing.firstAt < this.windowMs) {
      existing.count += 1;
      return existing.count === this.threshold;
    }

    this.log.set(key, { count: 1, firstAt: now });
    return false;
  }
}

export function createNPlusOneDetectorExtension(isProduction: boolean) {
  const logger = new Logger("N+1Detector");
  const tracker = new NPlusOneTracker();

  return Prisma.defineExtension((client) =>
    client.$extends({
      name: "n-plus-one-detector",
      query: {
        $allOperations({ model, operation, args, query }) {
          if (isProduction) {
            return query(args);
          }

          const key = `${model ?? "raw"}:${operation}`;
          if (tracker.recordCall(key)) {
            logger.warn(
              `Possible N+1: ${key} called ${THRESHOLD} times within ${WINDOW_MS}ms. Use include/select to batch.`,
            );
          }

          return query(args);
        },
      },
    }),
  );
}
