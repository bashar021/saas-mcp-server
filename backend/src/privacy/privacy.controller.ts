import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";
import { CreatePrivacyPolicyDto } from "./dto/create-privacy-policy.dto";
import { PrivacyService } from "./privacy.service";

@ApiTags("privacy")
@Controller("privacy")
@UseGuards(PermissionsGuard)
@RequirePermissions("privacy:manage")
export class PrivacyController {
  constructor(private readonly privacy: PrivacyService) {}

  @Get("policies")
  list() {
    return this.privacy.list();
  }

  @Get("classifications")
  classifications() { return this.privacy.classifications(); }

  @Post("policies")
  create(@Body() dto: CreatePrivacyPolicyDto) {
    return this.privacy.createDraft(dto);
  }

  @Post("policies/:id/activate")
  activate(@Param("id", ParseUUIDPipe) id: string) {
    return this.privacy.activate(id);
  }
}
