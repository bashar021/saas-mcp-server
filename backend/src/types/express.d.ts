import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import type { TenantContext } from "../database/tenant-context.store";

declare global {
  namespace Express {
    interface Request {
      id: string;
      // AUTH plan section 15: attached by AuthGuard after JWT/API-key
      // verification. Absent on @Public() routes and before the guard runs.
      user?: AuthenticatedUser;
      // Set by TenantContextInterceptor only after AuthGuard verifies identity.
      tenantContext?: TenantContext | null;
    }
  }
}

export {};
