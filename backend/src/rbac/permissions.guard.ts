import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { isApiKeySessionId } from "../auth/api-key/api-key.service";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { REQUIRED_PERMISSIONS } from "./require-permissions.decorator";
import { AuditService } from "../audit/audit.service";
import {
  hasRolePermission,
  isPermission,
  type Permission,
} from "./permissions";

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Permission[]>(
      REQUIRED_PERMISSIONS,
      [context.getHandler(), context.getClass()],
    );
    if (!required?.length) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const principal = request.user as AuthenticatedUser | undefined;
    if (!principal)
      throw new ForbiddenException("Authenticated principal required");

    const keyPermissions = isApiKeySessionId(principal.sessionId)
      ? new Set((principal.permissions ?? []).filter(isPermission))
      : undefined;
    const allowed = required.every(
      (permission) =>
        hasRolePermission(principal.role, permission) &&
        (!keyPermissions || keyPermissions.has(permission)),
    );
    if (!allowed) {
      const deniedPermission = required.find(
        (permission) =>
          !hasRolePermission(principal.role, permission) ||
          (keyPermissions !== undefined && !keyPermissions.has(permission)),
      );
      await this.audit?.recordForOrganization(principal.organizationId, {
        actorId: principal.userId,
        actorType: keyPermissions === undefined ? "user" : "api_key",
        eventType: "authorization.denied",
        category: "AUTHORIZATION",
        severity: "MEDIUM",
        outcome: "DENIED",
        resourceType: "route",
        resourceId: String(request.route?.path ?? request.path).slice(0, 128),
        requestId:
          typeof request.id === "string" ? request.id.slice(0, 128) : undefined,
        metadata: {
          permission: deniedPermission ?? required[0],
          decision: "deny",
        },
      });
      throw new ForbiddenException("Insufficient permission");
    }
    return true;
  }
}
