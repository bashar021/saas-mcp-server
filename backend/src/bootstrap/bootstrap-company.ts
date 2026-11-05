import { createHash, randomBytes } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { EmailDeliveryService } from "../email/email-delivery.service";
import { loadEnvironment } from "../config/environment";
import { OutboxService } from "../jobs/outbox.service";

function readArgs(args: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key?.startsWith("--") || !args[index + 1]) {
      throw new Error("Usage: bootstrap:company --name <company> --slug <workspace> --email <owner-email>");
    }
    result[key.slice(2)] = args[index + 1]!;
    index += 1;
  }
  return result;
}

async function main(): Promise<void> {
  const values = readArgs(process.argv.slice(2));
  const name = values.name?.trim();
  const slug = values.slug?.trim().toLowerCase();
  const email = values.email?.trim().toLowerCase();
  if (!name || name.length > 120 || !slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new Error("Company name and a lowercase workspace slug are required");
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("A valid owner email is required");
  }

  const environment = loadEnvironment();
  if (!environment.EMAIL_ENABLED || !environment.JOBS_ENABLED || !environment.EMAIL_SMTP_URL) {
    throw new Error("Enable email delivery and background jobs before bootstrapping the initial company owner");
  }

  const prisma = new PrismaService();
  const rawToken = randomBytes(32).toString("hex");
  const emailDelivery = new EmailDeliveryService(new OutboxService(prisma));
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('company-mcp-initial-bootstrap', 0))`;
      if (await tx.organization.count()) {
        throw new Error("A workspace already exists; ask its owner to invite additional employees");
      }
      if (await tx.user.findUnique({ where: { normalizedEmail: email } })) {
        throw new Error("An account already exists for the supplied owner email");
      }

      const organization = await tx.organization.create({
        data: { name, slug, status: "ACTIVE" },
      });
      const owner = await tx.user.create({
        data: {
          email,
          normalizedEmail: email,
          name,
          status: "PENDING_VERIFICATION",
          emailVerified: false,
          isPlatformAdmin: true,
        },
      });
      await tx.membership.create({
        data: {
          userId: owner.id,
          organizationId: organization.id,
          role: "OWNER",
          status: "ACTIVE",
          joinedAt: new Date(),
        },
      });
      const invitation = await tx.invitation.create({
        data: {
          email,
          normalizedEmail: email,
          organizationId: organization.id,
          role: "OWNER",
          invitedByUserId: owner.id,
          tokenHash: createHash("sha256").update(rawToken).digest("hex"),
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        },
      });
      await emailDelivery.enqueue(
        tx,
        email,
        "invitation",
        { token: rawToken, organizationName: organization.name },
        { organizationId: organization.id, actorUserId: owner.id, verifiedOrganizationScope: true },
      );
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${organization.id}, true)`;
      await tx.auditEvent.create({
        data: {
          organizationId: organization.id,
          actorId: owner.id,
          actorType: "system",
          eventType: "workspace.initial_owner_invited",
          category: "ORGANIZATION",
          severity: "HIGH",
          resourceType: "invitation",
          resourceId: invitation.id,
        },
      });
    });
    process.stdout.write(`Created workspace '${slug}' and queued the initial owner invitation to ${email}.\n`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Company bootstrap failed"}\n`);
  process.exitCode = 1;
});
