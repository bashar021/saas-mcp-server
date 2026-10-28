import type { PrismaClient } from "@prisma/client";
import {
  getTenantContext,
  runWithTenant,
} from "../src/database/tenant-context.store";
import { withTenantTransaction } from "../src/database/with-tenant-transaction";

describe("withTenantTransaction", () => {
  const tenantId = "123e4567-e89b-12d3-a456-426614174000";
  const context = (organizationId: string) => ({
    organizationId,
    orgSlug: "test-org",
    orgPlan: "FREE" as const,
    orgStatus: "ACTIVE" as const,
    userId: "test-user",
    role: "MEMBER" as const,
    resolvedVia: "jwt" as const,
    resolvedAt: Date.now(),
  });

  it("fails closed when no verified tenant context exists", async () => {
    const prisma = {
      $transaction: jest.fn(),
    } as unknown as PrismaClient;

    await expect(
      withTenantTransaction(prisma, async () => "unreachable"),
    ).rejects.toThrow(/Tenant context is required/);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects an invalid tenant id before touching the database", async () => {
    const prisma = {
      $transaction: jest.fn(),
    } as unknown as PrismaClient;

    await expect(
      runWithTenant(context("not-a-uuid"), () =>
        withTenantTransaction(prisma, async () => "unreachable"),
      ),
    ).rejects.toThrow(/organizationId is not a UUID/);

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

    const result = await runWithTenant(context(tenantId), () =>
      withTenantTransaction(prisma, work),
    );

    expect(result).toBe("result");
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("isolates concurrent tenant contexts", async () => {
    const readTenantAfterYield = async (tenantId: string): Promise<string> =>
      runWithTenant(context(tenantId), async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return getTenantContext()?.organizationId ?? "missing";
      });

    await expect(
      Promise.all([
        readTenantAfterYield("123e4567-e89b-12d3-a456-426614174000"),
        readTenantAfterYield("223e4567-e89b-12d3-a456-426614174000"),
      ]),
    ).resolves.toEqual([
      "123e4567-e89b-12d3-a456-426614174000",
      "223e4567-e89b-12d3-a456-426614174000",
    ]);
  });
});
