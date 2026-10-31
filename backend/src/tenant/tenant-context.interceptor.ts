import {
  Injectable,
  NestInterceptor,
  type CallHandler,
  type ExecutionContext,
} from "@nestjs/common";
import { from, mergeMap, Observable } from "rxjs";
import type { Request } from "express";
import { runWithTenant } from "../database/tenant-context.store";
import { isApiKeySessionId } from "../auth/api-key/api-key.service";
import { TenantContextService } from "./tenant-context.service";

/**
 * Runs authenticated HTTP handlers inside the tenant context established by
 * AuthGuard. Nest guards execute before interceptors, so this is intentionally
 * an interceptor (not middleware): request headers and DTO fields are never
 * treated as tenant identity.
 */
@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  constructor(private readonly tenantContext: TenantContextService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    const principal = request.user;

    const runHandler = (tenant: Parameters<typeof runWithTenant>[0]) =>
      new Observable((subscriber) => {
        request.tenantContext = tenant;
        return runWithTenant(tenant, () => next.handle().subscribe(subscriber));
      });

    // Public routes have an explicit null context, distinct from missing ALS.
    if (!principal) return runHandler(null);

    const source = isApiKeySessionId(principal.sessionId) ? "api_key" : "jwt";
    return from(this.tenantContext.resolvePrincipal(principal, source)).pipe(
      mergeMap((tenant) =>
        runHandler({
          ...tenant,
          ...(typeof request.id === "string" ? { correlationId: request.id } : {}),
          ...(principal.permissions ? { permissions: principal.permissions } : {}),
        }),
      ),
    );
  }
}
