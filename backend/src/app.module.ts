import { Module } from "@nestjs/common";
import { AuthModule } from "./auth/auth.module";
import { GatewayModule } from "./common/gateway.module";
import { HealthModule } from "./health/health.module";
import { DatabaseModule } from "./database/database.module";
import { ObservabilityModule } from "./observability/observability.module";
import { OrganizationsModule } from "./organizations/organizations.module";

@Module({
  imports: [
    GatewayModule,
    DatabaseModule,
    ObservabilityModule,
    AuthModule,
    OrganizationsModule,
    HealthModule,
  ],
})
export class AppModule {}
