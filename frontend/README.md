# MCP Platform Administrator Console

React, TypeScript, Vite, and Ant Design frontend for platform administrators. The client organization portal is a separate future application and is not part of this frontend.

## Run locally

```bash
cd mcp/frontend
npm install
npm run dev
```

Open `http://127.0.0.1:5173`. Vite proxies `/api/*` to `http://127.0.0.1:4100` by default. Copy `.env.example` to `.env.local` to change `VITE_API_PROXY_TARGET`, or set `VITE_MCP_API_URL` for a direct API URL.

## Access

Both `/` and `/admin` open the platform administrator sign-in. Access requires an account provisioned as a platform administrator by the backend and a verified MFA session. Organization membership does not grant platform access. The frontend verifies the session by calling the protected platform overview endpoint; the server remains the authorization authority. If the account has no verified MFA device, the console guides the signed-in user through TOTP enrollment, shows recovery codes once, and requires a fresh sign-in to establish an MFA-verified session. If the platform-admin flag is missing, the console explains that an authorized operator must provision it; frontend enrollment never grants platform-admin privileges.

Sign-in supports authenticator codes, recovery codes, and WebAuthn security keys when enabled for the account. Access tokens are held only in memory and renewed through the rotating HttpOnly refresh cookie. The browser never reads or stores the refresh token, and refresh requests include the API's double-submit CSRF token.

See [the administrator product brief and API delivery map](ADMIN-PORTAL-PLAN.md) for the full visibility/control roadmap and industry references.

## Console capabilities

- Platform overview counts, active plan distribution, and database readiness.
- Organization search, pagination, and read-only service footprint details.
- Per-organization privacy-request review and status updates following backend transition rules.
- Read-only product catalogue and entitlements.
- Recent audit events for the signed-in platform administrator.
- Operations health including database latency/pool visibility and Redis readiness.
- Planned administrator areas remain visible with explicit API requirements; unavailable actions are not simulated.
- Sign out through the backend session revocation endpoint.

## Service-based source layout

- `src/app/` — application entry and admin-only application shell.
- `src/auth/` — session provider, refresh lifecycle, sign-in and MFA state.
- `src/pages/` — administrator console screens.
- `src/services/` — HTTP/session transport and domain API clients (`authService`, `mfaService`, `platformAdminService`, `productCatalogService`, `operationsService`).
- `src/types/` — shared authentication and platform domain types.
- `src/styles/` — application styling.
