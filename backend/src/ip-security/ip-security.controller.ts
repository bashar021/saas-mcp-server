import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";
import {
  CreateIpAllowlistEntryDto,
  CreateIpBlocklistEntryDto,
} from "./ip-security.dto";
import { IpSecurityService } from "./ip-security.service";

@ApiTags("network-security")
@ApiBearerAuth()
@Controller("organization/security")
@UseGuards(PermissionsGuard)
export class IpSecurityController {
  constructor(private readonly ipSecurity: IpSecurityService) {}

  @Get("ip-allowlist")
  @RequirePermissions("organization:read")
  listAllowlist() {
    return this.ipSecurity.listAllowlist();
  }

  @Post("ip-allowlist")
  @RequirePermissions("organization:update")
  addAllowlist(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateIpAllowlistEntryDto,
  ) {
    return this.ipSecurity.addAllowlist(user.userId, dto);
  }

  @Delete("ip-allowlist/:id")
  @RequirePermissions("organization:update")
  removeAllowlist(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Req() request: Request,
  ) {
    return this.ipSecurity.removeAllowlist(
      user.userId,
      id,
      request.ip ?? request.socket.remoteAddress ?? "",
    );
  }

  @Get("ip-blocklist")
  @RequirePermissions("organization:read")
  listBlocklist() {
    return this.ipSecurity.listTenantBlocklist();
  }

  @Post("ip-blocklist")
  @RequirePermissions("organization:update")
  addBlock(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateIpBlocklistEntryDto,
    @Req() request: Request,
  ) {
    return this.ipSecurity.addTenantBlock(
      user.userId,
      dto,
      request.ip ?? request.socket.remoteAddress ?? "",
    );
  }

  @Delete("ip-blocklist/:id")
  @RequirePermissions("organization:update")
  removeBlock(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.ipSecurity.removeTenantBlock(user.userId, id);
  }
}
