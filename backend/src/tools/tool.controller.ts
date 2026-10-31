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
import { CreateToolDto } from "./dto/create-tool.dto";
import { CreateToolVersionDto } from "./dto/create-tool-version.dto";
import { DisableToolDto } from "./dto/disable-tool.dto";
import { RollbackToolDto } from "./dto/rollback-tool.dto";
import { ToolAccessPolicyDto } from "./dto/tool-access-policy.dto";
import { ToolService } from "./tool.service";

@ApiTags("tools")
@Controller("tools")
@UseGuards(PermissionsGuard)
export class ToolController {
  constructor(private readonly tools: ToolService) {}

  @Get()
  @RequirePermissions("tool:manage")
  list() {
    return this.tools.list();
  }

  @Get("published")
  @RequirePermissions("tool:execute")
  listPublished() {
    return this.tools.listPublished();
  }

  @Post()
  @RequirePermissions("tool:manage")
  create(@Body() dto: CreateToolDto) {
    return this.tools.create(dto);
  }

  @Post(":id/versions")
  @RequirePermissions("tool:manage")
  createVersion(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CreateToolVersionDto,
  ) {
    return this.tools.createVersion(id, dto);
  }

  @Post(":id/publish")
  @RequirePermissions("tool:publish")
  publish(@Param("id", ParseUUIDPipe) id: string) {
    return this.tools.publish(id);
  }

  @Post(":id/disable")
  @RequirePermissions("tool:publish")
  disable(@Param("id", ParseUUIDPipe) id: string, @Body() dto: DisableToolDto) {
    return this.tools.disable(id, dto.reason);
  }

  @Post(":id/rollback")
  @RequirePermissions("tool:publish")
  rollback(@Param("id", ParseUUIDPipe) id: string, @Body() dto: RollbackToolDto) {
    return this.tools.rollback(id, dto.version, dto.reason);
  }

  @Post(":id/access-policy")
  @RequirePermissions("tool:manage")
  setAccessPolicy(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ToolAccessPolicyDto,
  ) {
    return this.tools.setAccessPolicy(id, dto.role, dto.canExecute);
  }
}
