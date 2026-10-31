import { Module } from "@nestjs/common";
import { JobsModule } from "../jobs/jobs.module";
import { JobHandlerRegistry } from "../jobs/job-handler.registry";
import { BillingController } from "./billing.controller";
import { BillingService } from "./billing.service";
import { StripeApiClient } from "./stripe-api.client";
import { StripeWebhookService } from "./stripe-webhook.service";
import { AuditModule } from "../audit/audit.module";

@Module({
  imports: [JobsModule, AuditModule],
  controllers: [BillingController],
  providers: [
    StripeApiClient,
    BillingService,
    StripeWebhookService,
    {
      provide: "STRIPE_WEBHOOK_JOB_REGISTRATION",
      inject: [StripeWebhookService, JobHandlerRegistry],
      useFactory: (webhooks: StripeWebhookService, registry: JobHandlerRegistry) => {
        webhooks.register(registry);
        return true;
      },
    },
  ],
  exports: [StripeWebhookService],
})
export class BillingModule {}
