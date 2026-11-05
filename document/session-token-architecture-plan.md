# Session and token lifecycle

## Token model

- Short-lived signed access tokens identify user, workspace, role, and session.
- Opaque refresh tokens are stored hashed and delivered in a secure HttpOnly cookie.
- API keys are stored as hashes and limited by explicit scopes and lifecycle controls.

## Lifecycle controls

1. Rotate refresh tokens on use and detect reuse; revoke the token family on compromise.
2. Revoke sessions on logout, password reset, user suspension, membership removal, or workspace deactivation as appropriate.
3. Enforce configurable per-user active-session bounds and expire stale sessions.
4. Require MFA for operator actions and step-up verification for sensitive credential changes.
5. Keep access tokens in memory in the console; do not place them in local storage or URLs.

## Workspace binding

Every session is bound to an active membership. Switching workspaces issues a new token for the selected membership and revokes or rotates the prior session according to policy. Resource authorization still checks workspace scope on every request.
