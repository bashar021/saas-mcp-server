import { PrismaClient } from "@prisma/client";
import { runSeed } from "../prisma/seed";

/**
 * database-operations-plan.md section 28: "SeedService: Idempotent: running
 * twice = same result." The prior DB task verified this manually; this is
 * the automated counterpart, run only against a live database via
 * `npm run test:integration` (see jest.integration.config.cjs).
 */
describe("seed idempotency (live database)", () => {
  const prisma = new PrismaClient();

  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { slug: "local-dev" } });
    await prisma.$disconnect();
  });

  it("creates the same rows whether run once or twice", async () => {
    await runSeed(prisma, "development");
    const [orgCountAfterFirst, userCountAfterFirst, membershipCountAfterFirst] =
      await Promise.all([
        prisma.organization.count({ where: { slug: "local-dev" } }),
        prisma.user.count({ where: { email: "dev@mcp.local" } }),
        prisma.membership.count({
          where: { organization: { slug: "local-dev" } },
        }),
      ]);

    await runSeed(prisma, "development");
    const [
      orgCountAfterSecond,
      userCountAfterSecond,
      membershipCountAfterSecond,
    ] = await Promise.all([
      prisma.organization.count({ where: { slug: "local-dev" } }),
      prisma.user.count({ where: { email: "dev@mcp.local" } }),
      prisma.membership.count({
        where: { organization: { slug: "local-dev" } },
      }),
    ]);

    expect(orgCountAfterFirst).toBe(1);
    expect(userCountAfterFirst).toBe(1);
    expect(membershipCountAfterFirst).toBe(1);
    expect(orgCountAfterSecond).toBe(orgCountAfterFirst);
    expect(userCountAfterSecond).toBe(userCountAfterFirst);
    expect(membershipCountAfterSecond).toBe(membershipCountAfterFirst);
  });
});
