import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { JobHandlerRegistry } from "../jobs/job-handler.registry";
import { JobsModule } from "../jobs/jobs.module";
import { TenantProvisioningService } from "./tenant-provisioning.service";

@Module({
  imports: [JobsModule, AuditModule],
  providers: [
    TenantProvisioningService,
    {
      provide: "TENANT_PROVISIONING_JOB_REGISTRATION",
      inject: [JobHandlerRegistry, TenantProvisioningService],
      useFactory: (
        handlers: JobHandlerRegistry,
        provisioning: TenantProvisioningService,
      ) => {
        handlers.register("tenant.provision", (event) =>
          provisioning.provision(event),
        );
        return true;
      },
    },
  ],
  exports: [TenantProvisioningService],
})
export class TenantProvisioningModule {}
