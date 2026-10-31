import { Global, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthController } from "./auth.controller";
import { AuthMetricsService } from "./auth-metrics.service";
import { AuthRateLimitGuard } from "./auth-rate-limit.guard";
import { AuthService } from "./auth.service";
import { DeviceFingerprintService } from "./device-fingerprint.service";
import { JwksController } from "./jwks.controller";
import { JwtVerificationService } from "./jwt-verification.service";
import { PasswordService } from "./password.service";
import { AuthGuard } from "./auth.guard";
import { TokenService } from "./token.service";
import { SessionService } from "../session/session.service";
import { SessionController } from "../session/session.controller";
import { SessionCleanupService } from "../session/session-cleanup.service";
import { AccountLinkingService } from "./account-linking.service";
import { ApiKeyController } from "./api-key/api-key.controller";
import { ApiKeyService } from "./api-key/api-key.service";
import { MagicLinkController } from "./magic-link/magic-link.controller";
import { MagicLinkService } from "./magic-link/magic-link.service";
import { EncryptionService } from "./mfa/encryption.service";
import { MfaController } from "./mfa/mfa.controller";
import { MfaTotpService } from "./mfa/mfa-totp.service";
import { MfaWebauthnService } from "./mfa/mfa-webauthn.service";
import { MfaService } from "./mfa/mfa.service";
import { RecoveryCodesService } from "./mfa/recovery-codes.service";
import { OAuthController } from "./oauth/oauth.controller";
import { OAuthService } from "./oauth/oauth.service";
import { OAuthStateService } from "./oauth/oauth-state.service";
import { GitHubOAuthProvider } from "./oauth/providers/github.provider";
import { GoogleOAuthProvider } from "./oauth/providers/google.provider";
import { SsoController } from "./sso/sso.controller";
import { SsoService } from "./sso/sso.service";
import { EmailModule } from "../email/email.module";
import { IpSecurityModule } from "../ip-security/ip-security.module";
import { AuditModule } from "../audit/audit.module";

/**
 * AUTH plan section 22. `@Global` so `JwtVerificationService` is injectable
 * anywhere (AuthGuard is registered here as the global APP_GUARD, but
 * other modules may want to verify a token outside the HTTP request cycle —
 * e.g. an SSE connection authenticated via query parameter, per the plan's
 * section 16 MCP-endpoint note, once MCPRT exists). Simplified from the
 * plan's sketch of separate `UsersModule`/`SessionModule` — there is no
 * profile-management surface yet (that is the SETTINGS module), so
 * `PasswordService` and `SessionService` are providers here directly rather
 * than in their own near-empty wrapper modules. AM plan section 15 is
 * simplified the same way: OAuth/SAML/magic-link/MFA each got their own flat
 * folder under `auth/`, not the plan's sketch of a dozen near-empty
 * sub-modules, following the precedent AUTH already set.
 */
@Global()
@Module({
  imports: [EmailModule, IpSecurityModule, AuditModule],
  controllers: [
    AuthController,
    JwksController,
    ApiKeyController,
    MagicLinkController,
    OAuthController,
    SsoController,
    MfaController,
    SessionController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    JwtVerificationService,
    TokenService,
    AuthService,
    PasswordService,
    SessionService,
    SessionCleanupService,
    DeviceFingerprintService,
    AuthMetricsService,
    AuthRateLimitGuard,
    AccountLinkingService,
    ApiKeyService,
    MagicLinkService,
    EncryptionService,
    MfaTotpService,
    MfaWebauthnService,
    RecoveryCodesService,
    MfaService,
    OAuthStateService,
    GoogleOAuthProvider,
    GitHubOAuthProvider,
    OAuthService,
    SsoService,
  ],
  exports: [
    JwtVerificationService,
    TokenService,
    AuthService,
    DeviceFingerprintService,
    ApiKeyService,
    EmailModule,
  ],
})
export class AuthModule {}
