import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { BackendServicesModule } from "../backend-services/backend-services.module";
import { PrivacyModule } from "../privacy/privacy.module";
import { ToolController } from "./tool.controller";
import { ToolService } from "./tool.service";

@Module({
  imports: [AuditModule, BackendServicesModule, PrivacyModule],
  controllers: [ToolController],
  providers: [ToolService],
  exports: [ToolService],
})
export class ToolModule {}
