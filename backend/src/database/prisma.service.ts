import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { Prisma, PrismaClient } from "@prisma/client";

// DB plan section 13 (Query Optimization Infrastructure): >100ms is logged as
// a warning so slow queries surface during development before they reach
// production. Does not kill the query — statement_timeout tuning (DB plan
// section 9) is deferred until a multi-tenant/multi-plan-tier workload exists.
const SLOW_QUERY_THRESHOLD_MS = 100;

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({
      log: [
        { emit: "event", level: "query" },
        { emit: "event", level: "error" },
        { emit: "event", level: "warn" },
      ],
    });

    this.$on("query" as never, (event: Prisma.QueryEvent) => {
      if (event.duration > SLOW_QUERY_THRESHOLD_MS) {
        this.logger.warn(
          `Slow query (${event.duration}ms): ${event.query.slice(0, 500)}`,
        );
      }
    });

    this.$on("error" as never, (event: Prisma.LogEvent) => {
      this.logger.error(`Prisma error: ${event.message}`);
    });

    this.$on("warn" as never, (event: Prisma.LogEvent) => {
      this.logger.warn(`Prisma warning: ${event.message}`);
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log("Database connection established.");
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log("Database connection closed.");
  }

  /** DB plan section 19 (Health Checks Beyond PING): basic connectivity + latency. */
  async healthCheck(): Promise<{ ok: boolean; latencyMs: number }> {
    const start = Date.now();
    try {
      await this.$queryRaw`SELECT 1`;
      return { ok: true, latencyMs: Date.now() - start };
    } catch {
      return { ok: false, latencyMs: Date.now() - start };
    }
  }

  /** DB plan section 19: connection pool utilization, surfaced on the readiness probe. */
  async getConnectionPoolStats(): Promise<{
    active: number;
    idle: number;
    idleInTransaction: number;
    total: number;
  }> {
    try {
      const rows = await this.$queryRaw<
        Array<{
          active: bigint;
          idle: bigint;
          idle_in_transaction: bigint;
          total: bigint;
        }>
      >`
        SELECT
          count(*) FILTER (WHERE state = 'active') AS active,
          count(*) FILTER (WHERE state = 'idle') AS idle,
          count(*) FILTER (WHERE state = 'idle in transaction') AS idle_in_transaction,
          count(*) AS total
        FROM pg_stat_activity
        WHERE datname = current_database() AND pid != pg_backend_pid()
      `;
      const row = rows[0];
      return {
        active: Number(row?.active ?? 0),
        idle: Number(row?.idle ?? 0),
        idleInTransaction: Number(row?.idle_in_transaction ?? 0),
        total: Number(row?.total ?? 0),
      };
    } catch {
      return { active: 0, idle: 0, idleInTransaction: 0, total: 0 };
    }
  }

  /**
   * DB plan section 28: DatabaseHealthIndicator must report replication lag,
   * or null when the instance is a standalone primary. No replica is
   * provisioned in this deployment (ReadReplicaPrismaService is a routing
   * stub — see read-replica-prisma.service.ts), so pg_stat_replication always
   * returns zero rows here; null is the correct, expected result, not a gap.
   */
  async getReplicationLagSeconds(): Promise<number | null> {
    try {
      const rows = await this.$queryRaw<Array<{ lag_seconds: number | null }>>`
        SELECT EXTRACT(EPOCH FROM replay_lag)::float8 AS lag_seconds
        FROM pg_stat_replication
        ORDER BY replay_lag DESC NULLS LAST
        LIMIT 1
      `;
      return rows[0]?.lag_seconds ?? null;
    } catch {
      return null;
    }
  }
}
