import type { MembershipRole } from "@prisma/client";

const VALID_ROLES: Exclude<MembershipRole, "OWNER">[] = [
  "ADMIN",
  "MEMBER",
  "VIEWER",
];

/** Minimal shape this function reads from samlify's `FlowResult.extract` —
 * defined locally since samlify's package root does not re-export the
 * `ExtractorResult` type (only the `Extractor` runtime namespace). */
export interface SamlExtractorResult {
  nameID?: string;
  attributes?: Record<string, string | string[]>;
}

export interface MappedSamlIdentity {
  email: string;
  name: string;
  role: MembershipRole;
}

/**
 * AM plan section 6 "JIT Provisioning": pure mapping from a validated SAML
 * assertion's extracted attributes to the identity/role this project
 * provisions. Kept separate from `SsoService.handleAcs` (which performs the
 * actual signature verification via `samlify`) so this string-matching logic
 * — which has no cryptographic content — can be unit-tested directly without
 * needing a live signed assertion for every case (missing email, group→role
 * mapping, default role, name composition).
 */
export function mapSamlAssertionToIdentity(
  extract: SamlExtractorResult,
  attributeMapping: Record<string, string>,
  groupRoleMapping: Record<string, string>,
): MappedSamlIdentity {
  const attributes = extract.attributes ?? {};

  const email =
    (attributeMapping.email &&
      firstValue(attributes[attributeMapping.email])) ||
    extract.nameID;
  if (!email) {
    throw new Error("SAML assertion did not provide an email address");
  }

  const firstName = attributeMapping.firstName
    ? firstValue(attributes[attributeMapping.firstName])
    : undefined;
  const lastName = attributeMapping.lastName
    ? firstValue(attributes[attributeMapping.lastName])
    : undefined;
  const name =
    [firstName, lastName].filter(Boolean).join(" ") ||
    email.split("@")[0] ||
    email;

  const groupsRaw = attributeMapping.groups
    ? attributes[attributeMapping.groups]
    : undefined;
  const groups = Array.isArray(groupsRaw)
    ? groupsRaw
    : groupsRaw
      ? [groupsRaw]
      : [];
  const mappedRole = groups
    .map((group) => groupRoleMapping[group])
    .find(
      (role): role is string =>
        Boolean(role) && VALID_ROLES.includes(role as Exclude<MembershipRole, "OWNER">),
    );
  const role = (mappedRole as MembershipRole | undefined) ?? "MEMBER";

  return { email, name, role };
}

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
