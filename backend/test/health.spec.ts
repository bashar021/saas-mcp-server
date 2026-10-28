import { ServiceUnavailableException } from "@nestjs/common";
import type { PrismaService } from "../src/database/prisma.service";
import { HealthController } from "../src/health/health.controller";

function createPrismaStub(overrides: {
  healthCheck?: () => Promise<{ ok: boolean; latencyMs: number }>;
}): PrismaService {
  return {
    healthCheck:
      overrides.healthCheck ??
      (() => Promise.resolve({ ok: true, latencyMs: 1 })),
    getConnectionPoolStats: () =>
      Promise.resolve({ active: 1, idle: 2, idleInTransaction: 0, total: 3 }),
    getReplicationLagSeconds: () => Promise.resolve(null),
  } as unknown as PrismaService;
}

describe("HealthController", () => {
  it("reports readiness only after the database query succeeds", async () => {
    const prisma = createPrismaStub({
      healthCheck: () => Promise.resolve({ ok: true, latencyMs: 5 }),
    });
    const controller = new HealthController(prisma);

    await expect(controller.ready()).resolves.toEqual({
      status: "ok",
      checks: {
        database: {
          status: "ok",
          latencyMs: 5,
          pool: { active: 1, idle: 2, idleInTransaction: 0, total: 3 },
          replicationLagSeconds: null,
        },
      },
    });
  });

  it("reports unavailable when the database query fails", async () => {
    const prisma = createPrismaStub({
      healthCheck: () => Promise.resolve({ ok: false, latencyMs: 5 }),
    });
    const controller = new HealthController(prisma);

    await expect(controller.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
