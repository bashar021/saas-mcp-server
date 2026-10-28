import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { AuthRateLimitGuard } from "../auth-rate-limit.guard";
import { CurrentUser } from "../decorators/current-user.decorator";
import type { AuthenticatedUser } from "../interfaces/authenticated-user.interface";
import { ApiKeyService } from "./api-key.service";
import { CreateApiKeyDto } from "./dto/create-api-key.dto";

/**
 * AM plan section 16. RBAC scoping of who may manage keys is not enforced
 * yet (RBAC module doesn't exist) — every authenticated member of the
 * organization can manage its API keys, same deferral pattern as every other
 * module since AUTH.
 */
@ApiTags("api-keys")
@Controller("auth/api-keys")
@UseGuards(AuthRateLimitGuard)
export class ApiKeyController {
  constructor(private readonly apiKeyService: ApiKeyService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateApiKeyDto) {
    return this.apiKeyService.create(
      user.organizationId,
      user.userId,
      dto.name,
      dto.permissions ?? [],
      dto.expiresAt,
    );
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.apiKeyService.list(user.organizationId);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.apiKeyService.revoke(user.organizationId, id);
  }
}
