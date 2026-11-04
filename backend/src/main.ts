import "dotenv/config";
// observability-stack-plan.md section 14: tracing bootstrap MUST be required
// before any NestJS/express/pg import below, so OpenTelemetry's monkey
// patches land before those modules are first required.
import "./observability/tracing/tracing.bootstrap";
import "reflect-metadata";
import { PrismaClient } from "@prisma/client";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Logger as PinoLogger } from "nestjs-pino";
import { AppModule } from "./app.module";
import { PasswordService } from "./auth/password.service";
import { configureApplication } from "./bootstrap/configure-application";
import { loadEnvironment } from "./config/environment";
import { bootstrapSentry } from "./observability/sentry/sentry.bootstrap";

bootstrapSentry();

// Temporary one-time credential repair. The environment values are removed
// after the repaired account is verified.
async function applyTemporaryAdminPassword(): Promise<void> {
  const email = process.env.ADMIN_BOOTSTRAP_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD;
  if (!email || !password) return;

  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({
      where: { normalizedEmail: email },
      select: { id: true, status: true, isPlatformAdmin: true },
    });
    if (!user || user.status !== "ACTIVE" || !user.isPlatformAdmin) {
      throw new Error("Temporary admin reset target is not an active platform administrator.");
    }

    const passwordHash = await new PasswordService().hash(password);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash, failedLoginAttempts: 0, lockedUntil: null },
      });
      await tx.passwordHistory.create({
        data: { userId: user.id, passwordHash },
      });
    });
    Logger.log("Temporary admin password reset completed.", "Bootstrap");
  } finally {
    await prisma.$disconnect();
  }
}

async function bootstrap(): Promise<void> {
  await applyTemporaryAdminPassword();
  const environment = loadEnvironment();
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    bodyParser: false,
  });
  app.useLogger(app.get(PinoLogger));
  configureApplication(app, environment);
  await app.listen(environment.PORT, "0.0.0.0");
  Logger.log(`Backend listening on port ${environment.PORT}`, "Bootstrap");
}

void bootstrap().catch((error: unknown) => {
  const message =
    error instanceof Error ? error.message : "Unknown bootstrap failure";
  Logger.error(message, undefined, "Bootstrap");
  process.exitCode = 1;
});
