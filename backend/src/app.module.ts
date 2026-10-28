import { Module } from "@nestjs/common";
import { AuthModule } from "./auth/auth.module";
import { GatewayModule } from "./common/gateway.module";
import { HealthModule } from "./health/health.module";
import { DatabaseModule } from "./database/database.module";
import { ObservabilityModule } from "./observability/observability.module";
import { OrganizationsModule } from "./organizations/organizations.module";
import { TenantModule } from "./tenant/tenant.module";

@Module({
  imports: [
    GatewayModule,
    DatabaseModule,
    ObservabilityModule,
    AuthModule,
    OrganizationsModule,
    HealthModule,
    TenantModule,
  ],
})
export class AppModule {}
