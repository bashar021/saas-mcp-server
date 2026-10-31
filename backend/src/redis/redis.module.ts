import {
  Global,
  Logger,
  Module,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import Redis from "ioredis";
import { loadEnvironment } from "../config/environment";
import { REDIS_CLIENT, REDIS_QUEUE_CONNECTION } from "./redis.constants";
import { RedisService } from "./redis.service";
import { RedisHealthService } from "./redis.health";

class RedisLifecycle implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisLifecycle.name);
  constructor(
    private readonly client: Redis | null,
    private readonly queueConnection: Redis | null,
  ) {
    for (const [name, connection] of [
      ["client", client],
      ["queue", queueConnection],
    ] as const) {
      connection?.on("error", (error: Error) => {
        this.logger.warn(`Redis ${name} connection error: ${error.name}`);
      });
      connection?.on("reconnecting", (delay: number) => {
        this.logger.warn(`Redis ${name} reconnect scheduled in ${delay}ms`);
      });
      connection?.on("ready", () => {
        this.logger.log(`Redis ${name} connection ready`);
      });
    }
  }

  async onModuleInit(): Promise<void> {
    if (!this.client || !loadEnvironment().JOBS_ENABLED) return;
    await this.client.connect();
    await this.client.ping();
    this.logger.log("Redis queue connection ready");
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client && this.client.status !== "end") {
      await this.client.quit().catch(() => undefined);
    }
    if (this.queueConnection && this.queueConnection.status !== "end") {
      await this.queueConnection.quit().catch(() => undefined);
    }
  }
}

const environment = loadEnvironment();
const redisClient = environment.REDIS_URL
  ? new Redis(environment.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      connectTimeout: 5_000,
      // Keep recovering from a prolonged outage. Ending retries after ten
      // attempts left the process permanently disconnected when Redis came
      // back later; a capped interval bounds load while allowing recovery.
      retryStrategy: (attempt) => Math.min(Math.max(attempt, 1) * 250, 5_000),
    })
  : null;
const redisQueueConnection =
  redisClient?.duplicate({ maxRetriesPerRequest: null }) ?? null;

@Global()
@Module({
  providers: [
    { provide: REDIS_CLIENT, useValue: redisClient },
    { provide: REDIS_QUEUE_CONNECTION, useValue: redisQueueConnection },
    {
      provide: RedisLifecycle,
      useFactory: () => new RedisLifecycle(redisClient, redisQueueConnection),
    },
    RedisService,
    RedisHealthService,
  ],
  exports: [
    REDIS_CLIENT,
    REDIS_QUEUE_CONNECTION,
    RedisService,
    RedisHealthService,
  ],
})
export class RedisModule {}
