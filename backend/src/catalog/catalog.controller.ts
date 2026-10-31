import { Controller, Get, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Public } from "../auth/decorators/public.decorator";
import { CatalogService } from "./catalog.service";
import { EntitlementService } from "./entitlement.service";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";

@ApiTags("catalog")
@Controller("catalog")
export class CatalogController {
  constructor(private readonly catalog: CatalogService, private readonly entitlements: EntitlementService) {}

  @Public()
  @Get("products")
  listProducts() {
    return this.catalog.listPublic();
  }

  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:read")
  @Get("/entitlements")
  effectiveEntitlements() {
    return this.entitlements.resolveCurrent();
  }
}
