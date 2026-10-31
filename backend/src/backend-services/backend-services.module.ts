import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { BackendServicesController } from "./backend-services.controller";
import { BackendServicesService } from "./backend-services.service";
import { SafeHttpExecutorService } from "./safe-http-executor.service";

@Module({
  imports: [AuditModule],
  controllers: [BackendServicesController],
  providers: [BackendServicesService, SafeHttpExecutorService],
  exports: [BackendServicesService, SafeHttpExecutorService],
})
export class BackendServicesModule {}
