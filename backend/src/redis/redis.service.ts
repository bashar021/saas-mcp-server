import {
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import type Redis from "ioredis";
import { REDIS_CLIENT } from "./redis.constants";
import { MetricsService } from "../observability/metrics/metrics.service";

const KEY_PREFIX = "mcp:v1:";
const REDIS_PING_TIMEOUT_MS = 1_000;

@Injectable()
export class RedisService {
  private readonly operationDuration;
  private readonly operationErrors;

  constructor(
    @Inject(REDIS_CLIENT) private readonly client: Redis | null,
    @Optional() metrics?: MetricsService,
  ) {
    this.operationDuration = metrics?.createHistogram({
      name: "mcp_redis_operation_duration_seconds",
      help: "Redis command duration by operation",
      labelNames: ["operation"],
    });
    this.operationErrors = metrics?.createCounter({
      name: "mcp_redis_operation_errors_total",
      help: "Redis command errors by operation",
      labelNames: ["operation"],
    });
  }

  get enabled(): boolean {
    return this.client !== null;
  }

  async ping(): Promise<boolean> {
    if (!this.client) return false;
    // ioredis queues commands while reconnecting when maxRetriesPerRequest is
    // disabled for BullMQ. Do not let readiness wait on that offline queue.
    if (this.client.status !== "ready" && this.client.status !== "wait") {
      return false;
    }
    let timeout: NodeJS.Timeout | undefined;
    try {
      const ping = this.measure("ping", () => this.client!.ping());
      const result = await Promise.race([
        ping,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("redis_ping_timeout")),
            REDIS_PING_TIMEOUT_MS,
          );
        }),
      ]);
      return result === "PONG";
    } catch {
      return false;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async getJson<T>(key: string): Promise<T | null> {
    const client = this.requireClient();
    const value = await this.measure("get", () => client.get(this.key(key)));
    if (value === null) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      await this.measure("del", () => client.del(this.key(key)));
      return null;
    }
  }

  async setJson(
    key: string,
    value: unknown,
    ttlSeconds: number,
  ): Promise<void> {
    if (
      !Number.isInteger(ttlSeconds) ||
      ttlSeconds < 1 ||
      ttlSeconds > 31_536_000
    ) {
      throw new RangeError("Redis TTL must be between 1 second and 1 year");
    }
    await this.measure("set", () =>
      this.requireClient().set(
        this.key(key),
        JSON.stringify(value),
        "EX",
        ttlSeconds,
      ),
    );
  }

  async delete(key: string): Promise<void> {
    await this.measure("del", () => this.requireClient().del(this.key(key)));
  }

  private key(key: string): string {
    if (!/^[a-zA-Z0-9:_-]{1,200}$/.test(key)) {
      throw new TypeError("Invalid Redis key");
    }
    return `${KEY_PREFIX}${key}`;
  }

  private requireClient(): Redis {
    if (!this.client) {
      throw new ServiceUnavailableException("Redis is not configured");
    }
    return this.client;
  }

  private async measure<T>(
    operation: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const end = this.operationDuration?.startTimer({ operation });
    try {
      return await work();
    } catch (error) {
      this.operationErrors?.labels(operation).inc();
      throw error;
    } finally {
      end?.();
    }
  }
}
