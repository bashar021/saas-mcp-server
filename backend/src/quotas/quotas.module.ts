import { Global, Module } from "@nestjs/common";
import { QuotasController } from "./quotas.controller";
import { QuotaService } from "./quota.service";

@Global()
@Module({
  controllers: [QuotasController],
  providers: [QuotaService],
  exports: [QuotaService],
})
export class QuotasModule {}
