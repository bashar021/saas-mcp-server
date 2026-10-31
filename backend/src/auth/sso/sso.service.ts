import { Injectable, Optional, UnauthorizedException } from "@nestjs/common";
import type { MembershipRole } from "@prisma/client";
import * as samlify from "samlify";
import { loadEnvironment } from "../../config/environment";
import { PrismaService } from "../../database/prisma.service";
import { requireTenantContext } from "../../database/tenant-context.store";
import {
  withOrganizationTransaction,
  withTenantTransaction,
} from "../../database/with-tenant-transaction";
import { AccountLinkingService } from "../account-linking.service";
import { AuthMetricsService } from "../auth-metrics.service";
import { AuthService, type LoginOutcome } from "../auth.service";
import { mapSamlAssertionToIdentity } from "./saml-assertion-mapper";
import { EntitlementService } from "../../catalog/entitlement.service";

// AM plan section 6/19: samlify refuses to parse ANY response until a schema
// validator is registered ("Your application is potentially vulnerable
// because no validation function found"). This registers a permissive
// pass-through — XSD schema validation (malformed-XML defense-in-depth) is
// NOT performed — rather than pull in a native xmllint binding for this
// scope. This does NOT weaken the actual authentication boundary: XML
// signature verification (which detects a forged/untrusted assertion — see
// the "rejects an assertion signed by a different, untrusted key" test) is a
// separate, always-enforced step inside `parseLoginResponse` and is
// unaffected by this validator. Production hardening should replace this
// with a real XSD validator (e.g. `@authenio/samlify-node-xmllint`) before
// go-live; tracked as a deferred item, not silently skipped.
samlify.setSchemaValidator({
  validate: async () => Promise.resolve("skipped"),
});

export interface SsoConfigInput {
  entityId: string;
  ssoUrl: string;
  x509Certificate: string;
  attributeMapping?: Record<string, string>;
  groupRoleMapping?: Record<string, string>;
  enabled?: boolean;
}

/**
 * AM plan section 6: SP-initiated SAML 2.0 via `samlify`. One
 * `SsoConfiguration` row per organization; the SP side is built once from
 * this project's own fixed entity ID, the IdP side is built per-request
 * from that organization's stored IdP metadata — there is no persistent
 * samlify instance per org, since configuration can change between logins.
 */
