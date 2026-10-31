import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { CatalogModule } from "../catalog/catalog.module";
import { QuotasModule } from "../quotas/quotas.module";
import { WebhookController } from "./webhook.controller";
import { WebhookService } from "./webhook.service";

@Module({
  imports: [AuditModule, CatalogModule, QuotasModule],
  controllers: [WebhookController],
  providers: [WebhookService],
})
export class WebhookModule {}
