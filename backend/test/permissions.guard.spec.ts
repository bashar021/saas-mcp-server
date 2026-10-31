import { ForbiddenException } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import { PermissionsGuard } from "../src/rbac/permissions.guard";
import type { Permission } from "../src/rbac/permissions";

function executionContext(user?: Record<string, unknown>) {
  return {
    getHandler: () => "handler",
    getClass: () => "controller",
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as never;
}

describe("PermissionsGuard", () => {
  it("denies a viewer a management permission", async () => {
    const reflector = {
      getAllAndOverride: () => ["tool:publish"] as Permission[],
    } as unknown as Reflector;
    const audit = { recordForOrganization: jest.fn().mockResolvedValue({}) };
    const guard = new PermissionsGuard(reflector, audit as never);
    await expect(
      guard.canActivate(executionContext({
          userId: "user",
          organizationId: "org",
          role: "VIEWER",
          sessionId: "session",
          email: "viewer@example.invalid",
        })),
    ).rejects.toThrow(ForbiddenException);
  });

  it("requires an API key's explicit scope in addition to the owner's role", async () => {
    const reflector = {
      getAllAndOverride: () => ["tool:publish"] as Permission[],
    } as unknown as Reflector;
    const audit = { recordForOrganization: jest.fn().mockResolvedValue({}) };
    const guard = new PermissionsGuard(reflector, audit as never);
    const principal = {
      userId: "user",
      organizationId: "org",
      role: "ADMIN",
      sessionId: "api-key:key-id",
      email: "admin@example.invalid",
    };
    await expect(guard.canActivate(executionContext(principal))).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      guard.canActivate(
        executionContext({ ...principal, permissions: ["tool:publish"] }),
      ),
    ).resolves.toBe(true);
  });

  it("allows routes without permission metadata", async () => {
    const reflector = {
      getAllAndOverride: () => undefined,
    } as unknown as Reflector;
    expect(
      new PermissionsGuard(reflector, undefined).canActivate(executionContext()),
    ).resolves.toBe(true);
  });
});
