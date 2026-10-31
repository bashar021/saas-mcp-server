import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { DsarController } from "./dsar.controller";
import { DsarService } from "./dsar.service";

@Module({
  imports: [AuditModule],
  controllers: [DsarController],
  providers: [DsarService],
  exports: [DsarService],
})
export class ComplianceModule {}
