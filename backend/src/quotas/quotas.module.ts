import { Global, Module } from "@nestjs/common";
import { CatalogModule } from "../catalog/catalog.module";
import { QuotasController } from "./quotas.controller";
import { QuotaService } from "./quota.service";

@Global()
@Module({
  imports: [CatalogModule],
  controllers: [QuotasController],
  providers: [QuotaService],
  exports: [QuotaService],
})
export class QuotasModule {}
