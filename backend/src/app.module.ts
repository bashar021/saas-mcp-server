import { Module } from "@nestjs/common";
import { AuthModule } from "./auth/auth.module";
import { GatewayModule } from "./common/gateway.module";
import { HealthModule } from "./health/health.module";
import { DatabaseModule } from "./database/database.module";
import { ObservabilityModule } from "./observability/observability.module";
import { OrganizationsModule } from "./organizations/organizations.module";
import { TenantModule } from "./tenant/tenant.module";
import { RbacModule } from "./rbac/rbac.module";
import { AuditModule } from "./audit/audit.module";
import { BackendServicesModule } from "./backend-services/backend-services.module";
import { PrivacyModule } from "./privacy/privacy.module";
import { ToolModule } from "./tools/tool.module";
import { McpModule } from "./mcp/mcp.module";
import { RedisModule } from "./redis/redis.module";
import { JobsModule } from "./jobs/jobs.module";
import { EmailModule } from "./email/email.module";
import { TenantProvisioningModule } from "./organizations/tenant-provisioning.module";
import { CatalogModule } from "./catalog/catalog.module";
import { QuotasModule } from "./quotas/quotas.module";
import { BillingModule } from "./billing/billing.module";
import { SettingsModule } from "./settings/settings.module";
import { SearchModule } from "./search/search.module";
import { WebhookModule } from "./webhooks/webhook.module";
import { StorageModule } from "./storage/storage.module";

@Module({
  imports: [
    GatewayModule,
    DatabaseModule,
    ObservabilityModule,
    AuthModule,
    OrganizationsModule,
    HealthModule,
    TenantModule,
    RbacModule,
    AuditModule,
    BackendServicesModule,
    PrivacyModule,
    ToolModule,
    McpModule,
    RedisModule,
    JobsModule,
    EmailModule,
    TenantProvisioningModule,
    CatalogModule,
    QuotasModule,
    BillingModule,
    SettingsModule,
    SearchModule,
    WebhookModule,
    StorageModule,
  ],
})
export class AppModule {}
