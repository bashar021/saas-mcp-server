import {
  Controller,
  Get,
  Logger,
  Optional,
  ServiceUnavailableException,
  VERSION_NEUTRAL,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { Public } from "../auth/decorators/public.decorator";
import { PrismaService } from "../database/prisma.service";
import { RedisHealthService } from "../redis/redis.health";
import { loadEnvironment } from "../config/environment";

const LATENCY_WARNING_THRESHOLD_MS = 500;

interface ReadinessResponse {
  status: "ok";
  checks: {
    database: {
      status: "ok";
      latencyMs: number;
      pool: {
        active: number;
        idle: number;
        idleInTransaction: number;
        total: number;
      };
      replicationLagSeconds: number | null;
    };
    redis?: { status: "ok" | "unavailable" };
  };
}

@Controller({ path: "health", version: VERSION_NEUTRAL })
@ApiTags("health")
@SkipThrottle()
@Public()
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redis?: RedisHealthService,
  ) {}

  @Get("live")
  live(): { status: "ok" } {
    return { status: "ok" };
  }

  // DB plan section 19 (Health Checks Beyond PING): basic connectivity plus
  // latency and connection-pool utilization, not just a bare SELECT 1.
  @Get("ready")
  async ready(): Promise<ReadinessResponse> {
    const { ok, latencyMs } = await this.prisma.healthCheck();
    if (!ok) {
      throw new ServiceUnavailableException({
        status: "not_ready",
        checks: { database: "unavailable" },
      });
    }
    if (latencyMs > LATENCY_WARNING_THRESHOLD_MS) {
      this.logger.warn(`Database latency high: ${latencyMs}ms`);
    }

    const pool = await this.prisma.getConnectionPoolStats();
    const replicationLagSeconds = await this.prisma.getReplicationLagSeconds();
    const redis = this.redis ? await this.redis.readiness() : undefined;
    if (loadEnvironment().JOBS_ENABLED && redis?.status !== "ok") {
      throw new ServiceUnavailableException({
        status: "not_ready",
        checks: { database: "ok", redis: "unavailable" },
      });
    }
    const checks: ReadinessResponse["checks"] = {
      database: { status: "ok", latencyMs, pool, replicationLagSeconds },
      ...(redis?.configured
        ? {
            redis: {
              status: redis.status === "ok" ? "ok" : "unavailable",
            },
          }
        : {}),
    };
    return {
      status: "ok",
      checks,
    };
  }
}
