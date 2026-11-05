import * as samlify from "samlify";
import selfsigned from "selfsigned";
import { createHash, randomBytes } from "node:crypto";
import { PrismaService } from "../src/database/prisma.service";
import { AccountLinkingService } from "../src/auth/account-linking.service";
import { AuthMetricsService } from "../src/auth/auth-metrics.service";
import { AuthService } from "../src/auth/auth.service";
import { SsoService } from "../src/auth/sso/sso.service";
import { MetricsService } from "../src/observability/metrics/metrics.service";
import { TokenService } from "../src/auth/token.service";
import { JwtVerificationService } from "../src/auth/jwt-verification.service";
import { SessionService } from "../src/session/session.service";

const SP_ENTITY_ID = "company-mcp-sp-test";
const IDP_ENTITY_ID = "https://mock-idp.example.com";

/**
 * authentication-methods-plan.md section 6: "build a real, self-signed test
 * IdP ... run the full AuthnRequest -> signed assertion -> validated login
 * cycle as a live integration test, with no real third-party SAML IdP
 * needed." This generates a real self-signed X.509 keypair (via
 * `selfsigned`, dev-only), builds a real `samlify.IdentityProvider` that
 * signs an assertion with it, and feeds the signed XML through
 * SsoService.handleAcs — the exact signature-verification/attribute-mapping/
 * JIT-provisioning code path a real IdP's response would hit.
 */
