import type { MembershipRole } from "@prisma/client";

export const PERMISSIONS = [
  "organization:read",
  "organization:update",
  "organization:delete",
  "membership:read",
  "membership:invite",
  "membership:update",
  "membership:remove",
  "api-key:manage",
  "sso:manage",
  "audit:read",
  "backend:manage",
  "tool:manage",
  "tool:publish",
  "tool:execute",
  "privacy:manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const OWNER = new Set<Permission>(PERMISSIONS);
const ADMIN = new Set<Permission>([
  "organization:read",
  "organization:update",
  "membership:read",
  "membership:invite",
  "membership:update",
  "membership:remove",
  "api-key:manage",
  "sso:manage",
  "audit:read",
  "backend:manage",
  "tool:manage",
  "tool:publish",
  "tool:execute",
  "privacy:manage",
]);
const MEMBER = new Set<Permission>(["organization:read", "tool:execute"]);
const VIEWER = new Set<Permission>(["organization:read"]);

const ROLE_PERMISSIONS: Record<MembershipRole, ReadonlySet<Permission>> = {
  OWNER,
  ADMIN,
  MEMBER,
  VIEWER,
};

export function hasRolePermission(
  role: MembershipRole,
  permission: Permission,
): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function rolePermissions(role: MembershipRole): readonly Permission[] {
  return [...(ROLE_PERMISSIONS[role] ?? [])];
}

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}
