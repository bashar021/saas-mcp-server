import { PrismaClient } from "@prisma/client";
import * as argon2 from "argon2";

/**
 * DB plan section 11 (Seed Data Orchestration). This is the dependency-ordered
 * runner framework, not a full seed catalog: the plan's "all environments"
 * reference data (billing catalog, consent versions, data classifications,
 * ROPA entries, sub-processors) belongs to modules that do not exist yet
 * (Billing, Compliance). Only the development-only identity fixture is seeded
 * today; add further seed modules to SEEDS as their owning module lands.
 *
 * Idempotent: every seed uses upsert, so running this twice is the same as
 * running it once. Invoked via `npm run db:seed` / `prisma db seed`.
 */

type SeedModule = {
  name: string;
  run: (prisma: PrismaClient) => Promise<void>;
  // Matches environment.ts's NODE_ENV enum (development | test | production).
  environments: Array<"development" | "test" | "production">;
};

async function seedDevIdentityFixture(prisma: PrismaClient): Promise<void> {
  const passwordHash = await argon2.hash("local-dev-only-password");

  const organization = await prisma.organization.upsert({
    where: { slug: "local-dev" },
    create: {
      name: "Local Dev Org",
      slug: "local-dev",
      plan: "FREE",
      status: "ACTIVE",
    },
    update: {},
  });

  const user = await prisma.user.upsert({
    where: { email: "dev@mcp.local" },
    create: {
      email: "dev@mcp.local",
      normalizedEmail: "dev@mcp.local",
      name: "Local Dev Admin",
      passwordHash,
      emailVerified: true,
      emailVerifiedAt: new Date(),
      status: "ACTIVE",
    },
    update: {},
  });

  await prisma.membership.upsert({
    where: {
      userId_organizationId: { userId: user.id, organizationId: organization.id },
    },
    create: {
      userId: user.id,
      organizationId: organization.id,
      role: "OWNER",
      status: "ACTIVE",
      joinedAt: new Date(),
    },
    update: {},
  });
}

const SEEDS: SeedModule[] = [
  {
    name: "dev-identity-fixture",
    run: seedDevIdentityFixture,
    environments: ["development", "test"],
  },
];

/**
 * Exported so test/seed-idempotency.integration.spec.ts can invoke the same
 * ordered-runner logic twice against a live database and assert no duplicate
 * rows are created, without going through a child process.
 */
export async function runSeed(
  prisma: PrismaClient,
  env: SeedModule["environments"][number] = (process.env.NODE_ENV ??
    "development") as SeedModule["environments"][number],
): Promise<void> {
  console.log(`Running seeds for environment: ${env}`);
  for (const seed of SEEDS) {
    if (!seed.environments.includes(env)) {
      console.log(`  skipping ${seed.name} (not for ${env})`);
      continue;
    }
    console.log(`  seeding ${seed.name}...`);
    await seed.run(prisma);
    console.log(`  done ${seed.name}`);
  }
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    await runSeed(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
