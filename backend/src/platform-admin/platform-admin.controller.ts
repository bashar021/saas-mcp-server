import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Body,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { PlatformAdminGuard } from "./platform-admin.guard";
import {
  PlatformOrganizationQueryDto,
  UpdateDsarAdminDto,
} from "./platform-admin.dto";
import { PlatformAdminService } from "./platform-admin.service";

@ApiTags("platform-operations")
@ApiBearerAuth()
@Controller("platform")
@UseGuards(PlatformAdminGuard)
export class PlatformAdminController {
  constructor(private readonly admin: PlatformAdminService) {}

  @Get("overview") overview(@CurrentUser() user: AuthenticatedUser) {
    return this.admin.overview(user.userId);
  }
  @Get("organizations") organizations(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PlatformOrganizationQueryDto,
  ) {
    return this.admin.searchOrganizations(user.userId, query);
  }
  @Get("audit") audit(@CurrentUser() user: AuthenticatedUser) {
    return this.admin.listOwnAudit(user.userId);
  }
  @Get("organizations/:id") details(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.admin.organizationDetails(user.userId, id);
  }
  @Get("organizations/:id/privacy-requests") requests(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.admin.listPrivacyRequests(user.userId, id);
  }
  @Patch("organizations/:organizationId/privacy-requests/:id") updateRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param("organizationId", ParseUUIDPipe) organizationId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateDsarAdminDto,
  ) {
    return this.admin.updatePrivacyRequest(
      user.userId,
      organizationId,
      id,
      dto,
    );
  }
}
