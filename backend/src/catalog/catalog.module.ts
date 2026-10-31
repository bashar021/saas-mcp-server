import { Global, Module } from "@nestjs/common";
import { CatalogController } from "./catalog.controller";
import { CatalogService } from "./catalog.service";
import { EntitlementService } from "./entitlement.service";
import { FeatureGuard } from "./feature.guard";

@Global()
@Module({
  controllers: [CatalogController],
  providers: [CatalogService, EntitlementService, FeatureGuard],
  exports: [CatalogService, EntitlementService, FeatureGuard],
})
export class CatalogModule {}
