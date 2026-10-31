import { AuditService } from "../src/audit/audit.service";
import { runWithTenant } from "../src/database/tenant-context.store";

describe("AuditService", () => {
  it("writes tenant-attributed records and keeps only approved metadata", async () => {
    const create = jest.fn().mockResolvedValue({ id: "event-id" });
    const tx = {
      $executeRaw: jest.fn(),
      auditEvent: { create },
    };
    const prisma = {
      $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    };
    const service = new AuditService(prisma as never);

    await runWithTenant(
      {
        organizationId: "11111111-1111-4111-8111-111111111111",
        orgSlug: "acme",
        orgPlan: "FREE",
        orgStatus: "ACTIVE",
        userId: "22222222-2222-4222-8222-222222222222",
        role: "OWNER",
        resolvedVia: "jwt",
        resolvedAt: Date.now(),
      },
      () =>
        service.record({
          actorId: "22222222-2222-4222-8222-222222222222",
          actorType: "user",
          eventType: "tool.publish",
          category: "TOOL",
          metadata: {
            method: "POST",
            version: "v2",
            token: "must-not-be-written",
            payload: { secret: "must-not-be-written" },
            email: "must-not-be-written@example.invalid",
          },
        }),
    );

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: "11111111-1111-4111-8111-111111111111",
        eventType: "tool.publish",
        metadata: { method: "POST", version: "v2" },
      }),
    });
  });
});
