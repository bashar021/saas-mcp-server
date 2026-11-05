import { AsyncLocalStorage } from "node:async_hooks";
import type {
  MembershipRole,
  OrganizationStatus,
} from "@prisma/client";

export type TenantResolutionSource = "jwt" | "api_key" | "job";

export interface TenantContext {
  organizationId: string;
  orgSlug: string;
  orgStatus: OrganizationStatus;
  userId: string;
  role: MembershipRole | "SYSTEM";
  permissions?: string[];
  resolvedVia: TenantResolutionSource;
  resolvedAt: number;
  correlationId?: string;
}

/** Undefined means no context was installed; null is an explicit public scope. */
const tenantContextStorage = new AsyncLocalStorage<TenantContext | null>();

export class TenantContextError extends Error {
  constructor(message = "Tenant context is required for this operation.") {
    super(message);
    this.name = "TenantContextError";
  }
}

export function runWithTenant<T>(
  context: TenantContext | null,
  fn: () => T,
): T {
  return tenantContextStorage.run(context, fn);
}

export function getTenantContext(): TenantContext | null | undefined {
  return tenantContextStorage.getStore();
}

export function requireTenantContext(): TenantContext {
  const context = getTenantContext();
  if (!context) {
    throw new TenantContextError();
  }
  return context;
}
