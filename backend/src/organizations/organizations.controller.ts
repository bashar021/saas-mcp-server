import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { AuthService } from "../auth/auth.service";
import { CreateApiKeyDto } from "../auth/api-key/dto/create-api-key.dto";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { DeviceFingerprintService } from "../auth/device-fingerprint.service";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { isApiKeySessionId } from "../auth/api-key/api-key.service";
import { loadEnvironment } from "../config/environment";
import {
  REFRESH_TOKEN_COOKIE_NAME,
  refreshTokenCookieOptions,
} from "../auth/refresh-token-cookie";
import { AcceptInvitationDto } from "./dto/accept-invitation.dto";
import { CreateOrganizationDto } from "./dto/create-organization.dto";
import { InviteMemberDto } from "./dto/invite-member.dto";
import { UpdateMembershipDto } from "./dto/update-membership.dto";
import { UpdateOrganizationDto } from "./dto/update-organization.dto";
import { UpdateOrganizationApiKeyDto } from "./dto/update-api-key.dto";
import { SuspendOrganizationDto } from "./dto/suspend-organization.dto";
import { OrganizationsService } from "./organizations.service";
import { PermissionsGuard } from "../rbac/permissions.guard";
import { RequirePermissions } from "../rbac/require-permissions.decorator";

@ApiTags("organizations")
@Controller()
@UseGuards(PermissionsGuard)
export class OrganizationsController {
  constructor(
    private readonly organizations: OrganizationsService,
    private readonly authService: AuthService,
    private readonly deviceFingerprint: DeviceFingerprintService,
  ) {}

  @Get("organizations")
  @RequirePermissions("organization:read")
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.organizations.listForUser(
      user.userId,
      isApiKeySessionId(user.sessionId) ? user.organizationId : undefined,
    );
  }

  @Post("organizations")
  @RequirePermissions("organization:read")
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateOrganizationDto,
  ) {
    return this.organizations.create(user, dto.name);
  }

  @Get("organizations/:id")
  @RequirePermissions("organization:read")
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.organizations.getForUser(user.userId, id);
  }

  @Patch("organizations/:id")
  @RequirePermissions("organization:update")
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrganizationDto,
  ) {
    if (!dto.name) return this.organizations.getForUser(user.userId, id);
    return this.organizations.update(user, id, dto.name);
  }

  @Delete("organizations/:id")
  @RequirePermissions("organization:delete")
  @HttpCode(HttpStatus.OK)
  deactivate(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.organizations.deactivate(user, id);
  }

  @Post("organizations/:id/suspend")
  @RequirePermissions("organization:delete")
  @HttpCode(HttpStatus.OK)
  suspend(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: SuspendOrganizationDto) {
    return this.organizations.suspend(user, id, dto.reason);
  }

  @Post("organizations/:id/reactivate")
  @RequirePermissions("organization:update")
  @HttpCode(HttpStatus.OK)
  reactivate(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.organizations.reactivate(user, id);
  }

  @Get("organizations/:id/export")
  @RequirePermissions("organization:read")
  exportData(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.organizations.exportData(user, id);
  }

  @Post("organizations/:id/switch")
  @HttpCode(HttpStatus.OK)
  async switchOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) organizationId: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (isApiKeySessionId(user.sessionId)) {
      throw new UnauthorizedException(
        "Organization switching requires an interactive session",
      );
    }
    const outcome = await this.authService.switchOrganization(
      user.userId,
      organizationId,
      user.sessionId,
      {
        ipAddress: request.ip ?? request.socket.remoteAddress ?? "unknown",
        userAgent: request.header("user-agent") ?? "",
        deviceFingerprint: this.deviceFingerprint.generate(request),
      },
    );
    if (outcome.kind === "mfa_required") {
      return {
        mfaRequired: true,
        mfaToken: outcome.mfaToken,
        methods: outcome.methods,
      };
    }
    response.cookie(
      REFRESH_TOKEN_COOKIE_NAME,
      outcome.refreshToken,
      refreshTokenCookieOptions(
        Math.max(0, outcome.refreshTokenExpiresAt.getTime() - Date.now()),
        loadEnvironment().NODE_ENV === "production",
      ),
    );
    return outcome.loginResult;
  }

  @Get("organizations/:id/members")
  @RequirePermissions("membership:read")
  listMembers(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.organizations.listMembers(user, id);
  }

  @Post("organizations/:id/members/invite")
  @RequirePermissions("membership:invite")
  @HttpCode(HttpStatus.CREATED)
  invite(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: InviteMemberDto,
  ) {
    return this.organizations.inviteMember(user, id, dto.email, dto.role);
  }

  @Patch("organizations/:id/members/:userId")
  @RequirePermissions("membership:update")
  updateMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("userId", ParseUUIDPipe) memberId: string,
    @Body() dto: UpdateMembershipDto,
  ) {
    return this.organizations.updateMemberRole(user, id, memberId, dto.role);
  }

  @Delete("organizations/:id/members/:userId")
  @RequirePermissions("membership:remove")
  @HttpCode(HttpStatus.OK)
  removeMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("userId", ParseUUIDPipe) memberId: string,
  ) {
    return this.organizations.removeMember(user, id, memberId);
  }

  @Get("organizations/:id/api-keys")
  @RequirePermissions("api-key:manage")
  listApiKeys(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.organizations.listApiKeys(user, id);
  }

  @Post("organizations/:id/api-keys")
  @RequirePermissions("api-key:manage")
  @HttpCode(HttpStatus.CREATED)
  createApiKey(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CreateApiKeyDto,
  ) {
    return this.organizations.createApiKey(user, id, dto);
  }

  @Patch("organizations/:id/api-keys/:keyId")
  @RequirePermissions("api-key:manage")
  updateApiKey(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("keyId", ParseUUIDPipe) keyId: string,
    @Body() dto: UpdateOrganizationApiKeyDto,
  ) {
    return this.organizations.updateApiKey(user, id, keyId, dto);
  }

  @Delete("organizations/:id/api-keys/:keyId")
  @RequirePermissions("api-key:manage")
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeApiKey(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("keyId", ParseUUIDPipe) keyId: string,
  ): Promise<void> {
    await this.organizations.revokeApiKey(user, id, keyId);
  }

  @Post("invitations/accept")
  @HttpCode(HttpStatus.OK)
  acceptInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AcceptInvitationDto,
  ) {
    return this.organizations.acceptInvitation(user, dto.token);
  }
}
