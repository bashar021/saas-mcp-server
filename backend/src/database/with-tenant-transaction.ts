import { Prisma, PrismaClient } from "@prisma/client";
import { runWithTenant } from "./tenant-context.store";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The single sanctioned way to execute tenant-scoped queries once Row-Level
 * Security policies exist (multi-tenancy-infrastructure-gap-plan.md). Opens one
 * Prisma interactive transaction, sets the `app.tenant_id` GUC with
 * `set_config(..., true)` (transaction-local — compatible with PgBouncer
 * transaction-pool mode, see postgresql-17-standardization-plan.md section 10),
 * and runs every query for this unit of work through that same transaction
 * client, per the invariant in plan-execution-contract.md ("Transaction and
 * RLS invariant"):
 *
 *   "begin a Prisma interactive transaction, parameterize
 *    set_config('app.tenant_id', organizationId, true) on tx, execute every
 *    associated query through that same tx, then commit/rollback."
 *
 * No tenant-scoped table or RLS policy exists yet in this schema, so nothing
 * calls this helper today. It is unit-tested directly (see
 * with-tenant-transaction.spec.ts) against the `organizations` table to prove
 * the SET LOCAL mechanics are correct. The TENANT plan's request middleware
 * will call this per-request once AUTH supplies an authenticated principal.
 *
 * Deliberately NOT implemented as a Prisma Client Extension auto-wrapping
 * every query (the pattern sketched in database-operations-plan.md section 5):
 * that pattern cannot guarantee the wrapped query actually runs inside the
 * same transaction that issued SET LOCAL, which is exactly the invariant this
 * helper exists to guarantee. plan-execution-contract.md's callback-based
 * boundary supersedes that draft.
 */
export async function withTenantTransaction<T>(
  prisma: PrismaClient,
  tenantId: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (!UUID_PATTERN.test(tenantId)) {
    throw new Error(
      `withTenantTransaction: tenantId is not a UUID: ${tenantId}`,
    );
  }

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return runWithTenant(tenantId, () => work(tx));
  });
}
