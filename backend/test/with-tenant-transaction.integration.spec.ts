import { PrismaClient } from "@prisma/client";
import { runWithTenant } from "../src/database/tenant-context.store";
import { withTenantTransaction } from "../src/database/with-tenant-transaction";

/**
 * postgresql-17-standardization-plan.md section 28: "A SET LOCAL test
 * confirms that the tenant parameter resets after COMMIT/ROLLBACK and that
 * PgBouncer-pooled sessions see no leaked session state (owned by DB)." This
 * is the live-database counterpart to the mocked unit test in
 * with-tenant-transaction.spec.ts — same helper, a real PostgreSQL 17
 * connection instead of a mock, proving set_config(..., true) is genuinely
 * transaction-local and not visible to a later query on the same connection.
 */
describe("withTenantTransaction SET LOCAL reset (live database)", () => {
  const prisma = new PrismaClient();
  let organizationId: string;

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: {
        name: "Integration Test Org",
        slug: `integration-test-${Date.now()}`,
      },
    });
    organizationId = organization.id;
  });

  afterAll(async () => {
    await prisma.organization.delete({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  it("sets app.tenant_id inside the transaction and clears it after commit", async () => {
    const inside = await runWithTenant(
      {
        organizationId,
        orgSlug: "integration-test",
        orgPlan: "FREE",
        orgStatus: "ACTIVE",
        userId: "integration",
        role: "MEMBER",
        resolvedVia: "jwt",
        resolvedAt: Date.now(),
      },
      () =>
        withTenantTransaction(
          prisma,
          async (tx) =>
            tx.$queryRaw<
              { tid: string | null }[]
            >`SELECT current_setting('app.tenant_id', true) as tid`,
        ),
    );
    expect(inside[0].tid).toBe(organizationId);

    const after = await prisma.$queryRaw<
      { tid: string | null }[]
    >`SELECT current_setting('app.tenant_id', true) as tid`;
    expect(after[0].tid === "" || after[0].tid === null).toBe(true);
  });

  it("clears app.tenant_id after a rolled-back transaction too", async () => {
    await expect(
      runWithTenant(
        {
          organizationId,
          orgSlug: "integration-test",
          orgPlan: "FREE",
          orgStatus: "ACTIVE",
          userId: "integration",
          role: "MEMBER",
          resolvedVia: "jwt",
          resolvedAt: Date.now(),
        },
        () =>
          withTenantTransaction(prisma, async (tx) => {
            await tx.$queryRaw`SELECT 1`;
            throw new Error("force rollback");
          }),
      ),
    ).rejects.toThrow("force rollback");

    const after = await prisma.$queryRaw<
      { tid: string | null }[]
    >`SELECT current_setting('app.tenant_id', true) as tid`;
    expect(after[0].tid === "" || after[0].tid === null).toBe(true);
  });
});
