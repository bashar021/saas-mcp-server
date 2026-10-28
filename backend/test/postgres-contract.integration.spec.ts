import { PrismaClient } from "@prisma/client";

/**
 * postgresql-17-standardization-plan.md section 28 (Testing Strategy), the
 * three "one-time boot test" requirements this plan assigns to CI:
 *   - server version is 17.x
 *   - every extension in section 12's registry is installed and loadable
 *   - database/template encoding is UTF-8 with deterministic collation
 * Requires a real PostgreSQL 17 instance — see jest.integration.config.cjs.
 */
describe("PostgreSQL 17 contract (live database)", () => {
  const prisma = new PrismaClient();

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("reports PostgreSQL 17.x", async () => {
    const [{ server_version }] = await prisma.$queryRaw<
      { server_version: string }[]
    >`SHOW server_version`;
    expect(server_version.startsWith("17.")).toBe(true);
  });

  it("has every required extension (section 12) installed and loadable", async () => {
    const rows = await prisma.$queryRaw<
      { extname: string }[]
    >`SELECT extname FROM pg_extension ORDER BY extname`;
    const installed = new Set(rows.map((r) => r.extname));

    for (const required of [
      "pg_stat_statements",
      "pg_trgm",
      "btree_gin",
      "pgcrypto",
    ]) {
      expect(installed.has(required)).toBe(true);
    }

    // Loadable, not just present in pg_extension: exercise one function from
    // each to prove the extension's shared object actually loaded.
    const [{ similarity }] = await prisma.$queryRaw<
      { similarity: number }[]
    >`SELECT similarity('mcp', 'mcq') as similarity`;
    expect(typeof similarity).toBe("number");

    const [{ digest_len }] = await prisma.$queryRaw<
      { digest_len: number }[]
    >`SELECT length(digest('test', 'sha256')) as digest_len`;
    expect(digest_len).toBe(32);

    const rowCount = await prisma.$queryRaw<
      { count: bigint }[]
    >`SELECT count(*) FROM pg_stat_statements`;
    expect(typeof rowCount[0].count).toBe("bigint");
  });

  it("uses UTF-8 encoding and deterministic collation", async () => {
    const [database] = await prisma.$queryRaw<
      { encoding: string; datcollate: string; datctype: string }[]
    >`SELECT pg_encoding_to_char(encoding) as encoding, datcollate, datctype
      FROM pg_database WHERE datname = current_database()`;

    expect(database.encoding).toBe("UTF8");
    expect(database.datcollate.toLowerCase()).toMatch(/utf-?8/);
    expect(database.datctype.toLowerCase()).toMatch(/utf-?8/);
  });

  it("has track_io_timing on so pg_stat_io reports meaningful timing data", async () => {
    const [{ setting }] = await prisma.$queryRaw<
      { setting: string }[]
    >`SELECT setting FROM pg_settings WHERE name = 'track_io_timing'`;
    expect(setting).toBe("on");

    const rows = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM pg_stat_io
    `;
    expect(Number(rows[0].count)).toBeGreaterThan(0);
  });
});
