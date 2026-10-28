import { randomBytes } from "node:crypto";

/** Shared by AuthService.register and AccountLinkingService (OAuth/SAML/
 * magic-link self-registration) — one slug-generation rule, not three. */
export function generateOrgSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
  const suffix = randomBytes(4).toString("hex");
  return `${base || "org"}-${suffix}`;
}
