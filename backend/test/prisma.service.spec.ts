import { Logger } from "@nestjs/common";
import { PrismaService } from "../src/database/prisma.service";

// Constructing PrismaService never connects (Prisma connects lazily on the
// first query), so these tests never touch a real database — $queryRaw is
// stubbed directly on the instance for both the success and failure paths.
describe("PrismaService", () => {
  let prisma: PrismaService;

  beforeEach(() => {
    prisma = new PrismaService();
  });

  // DB plan section 13 (Query Optimization Infrastructure, Layer 2): the
  // constructor wires a `query` event listener directly (see
  // prisma.service.ts); these tests invoke that listener the same way Prisma
  // would, without opening a real connection.
  describe("slow query logging", () => {
    function getQueryListener(): (event: {
      query: string;
      params: string;
      duration: number;
    }) => void {
      const onSpy = jest.spyOn(
        PrismaService.prototype as unknown as {
          $on: (event: string, cb: (e: never) => void) => void;
        },
        "$on",
      );
      const instance = new PrismaService();
      const call = onSpy.mock.calls.find(([event]) => event === "query");
      onSpy.mockRestore();
      if (!call) {
        throw new Error("PrismaService did not register a 'query' listener");
      }
      void instance;
      return call[1] as (event: {
        query: string;
        params: string;
        duration: number;
      }) => void;
    }

    it("logs a warning when a query exceeds 100ms", () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => undefined);
      const listener = getQueryListener();

      listener({
        query: "SELECT * FROM users WHERE id = $1",
        params: '["secret-value"]',
        duration: 150,
      });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const [message] = warnSpy.mock.calls[0] as [string];
      expect(message).toContain("150ms");
      expect(message).toContain("SELECT * FROM users WHERE id = $1");
      warnSpy.mockRestore();
    });

    it("does not log when a query is under the 100ms threshold", () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => undefined);
      const listener = getQueryListener();

      listener({
        query: "SELECT 1",
        params: "[]",
        duration: 42,
      });

      expect(warnSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it("never logs the params field or raw bound values", () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => undefined);
      const listener = getQueryListener();

      listener({
        query: "SELECT * FROM users WHERE password_hash = $1",
        params: '["super-secret-hash-value"]',
        duration: 200,
      });

      const [message] = warnSpy.mock.calls[0] as [string];
      expect(message).not.toContain("super-secret-hash-value");
      expect(message).not.toContain("params");
      warnSpy.mockRestore();
    });
  });

  describe("getReplicationLagSeconds", () => {
    it("returns null when there are no replication partners (standalone primary)", async () => {
      jest.spyOn(prisma, "$queryRaw").mockResolvedValue([]);

      await expect(prisma.getReplicationLagSeconds()).resolves.toBeNull();
    });

    it("returns the parsed lag in seconds when a replica is attached", async () => {
      jest.spyOn(prisma, "$queryRaw").mockResolvedValue([{ lag_seconds: 1.5 }]);

      await expect(prisma.getReplicationLagSeconds()).resolves.toBe(1.5);
    });

    it("returns null when the query fails", async () => {
      jest.spyOn(prisma, "$queryRaw").mockRejectedValue(new Error("offline"));

      await expect(prisma.getReplicationLagSeconds()).resolves.toBeNull();
    });
  });

  describe("healthCheck", () => {
    it("reports ok with latency when the query succeeds", async () => {
      jest.spyOn(prisma, "$queryRaw").mockResolvedValue([{ "?column?": 1 }]);

      const result = await prisma.healthCheck();

      expect(result.ok).toBe(true);
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    });

    it("reports not-ok when the query fails", async () => {
      jest.spyOn(prisma, "$queryRaw").mockRejectedValue(new Error("offline"));

      const result = await prisma.healthCheck();

      expect(result.ok).toBe(false);
    });
  });

  describe("getConnectionPoolStats", () => {
    it("returns parsed counts from pg_stat_activity", async () => {
      jest
        .spyOn(prisma, "$queryRaw")
        .mockResolvedValue([
          { active: 2n, idle: 3n, idle_in_transaction: 1n, total: 6n },
        ]);

      const stats = await prisma.getConnectionPoolStats();

      expect(stats).toEqual({
        active: 2,
        idle: 3,
        idleInTransaction: 1,
        total: 6,
      });
    });

    it("returns zeroed stats when the query fails", async () => {
      jest.spyOn(prisma, "$queryRaw").mockRejectedValue(new Error("offline"));

      const stats = await prisma.getConnectionPoolStats();

      expect(stats).toEqual({
        active: 0,
        idle: 0,
        idleInTransaction: 0,
        total: 0,
      });
    });
  });
});
