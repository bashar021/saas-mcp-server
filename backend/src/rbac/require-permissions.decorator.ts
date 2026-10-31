import { SetMetadata } from "@nestjs/common";
import type { Permission } from "./permissions";

export const REQUIRED_PERMISSIONS = "required_permissions";

export function RequirePermissions(...permissions: Permission[]) {
  return SetMetadata(REQUIRED_PERMISSIONS, permissions);
}
