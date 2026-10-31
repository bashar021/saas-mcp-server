require("dotenv/config");
const { Prisma, PrismaClient } = require("@prisma/client");
const {
  PLATFORM_RLS_MODELS,
  RLS_ENABLED_MODELS,
} = require("../dist/tenant/tenant-scoped-models");

async function main() {
  const client = new PrismaClient();
  try {
    const expectedModels = [...RLS_ENABLED_MODELS, ...PLATFORM_RLS_MODELS];
    const dmmfModels = new Map(
      Prisma.dmmf.datamodel.models.map((model) => [model.name, model]),
    );
    const missingModels = expectedModels.filter((name) => !dmmfModels.has(name));
    if (missingModels.length) {
      throw new Error(
        `RLS registry contains unknown Prisma models: ${missingModels.join(", ")}`,
      );
    }

    const expectedTables = expectedModels.map((name) => {
      const model = dmmfModels.get(name);
      return { model: name, table: model.dbName || model.name };
    });
    const rows = await client.$queryRaw(Prisma.sql`
      SELECT c.relname AS table_name,
             c.relrowsecurity AS rls_enabled,
             c.relforcerowsecurity AS rls_forced,
             count(p.polname)::bigint AS policy_count,
             count(p.polname) FILTER (WHERE p.polqual IS NOT NULL)::bigint AS policies_with_using,
             count(p.polname) FILTER (WHERE p.polwithcheck IS NOT NULL)::bigint AS policies_with_check
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_policy p ON p.polrelid = c.oid
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
      ORDER BY c.relname
    `);
    const catalog = new Map(rows.map((row) => [row.table_name, row]));
    const failures = [];
    for (const expected of expectedTables) {
      const actual = catalog.get(expected.table);
      if (!actual) {
        failures.push(`${expected.model}: missing table public.${expected.table}`);
        continue;
      }
      if (!actual.rls_enabled || !actual.rls_forced) {
        failures.push(
          `${expected.model}: ENABLE ROW LEVEL SECURITY and FORCE ROW LEVEL SECURITY are required`,
        );
      }
      if (actual.policy_count === 0n) {
        failures.push(`${expected.model}: no RLS policy is installed`);
      }
      if (actual.policies_with_using === 0n || actual.policies_with_check === 0n) {
        failures.push(
          `${expected.model}: policy set must include USING and WITH CHECK protections`,
        );
      }
    }

    const expectedTableNames = new Set(expectedTables.map((entry) => entry.table));
    const unexpected = rows
      .filter((row) => row.rls_enabled || row.rls_forced)
      .map((row) => row.table_name)
      .filter((table) => !expectedTableNames.has(table));
    if (unexpected.length) {
      failures.push(
        `RLS-enabled public tables are missing from the registry: ${unexpected.join(", ")}`,
      );
    }

    const roles = await client.$queryRaw(Prisma.sql`
      SELECT current_user AS current_role, r.rolsuper AS superuser, r.rolbypassrls AS bypass_rls
      FROM pg_roles r WHERE r.rolname = current_user
    `);
    const role = roles[0];
    if (!role) failures.push("Could not resolve current database role");
    else if (role.superuser || role.bypass_rls) {
      failures.push(
        `Current role ${role.current_role} must not be SUPERUSER or BYPASSRLS`,
      );
    }

    if (role && !role.superuser && !role.bypass_rls) {
      const organizations = await client.$queryRaw(Prisma.sql`
        SELECT id FROM organizations WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 2
      `);
      if (organizations.length < 2) {
        failures.push("Two active organizations are required for tenant isolation verification");
      } else {
        const [tenantA, tenantB] = organizations.map((organization) => organization.id);
        const scopedModels = expectedTables.filter(
          ({ model }) => !PLATFORM_RLS_MODELS.includes(model),
        );
        const quotedTable = (table) => {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) {
            throw new Error(`Unsafe table identifier in Prisma model mapping: ${table}`);
          }
          return Prisma.raw(`"public"."${table}"`);
        };
        const countInTenant = (tx, table, tenantId) => {
          if (table === "webhook_delivery_attempts") {
            return tx.$queryRaw(Prisma.sql`
              SELECT count(*)::bigint AS count
              FROM public.webhook_delivery_attempts a
              JOIN public.webhook_deliveries d ON d.id = a.delivery_id
              WHERE d.organization_id = ${tenantId}::uuid
            `);
          }
          return tx.$queryRaw(Prisma.sql`
            SELECT count(*)::bigint AS count
            FROM ${quotedTable(table)}
            WHERE organization_id = ${tenantId}::uuid
          `);
        };
        for (const { model, table } of scopedModels) {
          const [crossA, crossB, withoutContext] = await Promise.all([
            client.$transaction(async (tx) => {
              await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA}, true)`;
              return countInTenant(tx, table, tenantB);
            }),
            client.$transaction(async (tx) => {
              await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB}, true)`;
              return countInTenant(tx, table, tenantA);
            }),
            client.$transaction((tx) =>
              tx.$queryRaw(Prisma.sql`
                SELECT count(*)::bigint AS count FROM ${quotedTable(table)}
              `),
            ),
          ]);
          if ((crossA[0]?.count ?? 0n) !== 0n || (crossB[0]?.count ?? 0n) !== 0n) {
            failures.push(`${model}: a tenant context can see rows owned by the other tenant`);
          }
          if ((withoutContext[0]?.count ?? 0n) !== 0n) {
            failures.push(`${model}: rows are visible without tenant context`);
          }
        }
        const platformAudit = expectedTables.find(
          ({ model }) => PLATFORM_RLS_MODELS.includes(model),
        );
        if (platformAudit) {
          const withoutPlatformContext = await client.$queryRaw(Prisma.sql`
            SELECT count(*)::bigint AS count FROM ${quotedTable(platformAudit.table)}
          `);
          if ((withoutPlatformContext[0]?.count ?? 0n) !== 0n) {
            failures.push("Platform audit rows are visible without platform-admin context");
          }
        }

        // Prove the cross-tenant behavior with two fresh, scoped rows in a
        // transaction that is always rolled back. No fixture survives the run.
        const probeKey = `rls_verify_${require("node:crypto").randomUUID()}`;
        try {
          await client.$transaction(async (tx) => {
            const periodStart = new Date();
            await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA}, true)`;
            await tx.quotaUsage.create({
              data: {
                organizationId: tenantA,
                quotaKey: `${probeKey}_a`,
                periodStart,
                used: 0n,
                reserved: 0n,
              },
            });
            await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantB}, true)`;
            await tx.quotaUsage.create({
              data: {
                organizationId: tenantB,
                quotaKey: `${probeKey}_b`,
                periodStart,
                used: 0n,
                reserved: 0n,
              },
            });

            const visibleB = await countInTenant(tx, "quota_usage", tenantB);
            const hiddenA = await countInTenant(tx, "quota_usage", tenantA);
            if ((visibleB[0]?.count ?? 0n) !== 1n || (hiddenA[0]?.count ?? 0n) !== 0n) {
              failures.push("Tenant B can read tenant A probe data or cannot read its own probe data");
            }
            const crossUpdate = await tx.quotaUsage.updateMany({
              where: { organizationId: tenantA, quotaKey: `${probeKey}_a` },
              data: { reserved: 1n },
            });
            const crossDelete = await tx.quotaUsage.deleteMany({
              where: { organizationId: tenantA, quotaKey: `${probeKey}_a` },
            });
            if (crossUpdate.count !== 0 || crossDelete.count !== 0) {
              failures.push("Bulk update/delete crossed the active tenant boundary");
            }
            const nestedCrossRead = await tx.organization.findUnique({
              where: { id: tenantA },
              select: {
                quotaUsage: {
                  where: { quotaKey: `${probeKey}_a` },
                  select: { id: true },
                },
              },
            });
            if (nestedCrossRead?.quotaUsage.length) {
              failures.push("Nested relation query exposed another tenant's quota row");
            }
            await tx.$executeRaw`SELECT set_config('app.tenant_id', '', true)`;
            const hiddenWithoutContext = await tx.$queryRaw(Prisma.sql`
              SELECT count(*)::bigint AS count FROM public.quota_usage
              WHERE quota_key IN (${`${probeKey}_a`}, ${`${probeKey}_b`})
            `);
            if ((hiddenWithoutContext[0]?.count ?? 0n) !== 0n) {
              failures.push("Probe rows are visible without tenant context");
            }
            throw new Error("ROLLBACK_RLS_PROBE");
          });
        } catch (error) {
          if (!(error instanceof Error) || error.message !== "ROLLBACK_RLS_PROBE") {
            throw error;
          }
        }
        const survivingProbeRows = await client.quotaUsage.count({
          where: { quotaKey: { in: [`${probeKey}_a`, `${probeKey}_b`] } },
        });
        if (survivingProbeRows !== 0) {
          failures.push("RLS verification probe rows survived transaction rollback");
        }
        const singleConnectionUrl = new URL(process.env.DATABASE_URL);
        singleConnectionUrl.searchParams.set("connection_limit", "1");
        const reuseClient = new PrismaClient({
          datasources: { db: { url: singleConnectionUrl.toString() } },
        });
        const reuseProbeKey = `rls_reuse_${require("node:crypto").randomUUID()}`;
        try {
          await reuseClient.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA}, true)`;
            await tx.quotaUsage.create({
              data: {
                organizationId: tenantA,
                quotaKey: reuseProbeKey,
                periodStart: new Date(),
                used: 0n,
                reserved: 0n,
              },
            });
          });
          const visibleAfterReuse = await reuseClient.$transaction((tx) =>
            tx.quotaUsage.count({ where: { quotaKey: reuseProbeKey } }),
          );
          if (visibleAfterReuse !== 0) {
            failures.push("Transaction-local tenant context leaked across a reused database connection");
          }
        } finally {
          await reuseClient.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantA}, true)`;
            await tx.quotaUsage.deleteMany({ where: { quotaKey: reuseProbeKey } });
          });
          await reuseClient.$disconnect();
        }
        console.log(
          `RLS behavior checked for ${scopedModels.length} tenant tables, including two-tenant raw/nested/bulk/missing-context checks, rollback, and single-connection context reset.`,
        );
      }
    }

    if (failures.length) {
      for (const failure of failures) console.error(`FAIL ${failure}`);
      process.exitCode = 1;
      return;
    }
    console.log(
      `RLS catalog verified: ${expectedTables.length} registered tables; runtime role ${role.current_role} is not elevated.`,
    );
  } finally {
    await client.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "RLS catalog verification failed");
  process.exitCode = 1;
});
