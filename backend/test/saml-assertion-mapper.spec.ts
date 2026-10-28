import {
  mapSamlAssertionToIdentity,
  type SamlExtractorResult,
} from "../src/auth/sso/saml-assertion-mapper";

const ATTRIBUTE_MAPPING = {
  email: "email",
  firstName: "firstName",
  lastName: "lastName",
  groups: "groups",
};

/**
 * authentication-methods-plan.md section 6 "JIT Provisioning": the
 * group-role mapping and identity-resolution logic extracted from
 * `SsoService.handleAcs`, unit-tested directly — the signature-verification
 * path it runs behind is separately live-tested in
 * saml-sso.integration.spec.ts against a real signed assertion.
 */
describe("mapSamlAssertionToIdentity", () => {
  it("maps a mapped group to its configured role", () => {
    const extract = {
      nameID: "user@example.com",
      attributes: {
        email: "user@example.com",
        firstName: "Ada",
        lastName: "Lovelace",
        groups: "saml-admins",
      },
    } as unknown as SamlExtractorResult;

    const result = mapSamlAssertionToIdentity(extract, ATTRIBUTE_MAPPING, {
      "saml-admins": "ADMIN",
    });
    expect(result).toEqual({
      email: "user@example.com",
      name: "Ada Lovelace",
      role: "ADMIN",
    });
  });

  it("defaults to MEMBER when no group matches the mapping", () => {
    const extract = {
      nameID: "user@example.com",
      attributes: { groups: "some-other-group" },
    } as unknown as SamlExtractorResult;

    const result = mapSamlAssertionToIdentity(extract, ATTRIBUTE_MAPPING, {
      "saml-admins": "ADMIN",
    });
    expect(result.role).toBe("MEMBER");
  });

  it("picks the first matching role when multiple groups are present", () => {
    const extract = {
      nameID: "user@example.com",
      attributes: { groups: ["unmapped-group", "saml-viewers"] },
    } as unknown as SamlExtractorResult;

    const result = mapSamlAssertionToIdentity(extract, ATTRIBUTE_MAPPING, {
      "saml-viewers": "VIEWER",
    });
    expect(result.role).toBe("VIEWER");
  });

  it("ignores a mapped role string that isn't a valid MembershipRole", () => {
    const extract = {
      nameID: "user@example.com",
      attributes: { groups: "saml-admins" },
    } as unknown as SamlExtractorResult;

    const result = mapSamlAssertionToIdentity(extract, ATTRIBUTE_MAPPING, {
      "saml-admins": "SUPERADMIN", // not a real MembershipRole
    });
    expect(result.role).toBe("MEMBER");
  });

  it("falls back to the NameID when no email attribute is mapped", () => {
    const extract = {
      nameID: "fallback@example.com",
      attributes: {},
    } as unknown as SamlExtractorResult;

    const result = mapSamlAssertionToIdentity(extract, ATTRIBUTE_MAPPING, {});
    expect(result.email).toBe("fallback@example.com");
    expect(result.name).toBe("fallback"); // derived from email local-part
  });

  it("throws when neither an email attribute nor a NameID is present", () => {
    const extract = { attributes: {} } as unknown as SamlExtractorResult;
    expect(() =>
      mapSamlAssertionToIdentity(extract, ATTRIBUTE_MAPPING, {}),
    ).toThrow(/did not provide an email address/);
  });
});
