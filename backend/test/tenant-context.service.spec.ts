import type { PrismaService } from "../src/database/prisma.service";
import { getTenantContext } from "../src/database/tenant-context.store";
import { TenantContextService } from "../src/tenant/tenant-context.service";

describe("TenantContextService", () => {
  const organizationId = "123e4567-e89b-12d3-a456-426614174000";
  const organization = {
    id: organizationId,
    slug: "tenant-a",
    plan: "FREE" as const,
    status: "ACTIVE" as const,
  };

  it("hydrates context from the database for a verified principal", async () => {
    const prisma = {
      organization: { findUnique: jest.fn().mockResolvedValue(organization) },
    } as unknown as PrismaService;
    const service = new TenantContextService(prisma);
    const context = await service.resolvePrincipal(
      {
        organizationId,
        userId: "user-1",
        role: "MEMBER",
        sessionId: "session-1",
        email: "user@example.test",
      },
      "jwt",
    );

    expect(context).toMatchObject({
      organizationId,
      orgSlug: "tenant-a",
      orgPlan: "FREE",
      orgStatus: "ACTIVE",
      userId: "user-1",
      resolvedVia: "jwt",
    });
    expect(Object.isFrozen(context)).toBe(true);
  });

  it.each([
    ["missing", null],
    ["inactive", { ...organization, status: "SUSPENDED" }],
  ])(
    "fails closed when the authenticated principal's organization is %s",
    async (_state, record) => {
      const prisma = {
        organization: { findUnique: jest.fn().mockResolvedValue(record) },
      } as unknown as PrismaService;
      const service = new TenantContextService(prisma);

      await expect(
        service.resolvePrincipal(
          {
            organizationId,
            userId: "user-1",
            role: "MEMBER",
            sessionId: "session-1",
            email: "user@example.test",
          },
          "jwt",
        ),
      ).rejects.toThrow("Organization is not active");
    },
  );

  it("rejects malformed principal organization IDs before querying", async () => {
    const findUnique = jest.fn();
    const prisma = {
      organization: { findUnique },
    } as unknown as PrismaService;
    const service = new TenantContextService(prisma);

    await expect(
      service.resolvePrincipal(
        {
          organizationId: "not-a-uuid",
          userId: "user-1",
          role: "MEMBER",
          sessionId: "session-1",
          email: "user@example.test",
        },
        "jwt",
      ),
    ).rejects.toThrow("Organization is not active");
    expect(findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", null],
    ["suspended", { ...organization, status: "SUSPENDED" }],
  ])("rejects a %s organization in job context", async (_state, record) => {
    const prisma = {
      organization: { findUnique: jest.fn().mockResolvedValue(record) },
    } as unknown as PrismaService;
    const service = new TenantContextService(prisma);

    await expect(
      service.runForOrganization(organizationId, async () => "must not run"),
    ).rejects.toThrow("Organization is not active");
  });

  it("runs trusted background work with an explicit job context", async () => {
    const prisma = {
      organization: { findUnique: jest.fn().mockResolvedValue(organization) },
    } as unknown as PrismaService;
    const service = new TenantContextService(prisma);

    const result = await service.runForOrganization(
      organizationId,
      async (context) => ({
        source: context.resolvedVia,
        active: getTenantContext()?.organizationId,
      }),
    );

    expect(result).toEqual({ source: "job", active: organizationId });
    expect(getTenantContext()).toBeUndefined();
  });
});
