import { Prisma, PrismaClient } from "@prisma/client";
import { requireTenantContext } from "./tenant-context.store";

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
 * The tenant identity is read only from the verified AsyncLocalStorage context;
 * callers cannot pass an organization id supplied by a request. It is tested
 * directly (see with-tenant-transaction.spec.ts and its integration test) to
 * prove the SET LOCAL mechanics and transaction cleanup are correct. Tenant
 * data services must call this boundary and use only its transaction client.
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
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const { organizationId } = requireTenantContext();
  return withOrganizationTransaction(prisma, organizationId, work);
}

/**
 * Tenant boundary for deliberately public tenant bootstrap flows (for example,
 * SAML login selected by a public organization slug). Callers must first
 * resolve the id from the canonical Organization table; never pass a request
 * supplied organization id directly. Authenticated request handlers should use
 * withTenantTransaction instead.
 */
export async function withOrganizationTransaction<T>(
  prisma: PrismaClient,
  organizationId: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (!UUID_PATTERN.test(organizationId)) {
    throw new Error(`tenant transaction: organizationId is not a UUID`);
  }

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${organizationId}, true)`;
    return work(tx);
  });
}
