import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { CreateDsarRequestDto } from "./dsar.dto";
import { DsarService } from "./dsar.service";

@ApiTags("privacy-requests")
@ApiBearerAuth()
@Controller("privacy/requests")
export class DsarController {
  constructor(private readonly dsar: DsarService) {}

  @Get() list(@CurrentUser() user: AuthenticatedUser) {
    return this.dsar.listMine(user.userId);
  }
  @Post() create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateDsarRequestDto,
  ) {
    return this.dsar.create(user.userId, dto);
  }
  @Get(":id") get(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.dsar.getMine(user.userId, id);
  }
}
