import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { BackendServicesService } from "./backend-services.service";
import { CreateBackendServiceDto } from "./dto/create-backend-service.dto";
import { UpdateBackendStatusDto } from "./dto/update-backend-status.dto";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";

@ApiTags("backends")
@Controller("backends")
@UseGuards(PermissionsGuard)
export class BackendServicesController {
  constructor(private readonly services: BackendServicesService) {}

  @Get()
  @RequirePermissions("backend:manage")
  list() {
    return this.services.list();
  }

  @Post()
  @RequirePermissions("backend:manage")
  create(@Body() dto: CreateBackendServiceDto) {
    return this.services.create(dto);
  }

  @Get(":id/probe")
  @RequirePermissions("backend:manage")
  probe(@Param("id", ParseUUIDPipe) id: string) {
    return this.services.probe(id);
  }

  @Patch(":id/status")
  @RequirePermissions("backend:manage")
  setStatus(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateBackendStatusDto,
  ) {
    return this.services.setStatus(id, dto.status);
  }
}
