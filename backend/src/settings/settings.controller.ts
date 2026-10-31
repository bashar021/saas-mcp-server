import { Body, Controller, Get, Patch, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";
import { SettingsService } from "./settings.service";
import {
  UpdateNotificationPreferencesDto,
  UpdateOrganizationSecuritySettingsDto,
  UpdateOrganizationSettingsDto,
  UpdateProfileDto,
} from "./settings.dto";

@ApiTags("settings")
@ApiBearerAuth()
@Controller()
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get("me/profile")
  profile(@CurrentUser() user: AuthenticatedUser) {
    return this.settings.getProfile(user.userId);
  }

  @Patch("me/profile")
  updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.settings.updateProfile(user.userId, dto);
  }

  @Get("me/notifications")
  notificationPreferences(@CurrentUser() user: AuthenticatedUser) {
    return this.settings.getNotificationPreferences(user.userId);
  }

  @Patch("me/notifications")
  updateNotificationPreferences(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateNotificationPreferencesDto,
  ) {
    return this.settings.updateNotificationPreferences(user.userId, dto);
  }

  @Get("organization-settings")
  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:read")
  organizationSettings() {
    return this.settings.getOrganizationSettings();
  }

  @Patch("organization-settings")
  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:update")
  updateOrganizationSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateOrganizationSettingsDto,
  ) {
    return this.settings.updateOrganizationSettings(user.userId, dto);
  }

  @Get("organization-settings/security")
  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:read")
  organizationSecuritySettings() {
    return this.settings.getOrganizationSecuritySettings();
  }

  @Patch("organization-settings/security")
  @UseGuards(PermissionsGuard)
  @RequirePermissions("organization:update")
  updateOrganizationSecuritySettings(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateOrganizationSecuritySettingsDto,
    @Req() request: Request,
  ) {
    return this.settings.updateOrganizationSecuritySettings(
      user.userId,
      dto,
      request.ip ?? request.socket.remoteAddress ?? "",
    );
  }
}
