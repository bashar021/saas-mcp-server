import { Injectable } from "@nestjs/common";
import type { Counter, Gauge } from "prom-client";
import { MetricsService } from "../observability/metrics/metrics.service";

/**
 * AUTH plan section 25: auth-specific Prometheus metrics, registered on
 * observability-stack-plan.md's shared MetricsService registry (merged into
 * `/metrics` automatically — this service never creates its own Registry).
 */
@Injectable()
export class AuthMetricsService {
  readonly loginTotal: Counter<string>;
  readonly registrationTotal: Counter<string>;
  readonly tokenRefreshTotal: Counter<string>;
  readonly logoutTotal: Counter<string>;
  readonly securityEventTotal: Counter<string>;
  readonly activeSessionsGauge: Gauge<string>;
  readonly tokenIssuedTotal: Counter<string>;
  readonly sessionCreatedTotal: Counter<string>;
  readonly oauthLoginTotal: Counter<string>;
  readonly samlLoginTotal: Counter<string>;
  readonly apiKeyAuthTotal: Counter<string>;
  readonly magicLinkTotal: Counter<string>;
  readonly mfaVerificationTotal: Counter<string>;

  constructor(metrics: MetricsService) {
    this.loginTotal = metrics.createCounter({
      name: "auth_login_total",
      help: "Total login attempts",
      labelNames: ["status"],
    });
    this.registrationTotal = metrics.createCounter({
      name: "auth_registration_total",
      help: "Total registration attempts",
      labelNames: ["status"],
    });
    this.tokenRefreshTotal = metrics.createCounter({
      name: "auth_token_refresh_total",
      help: "Total refresh-token rotation attempts",
      labelNames: ["status"],
    });
    this.logoutTotal = metrics.createCounter({
      name: "auth_logout_total",
      help: "Total logout operations",
      labelNames: ["type"],
    });
    this.securityEventTotal = metrics.createCounter({
      name: "auth_security_event_total",
      help: "Security-relevant auth events (token reuse, lockouts)",
      labelNames: ["event"],
    });
    this.activeSessionsGauge = metrics.createGauge({
      name: "auth_active_sessions",
      help: "Current number of active (non-revoked, non-expired) sessions",
    });
    this.tokenIssuedTotal = metrics.createCounter({
      name: "auth_tokens_issued_total",
      help: "Access and refresh tokens issued by authentication flows",
      labelNames: ["type", "auth_method"],
    });
    this.sessionCreatedTotal = metrics.createCounter({
      name: "auth_sessions_created_total",
      help: "Interactive sessions created",
      labelNames: ["auth_method"],
    });
    // authentication-methods-plan.md section 25 (reusing this project's
    // established pattern of auth metrics living on this one registry).
    this.oauthLoginTotal = metrics.createCounter({
      name: "oauth_login_total",
      help: "Total OAuth login attempts",
      labelNames: ["provider", "status"],
    });
    this.samlLoginTotal = metrics.createCounter({
      name: "saml_login_total",
      help: "Total SAML SSO login attempts",
      labelNames: ["status"],
    });
    this.apiKeyAuthTotal = metrics.createCounter({
      name: "api_key_auth_total",
      help: "Total API key authentication attempts",
      labelNames: ["status"],
    });
    this.magicLinkTotal = metrics.createCounter({
      name: "magic_link_total",
      help: "Total magic-link requests/consumptions",
      labelNames: ["status"],
    });
    this.mfaVerificationTotal = metrics.createCounter({
      name: "mfa_verification_total",
      help: "Total MFA verification attempts",
      labelNames: ["method", "status"],
    });
  }
}
