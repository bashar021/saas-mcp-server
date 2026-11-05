# Company authentication methods

## Supported methods

- Password accounts with email verification, recovery, lockout, and password history.
- OAuth identity linking for configured providers.
- SAML SSO with per-workspace configuration and verified assertions.
- Magic links for configured internal use.
- API keys for service integrations, scoped to explicit permissions.

All identity methods converge on the same User and Membership records. Authentication must result in an active company workspace membership before a workspace-scoped session is issued.

## Shared security controls

1. Normalize email consistently and avoid account-existence disclosures.
2. Verify provider signatures, issuer, audience, redirect/state, and email verification claims.
3. Require MFA for operators and honor verified MFA enrollment during login.
4. Issue short-lived access tokens and rotate/revoke refresh tokens on use or compromise.
5. Store only API-key hashes; display the raw key once and support revocation.
6. Audit identity linking, recovery, MFA, credential, and membership changes.

Employee enrollment is invite-only. An administrator creates the initial workspace and invites its first members; the invite token is required for password registration and is also required for first-time federated membership.
