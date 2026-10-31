import { Global, Module } from "@nestjs/common";
import { PermissionsGuard } from "./permissions.guard";
import { AuditModule } from "../audit/audit.module";

@Global()
@Module({
  imports: [AuditModule],
  providers: [PermissionsGuard],
  exports: [PermissionsGuard],
})
export class RbacModule {}
