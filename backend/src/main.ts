import "dotenv/config";
// observability-stack-plan.md section 14: tracing bootstrap MUST be required
// before any NestJS/express/pg import below, so OpenTelemetry's monkey
// patches land before those modules are first required.
import "./observability/tracing/tracing.bootstrap";
import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Logger as PinoLogger } from "nestjs-pino";
import { AppModule } from "./app.module";
import { configureApplication } from "./bootstrap/configure-application";
import { loadEnvironment } from "./config/environment";
import { bootstrapSentry } from "./observability/sentry/sentry.bootstrap";

bootstrapSentry();

async function bootstrap(): Promise<void> {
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