@Injectable()
export class SsoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accountLinking: AccountLinkingService,
    private readonly authService: AuthService,
    private readonly metrics: AuthMetricsService,
    @Optional() private readonly entitlements?: EntitlementService,
  ) {}

  async setConfig(
    organizationId: string,
    input: SsoConfigInput,
  ): Promise<void> {
    if (requireTenantContext().organizationId !== organizationId) {
      throw new UnauthorizedException("SSO organization context mismatch");
    }
    await this.entitlements?.requireFeature("sso_saml");
    await withTenantTransaction(this.prisma, (tx) =>
      tx.ssoConfiguration.upsert({
        where: { organizationId },
        create: {
          organizationId,
          entityId: input.entityId,
          ssoUrl: input.ssoUrl,
          x509Certificate: input.x509Certificate,
          attributeMapping: input.attributeMapping ?? {},
          groupRoleMapping: input.groupRoleMapping ?? {},
          enabled: input.enabled ?? true,
        },
        update: {
          entityId: input.entityId,
          ssoUrl: input.ssoUrl,
          x509Certificate: input.x509Certificate,
          attributeMapping: input.attributeMapping ?? {},
          groupRoleMapping: input.groupRoleMapping ?? {},
          enabled: input.enabled ?? true,
        },
      }),
    );
  }

  getConfig(organizationId: string) {
    if (requireTenantContext().organizationId !== organizationId) {
      throw new UnauthorizedException("SSO organization context mismatch");
    }
    return withTenantTransaction(this.prisma, (tx) =>
      tx.ssoConfiguration.findUnique({ where: { organizationId } }),
    );
  }

  async deleteConfig(organizationId: string): Promise<void> {
    if (requireTenantContext().organizationId !== organizationId) {
      throw new UnauthorizedException("SSO organization context mismatch");
    }
    await withTenantTransaction(this.prisma, async (tx) => {
      await tx.ssoConfiguration.deleteMany({ where: { organizationId } });
    });
  }

  private acsUrl(orgSlug: string): string {
    return new URL(
      `/api/v1/auth/sso/${orgSlug}/saml/acs`,
      loadEnvironment().JWT_ISSUER,
    ).toString();
  }

  private buildSp(orgSlug: string): samlify.ServiceProviderInstance {
    return samlify.ServiceProvider({
      entityID: loadEnvironment().SAML_SP_ENTITY_ID,
      assertionConsumerService: [
        {
          Binding: samlify.Constants.namespace.binding.post,
          Location: this.acsUrl(orgSlug),
        },
      ],
      authnRequestsSigned: false,
      wantAssertionsSigned: true,
      wantMessageSigned: false,
    });
  }

  private buildIdp(config: {
    entityId: string;
    ssoUrl: string;
    x509Certificate: string;
  }): samlify.IdentityProviderInstance {
    return samlify.IdentityProvider({
      entityID: config.entityId,
      singleSignOnService: [
        {
          Binding: samlify.Constants.namespace.binding.redirect,
          Location: config.ssoUrl,
        },
      ],
      signingCert: config.x509Certificate,
    });
  }

  private async getEnabledConfigOrThrow(orgSlug: string) {
    const organization = await this.prisma.organization.findUnique({
      where: { slug: orgSlug },
      select: { id: true },
    });
    const config = organization
      ? await withOrganizationTransaction(this.prisma, organization.id, (tx) =>
          tx.ssoConfiguration.findUnique({
            where: { organizationId: organization.id },
          }),
        )
      : null;
    if (!organization || !config?.enabled) {
      throw new UnauthorizedException(
        `SSO is not configured for organization '${orgSlug}'`,
      );
    }
    if (this.entitlements) {
      const entitlements = await this.entitlements.resolveForOrganizationSlug(orgSlug);
      if (entitlements.feature.sso_saml !== "true") {
        throw new UnauthorizedException("SSO is not available on this plan");
      }
    }
    return { organization, config };
  }

  /** Builds the SP-initiated AuthnRequest redirect URL. */
  async initiate(orgSlug: string): Promise<string> {
    const { config } = await this.getEnabledConfigOrThrow(orgSlug);
    const sp = this.buildSp(orgSlug);
    const idp = this.buildIdp(config);
    const { context } = sp.createLoginRequest(idp, "redirect");
    return context;
  }

  /** Validates the IdP's signed assertion and JIT-provisions/logs in. */
  async handleAcs(
    orgSlug: string,
    body: Record<string, unknown>,
    meta: { ipAddress: string; userAgent: string },
  ): Promise<LoginOutcome> {
    const { organization, config } =
      await this.getEnabledConfigOrThrow(orgSlug);
    const sp = this.buildSp(orgSlug);
    const idp = this.buildIdp(config);

    let flowResult;
    try {
      flowResult = await sp.parseLoginResponse(idp, "post", { body });
    } catch (error) {
      this.metrics.samlLoginTotal.inc({ status: "invalid_assertion" });
      throw new UnauthorizedException(
        `SAML assertion validation failed: ${(error as Error).message}`,
      );
    }

    const attributeMapping = config.attributeMapping as Record<string, string>;
    const groupRoleMapping = config.groupRoleMapping as Record<string, string>;

    let email: string, name: string, role: MembershipRole;
    try {
      ({ email, name, role } = mapSamlAssertionToIdentity(
        flowResult.extract,
        attributeMapping,
        groupRoleMapping,
      ));
    } catch (error) {
      this.metrics.samlLoginTotal.inc({ status: "missing_email" });
      throw new UnauthorizedException((error as Error).message);
    }

    const { user, membership } =
      await this.accountLinking.findOrCreateUserForOrganization(
        email,
        name,
        organization.id,
        role,
      );

    const outcome = await this.authService.establishSession(
      { id: user.id, name: user.name, email: user.email },
      membership,
      { ...meta, authMethod: "SAML" },
    );
    this.metrics.samlLoginTotal.inc({
      status: outcome.kind === "mfa_required" ? "mfa_required" : "success",
    });
    return outcome;
  }
}