describe("SAML SSO against a real self-signed IdP", () => {
  let prisma: PrismaService;
  let ssoService: SsoService;
  let organizationId: string;
  let adminUserId: string;
  let samlEmail: string;
  let idp: ReturnType<typeof samlify.IdentityProvider>;
  let certPem: string;

  beforeAll(async () => {
    process.env.JWT_ISSUER = "http://localhost:4100/";
    process.env.SAML_SP_ENTITY_ID = SP_ENTITY_ID;

    const generated = selfsigned.generate(
      [{ name: "commonName", value: "mock-idp.example.com" }],
      { days: 1, keySize: 2048 },
    );
    certPem = generated.cert;

    prisma = new PrismaService();
    const organization = await prisma.organization.create({
      data: { name: "SAML Test Org", slug: `saml-test-${Date.now()}` },
    });
    organizationId = organization.id;
    samlEmail = `saml-user-${Date.now()}@example.com`;
    const adminEmail = `saml-admin-${Date.now()}@example.com`;
    const admin = await prisma.user.create({
      data: {
        email: adminEmail,
        normalizedEmail: adminEmail.toLowerCase(),
        name: "SAML Test Admin",
        status: "ACTIVE",
        emailVerified: true,
      },
    });
    adminUserId = admin.id;
    await prisma.membership.create({
      data: { userId: adminUserId, organizationId, role: "OWNER", status: "ACTIVE", joinedAt: new Date() },
    });

    const metricsService = new MetricsService();
    metricsService.onModuleInit();
    const authMetrics = new AuthMetricsService(metricsService);
    const jwtVerificationService = new JwtVerificationService();
    const tokenService = new TokenService(jwtVerificationService);
    await tokenService.onModuleInit();
    const sessionService = new SessionService(prisma);
    const authService = new AuthService(
      prisma,
      tokenService,
      undefined as never,
      sessionService,
      authMetrics,
    );
    const accountLinkingService = new AccountLinkingService(prisma);
    ssoService = new SsoService(
      prisma,
      accountLinkingService,
      authService,
      authMetrics,
    );

    // AM plan section 6: the group->role mapping and identity-resolution
    // logic itself (which group string maps to which role, name
    // composition, NameID fallback) is a pure function, extracted to
    // `mapSamlAssertionToIdentity` and unit-tested directly in
    // saml-assertion-mapper.spec.ts with full coverage (mapped role, default
    // MEMBER, first-match-wins, invalid role string, NameID fallback,
    // missing-email rejection). This live test instead proves what unit
    // tests can't: that a REAL signed assertion is correctly verified (or
    // rejected when forged) and its NameID-derived email correctly drives
    // JIT user/session provisioning end to end.
    await ssoService.setConfig(organizationId, {
      entityId: IDP_ENTITY_ID,
      ssoUrl: "https://mock-idp.example.com/sso",
      x509Certificate: certPem,
      attributeMapping: {},
      groupRoleMapping: {},
    });

    idp = samlify.IdentityProvider({
      entityID: IDP_ENTITY_ID,
      privateKey: generated.private,
      signingCert: certPem,
      singleSignOnService: [
        {
          Binding: samlify.Constants.namespace.binding.redirect,
          Location: "https://mock-idp.example.com/sso",
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.ssoConfiguration.deleteMany({ where: { organizationId } });
    await prisma.membership.deleteMany({
      where: { organizationId },
    });
    const users = await prisma.user.findMany({
      where: { memberships: { some: { organizationId } } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: users.map((u) => u.id) } },
    });
    await prisma.organization.delete({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  function buildSpForOrg(orgSlug: string) {
    return samlify.ServiceProvider({
      entityID: SP_ENTITY_ID,
      assertionConsumerService: [
        {
          Binding: samlify.Constants.namespace.binding.post,
          Location: `http://localhost:4100/api/v1/auth/sso/${orgSlug}/saml/acs`,
        },
      ],
      wantAssertionsSigned: true,
    });
  }

  it("builds a real AuthnRequest redirect URL", async () => {
    const organization = await prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
    });
    const redirectUrl = await ssoService.initiate(organization.slug);
    expect(redirectUrl).toContain("mock-idp.example.com/sso");
    expect(redirectUrl).toContain("SAMLRequest=");
  });

  it("validates a real signed assertion and joins an invited user", async () => {
    const organization = await prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
    });
    const sp = buildSpForOrg(organization.slug);

    const { context: samlResponseXml } = (await idp.createLoginResponse(
      sp,
      { extract: {} },
      "post",
      { email: samlEmail },
    )) as { context: string };
    await prisma.invitation.create({
      data: {
        email: samlEmail,
        normalizedEmail: samlEmail.toLowerCase(),
        organizationId,
        role: "MEMBER",
        invitedByUserId: adminUserId,
        tokenHash: createHash("sha256").update(randomBytes(32)).digest("hex"),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const outcome = await ssoService.handleAcs(
      organization.slug,
      { SAMLResponse: samlResponseXml },
      { ipAddress: "127.0.0.1", userAgent: "jest-integration-test" },
    );

    expect(outcome.kind).toBe("success");
    if (outcome.kind !== "success") throw new Error("expected success");
    expect(outcome.loginResult.user.email).toBe(samlEmail);
    // No group->role mapping is configured for this test (see
    // saml-assertion-mapper.spec.ts for that logic) — JIT provisioning
    // defaults to MEMBER.
    expect(outcome.loginResult.organization.role).toBe("MEMBER");

    const membership = await prisma.membership.findFirstOrThrow({
      where: {
        organizationId,
        user: { email: samlEmail },
      },
    });
    expect(membership.role).toBe("MEMBER");
  });

  it("rejects an assertion signed by a different, untrusted key", async () => {
    const organization = await prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
    });
    const sp = buildSpForOrg(organization.slug);

    const untrusted = selfsigned.generate(
      [{ name: "commonName", value: "attacker.example.com" }],
      { days: 1, keySize: 2048 },
    );
    const untrustedIdp = samlify.IdentityProvider({
      entityID: IDP_ENTITY_ID,
      privateKey: untrusted.private,
      signingCert: untrusted.cert,
      singleSignOnService: [
        {
          Binding: samlify.Constants.namespace.binding.redirect,
          Location: "https://mock-idp.example.com/sso",
        },
      ],
    });

    const { context: forgedXml } = (await untrustedIdp.createLoginResponse(
      sp,
      { extract: {} },
      "post",
      { email: "attacker@example.com" },
    )) as { context: string };

    await expect(
      ssoService.handleAcs(
        organization.slug,
        { SAMLResponse: forgedXml },
        { ipAddress: "127.0.0.1", userAgent: "jest-integration-test" },
      ),
    ).rejects.toThrow(/SAML assertion validation failed/);
  });
});
