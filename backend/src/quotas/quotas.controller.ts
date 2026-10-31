import { Controller, Get, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";
import { QuotaService } from "./quota.service";

@ApiTags("quotas")
@Controller("quotas")
@UseGuards(PermissionsGuard)
export class QuotasController {
  constructor(private readonly quotas: QuotaService) {}

  @Get()
  @RequirePermissions("organization:read")
  usage() {
    return this.quotas.listCurrentUsage();
  }
}
