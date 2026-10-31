import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";
import {
  CreateWebhookEndpointDto,
  UpdateWebhookEndpointDto,
} from "./webhook.dto";
import { WebhookService } from "./webhook.service";

@ApiTags("webhooks")
@ApiBearerAuth()
@Controller("organization/webhooks")
@UseGuards(PermissionsGuard)
export class WebhookController {
  constructor(private readonly webhooks: WebhookService) {}

  @Post()
  @RequirePermissions("organization:update")
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateWebhookEndpointDto,
  ) {
    return this.webhooks.createEndpoint(user.userId, dto);
  }
  @Get()
  @RequirePermissions("organization:read")
  list() {
    return this.webhooks.listEndpoints();
  }
  @Patch(":id")
  @RequirePermissions("organization:update")
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateWebhookEndpointDto,
  ) {
    return this.webhooks.updateEndpoint(user.userId, id, dto);
  }
  @Post(":id/disable")
  @RequirePermissions("organization:update")
  disable(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.webhooks.disableEndpoint(user.userId, id);
  }
  @Post(":id/enable")
  @RequirePermissions("organization:update")
  enable(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.webhooks.enableEndpoint(user.userId, id);
  }
  @Post(":id/rotate-secret")
  @RequirePermissions("organization:update")
  rotate(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.webhooks.rotateSecret(user.userId, id);
  }
  @Post(":id/test")
  @RequirePermissions("organization:update")
  test(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.webhooks.sendTest(user.userId, id);
  }
  @Get(":id/deliveries")
  @RequirePermissions("organization:read")
  deliveries(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("limit", new ParseIntPipe({ optional: true })) limit?: number,
    @Query("cursor") cursor?: string,
  ) {
    return this.webhooks.listDeliveries(id, limit, cursor);
  }
  @Post("deliveries/:id/replay")
  @RequirePermissions("organization:update")
  replay(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.webhooks.replay(user.userId, id);
  }
}
