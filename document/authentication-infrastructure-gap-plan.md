# Company identity and authentication

## Scope

Authenticate company users and internal integrations for the MCP service. The implementation uses the shared User, Organization, Membership, Session, API key, MFA, and SSO configuration models already defined by the active Prisma schema.

## Implemented controls

- Password verification, email verification, reset, and rate-limited login.
- MFA with TOTP and WebAuthn, plus short-lived MFA challenges.
- Session and refresh-token rotation, revocation, and per-user session bounds.
- OAuth and SAML identity linking, API-key authentication, and role-based permissions.
- Audit events for identity and security actions.

## Review requirements

1. Require company-approved identity providers and keep provider secrets out of source control.
2. Ensure new identities join an authorized company workspace before receiving workspace-scoped access.
3. Keep MFA enforced for operator actions and protect recovery flows against account takeover.
4. Verify issuer, audience, signature, expiry, redirect URI, email verification, and state/nonce on federated flows.
5. Keep workspace membership selection bound to the authenticated user and audit role changes.

Employee accounts are invite-only. Password registration consumes a one-time workspace invitation; OAuth, magic-link, and SAML identity linking require an existing active membership or a valid invitation. SAML configuration is workspace-scoped.
