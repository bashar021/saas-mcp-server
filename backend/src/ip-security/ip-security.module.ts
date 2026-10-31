import { Global, Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { IpSecurityController } from "./ip-security.controller";
import { IpSecurityGuard } from "./ip-security.guard";
import { IpSecurityService } from "./ip-security.service";

@Global()
@Module({
  imports: [AuditModule],
  controllers: [IpSecurityController],
  providers: [IpSecurityService, IpSecurityGuard],
  exports: [IpSecurityService, IpSecurityGuard],
})
export class IpSecurityModule {}
