import type { PrismaClient } from "@prisma/client";
import { withTenantTransaction } from "../src/database/with-tenant-transaction";

describe("withTenantTransaction", () => {
  it("rejects a non-UUID tenantId before touching the database", async () => {
    const prisma = {
      $transaction: jest.fn(),
    } as unknown as PrismaClient;

    await expect(
      withTenantTransaction(prisma, "not-a-uuid", async () => "unreachable"),
    ).rejects.toThrow(/tenantId is not a UUID/);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("opens exactly one transaction and sets app.tenant_id before running the work", async () => {
    const executeRaw = jest.fn().mockResolvedValue(undefined);
    const work = jest.fn().mockResolvedValue("result");

    const prisma = {
      $transaction: jest.fn(
        async (callback: (tx: unknown) => Promise<unknown>) => {
          const tx = { $executeRaw: executeRaw };
          return callback(tx);
        },
      ),
    } as unknown as PrismaClient;

    const tenantId = "123e4567-e89b-12d3-a456-426614174000";
    const result = await withTenantTransaction(prisma, tenantId, work);

    expect(result).toBe("result");
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(work).toHaveBeenCalledTimes(1);
  });
});
