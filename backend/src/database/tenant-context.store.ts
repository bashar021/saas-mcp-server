import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Carries the active tenant id through an async call chain so code that
 * cannot take an explicit parameter (logging, metrics labels) can still read
 * "which tenant is this?" without threading it through every function.
 *
 * This store does NOT enforce tenant isolation by itself — see
 * `withTenantTransaction` in `with-tenant-transaction.ts` for the actual
 * Postgres RLS enforcement boundary. The multi-tenancy-infrastructure-gap-plan
 * owns the request-level middleware that will call `runWithTenant` for every
 * authenticated request once AUTH/TENANT land; nothing calls it yet.
 */
const tenantContextStorage = new AsyncLocalStorage<{ tenantId: string }>();

export function runWithTenant<T>(tenantId: string, fn: () => T): T {
  return tenantContextStorage.run({ tenantId }, fn);
}

export function getTenantContext(): { tenantId: string } | undefined {
  return tenantContextStorage.getStore();
}
