import { Controller, Get, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { PlatformAdminGuard } from "./platform-admin.guard";
import { PlatformAdminService } from "./platform-admin.service";

@ApiTags("internal-operations")
@ApiBearerAuth()
@Controller("operator")
@UseGuards(PlatformAdminGuard)
export class PlatformAdminController {
  constructor(private readonly admin: PlatformAdminService) {}

  @Get("overview")
  overview(@CurrentUser() user: AuthenticatedUser) {
    return this.admin.overview(user.userId);
  }

  @Get("audit")
  audit(@CurrentUser() user: AuthenticatedUser) {
    return this.admin.listOwnAudit(user.userId);
  }
}
