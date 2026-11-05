# Company account and workspace settings

## Current scope

The settings API provides:

- User profile: name, avatar, timezone, locale, bio, and phone number.
- Notification preferences for security, team, tools, webhook, and maintenance events.
- Workspace name, slug, logo, and versioned JSON settings.
- Workspace security policy, including session timeout and MFA requirements.

Routes are under `/api/v1/me/profile`, `/api/v1/me/notifications`, and `/api/v1/organization-settings`. Workspace writes require the relevant organization permission and use optimistic `expectedVersion` checks.

## Security boundaries

- Do not store credentials, tokens, or secret values in general settings JSON.
- Enforce security settings in authentication and request guards; a saved preference alone is not enforcement.
- Audit security-sensitive changes.
- Keep per-user profile and notification settings separate from shared workspace settings.
