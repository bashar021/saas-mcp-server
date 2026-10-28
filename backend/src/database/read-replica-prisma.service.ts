import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { Environment, loadEnvironment } from "../config/environment";

/**
 * Pure decision logic, extracted so it is unit-testable without constructing
 * the NestJS-managed service (a constructor parameter with a default value
 * reads as an injectable dependency to Nest's DI reflection and breaks
 * resolution — see the regression this replaced).
 */
export function resolveReplicaDatasource(environment: Environment): {
  url: string;
  usingReplica: boolean;
} {
  const replicaUrl = environment.DATABASE_REPLICA_URL;
  return {
    url: replicaUrl ?? environment.DATABASE_URL,
    usingReplica: Boolean(replicaUrl),
  };
}

/**
 * DB plan section 8 (Read Replica Routing). Routes read-heavy, replication-lag
 * -tolerant queries (analytics, exports, admin search) away from the primary.
 * There is no replica in this single-instance deployment, so when
 * DATABASE_REPLICA_URL is unset this connects to the same primary as
 * PrismaService — callers can adopt the ReadReplicaPrismaService/PrismaService
 * split now, and it becomes a real routing decision later purely by setting
 * the env var, with no call-site changes.
 */
@Injectable()
export class ReadReplicaPrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ReadReplicaPrismaService.name);

  constructor() {
    const { url, usingReplica } = resolveReplicaDatasource(loadEnvironment());
    super({ datasources: { db: { url } } });

    if (!usingReplica) {
      this.logger.warn(
        "DATABASE_REPLICA_URL is not set — ReadReplicaPrismaService is using the primary connection.",
      );
    }
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
