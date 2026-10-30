import { PrismaClient } from "@prisma/client";
import { softDeleteExtension } from "../src/database/extensions/soft-delete.extension";

/**
 * database-operations-plan.md sections 12 and 28: exercise soft-delete
 * rewriting and read filtering against the real PostgreSQL schema/client.
 * This spec runs only through `npm run test:integration`.
 */
describe("soft-delete Prisma extension (live database)", () => {
  const basePrisma = new PrismaClient();
  const prisma = basePrisma.$extends(softDeleteExtension);
  const email = `soft-delete-${Date.now()}@integration.test`;
  let userId: string;

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        email,
        normalizedEmail: email,
        name: "Soft Delete Integration",
      },
    });
    userId = user.id;
  });

  afterAll(async () => {
    if (userId) {
      await basePrisma.user.deleteMany({ where: { id: userId } });
    }
    await basePrisma.$disconnect();
  });

  it("hides deleted rows from all read forms while retaining the row", async () => {
    await prisma.user.delete({ where: { id: userId } });

    await expect(
      prisma.user.findUnique({ where: { id: userId } }),
    ).resolves.toBe(null);
    await expect(
      prisma.user.findUniqueOrThrow({ where: { id: userId } }),
    ).rejects.toMatchObject({ code: "P2025" });
    await expect(
      prisma.user.findFirstOrThrow({ where: { id: userId } }),
    ).rejects.toMatchObject({ code: "P2025" });
    await expect(
      prisma.user.findMany({ where: { id: userId } }),
    ).resolves.toEqual([]);
    await expect(prisma.user.count({ where: { id: userId } })).resolves.toBe(0);

    const rows = await basePrisma.$queryRaw<
      Array<{ deleted_at: Date | null }>
    >`SELECT deleted_at FROM users WHERE id = ${userId}::uuid`;
    expect(rows).toHaveLength(1);
    expect(rows[0].deleted_at).toBeInstanceOf(Date);
  });
});
