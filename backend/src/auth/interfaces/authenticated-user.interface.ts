import type { MembershipRole } from "@prisma/client";

/**
 * AUTH plan section 15 (Request User Extraction): the verified principal
 * attached to `request.user` by AuthGuard after JWT/API-key verification.
 * Every claim here comes from a signature-verified access token — never from
 * an unverified request body — so downstream modules (TOOL, BACK, AUDIT,
 * RBAC, TENANT) can trust these fields without re-checking them.
 */
export interface AuthenticatedUser {
  /** User UUID — JWT `sub` claim. */
  userId: string;
  /** Organization UUID the access token was issued for — JWT `org_id` claim. */
  organizationId: string;
  /** Role within that organization at token-issuance time — JWT `role` claim. */
  role: MembershipRole;
  /** Session UUID that issued this access token — JWT `sid` claim. */
  sessionId: string;
  /** User's email at token-issuance time — JWT `email` claim. */
  email: string;
  /** API-key principals receive the key's explicit grant set. JWT principals omit it. */
  permissions?: string[];
}
