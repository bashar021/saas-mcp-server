import { lastValueFrom, mergeMap, of } from "rxjs";
import {
  getTenantContext,
  type TenantContext,
} from "../src/database/tenant-context.store";
import { TenantContextInterceptor } from "../src/tenant/tenant-context.interceptor";
import { TenantContextService } from "../src/tenant/tenant-context.service";
import type { AuthenticatedUser } from "../src/auth/interfaces/authenticated-user.interface";

describe("TenantContextInterceptor", () => {
  const organizationId = "123e4567-e89b-12d3-a456-426614174000";
  const tenant: TenantContext = Object.freeze({
    organizationId,
    orgSlug: "tenant-a",
    orgPlan: "FREE",
    orgStatus: "ACTIVE",
    userId: "user-1",
    role: "MEMBER",
    resolvedVia: "jwt",
    resolvedAt: 1,
  });

  function createExecutionContext(user?: AuthenticatedUser) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          user,
          headers: { "x-organization-id": "forged-tenant" },
        }),
      }),
    } as never;
  }

  function createInterceptor() {
    const service = {
      resolvePrincipal: jest.fn().mockResolvedValue(tenant),
    } as unknown as TenantContextService;
    return { interceptor: new TenantContextInterceptor(service), service };
  }

  const principal: AuthenticatedUser = {
    organizationId,
    userId: "user-1",
    role: "MEMBER",
    sessionId: "session-1",
    email: "user@example.test",
  };

  it("propagates the hydrated context for the verified principal", async () => {
    const { interceptor, service } = createInterceptor();
    const result = await lastValueFrom(
      interceptor.intercept(createExecutionContext(principal), {
        handle: () => of(getTenantContext()),
      }),
    );

    expect(service.resolvePrincipal).toHaveBeenCalledWith(principal, "jwt");
    expect(result).toEqual(tenant);
    expect(getTenantContext()).toBeUndefined();
  });

  it("does not use an untrusted organization header to select a tenant", async () => {
    const { interceptor, service } = createInterceptor();
    await lastValueFrom(
      interceptor.intercept(createExecutionContext(principal), {
        handle: () => of(null),
      }),
    );
    expect(service.resolvePrincipal).toHaveBeenCalledWith(principal, "jwt");
  });

  it("uses the API-key resolution source for an authenticated API key", async () => {
    const { interceptor, service } = createInterceptor();
    const apiKeyPrincipal = { ...principal, sessionId: "api-key:key-id" };
    await lastValueFrom(
      interceptor.intercept(createExecutionContext(apiKeyPrincipal), {
        handle: () => of(null),
      }),
    );
    expect(service.resolvePrincipal).toHaveBeenCalledWith(
      apiKeyPrincipal,
      "api_key",
    );
  });

  it("sets explicit null context for public routes", async () => {
    const { interceptor, service } = createInterceptor();
    const result = await lastValueFrom(
      interceptor.intercept(createExecutionContext(), {
        handle: () => of(getTenantContext()),
      }),
    );

    expect(result).toBeNull();
    expect(service.resolvePrincipal).not.toHaveBeenCalled();
    expect(getTenantContext()).toBeUndefined();
  });

  it("keeps concurrent requests isolated while handlers yield", async () => {
    const tenantB: TenantContext = Object.freeze({
      ...tenant,
      organizationId: "223e4567-e89b-12d3-a456-426614174000",
      orgSlug: "tenant-b",
      userId: "user-2",
    });
    const service = {
      resolvePrincipal: jest.fn(async (user: AuthenticatedUser) =>
        user.userId === "user-1" ? tenant : tenantB,
      ),
    } as unknown as TenantContextService;
    const interceptor = new TenantContextInterceptor(service);

    const runRequest = async (user: AuthenticatedUser) =>
      lastValueFrom(
        interceptor.intercept(createExecutionContext(user), {
          handle: () =>
            of(undefined).pipe(
              // Let both request subscriptions overlap before reading ALS.
              mergeMap(async () => {
                await new Promise((resolve) => setTimeout(resolve, 5));
                return getTenantContext()?.organizationId;
              }),
            ),
        }),
      );

    await expect(
      Promise.all([
        runRequest(principal),
        runRequest({ ...principal, userId: "user-2" }),
      ]),
    ).resolves.toEqual([
      organizationId,
      "223e4567-e89b-12d3-a456-426614174000",
    ]);
    expect(getTenantContext()).toBeUndefined();
  });

  it("cleans up the context after a handler errors", async () => {
    const { interceptor } = createInterceptor();
    await expect(
      lastValueFrom(
        interceptor.intercept(createExecutionContext(principal), {
          handle: () => {
            throw new Error("handler failed");
          },
        }),
      ),
    ).rejects.toThrow("handler failed");
    expect(getTenantContext()).toBeUndefined();
  });
});
