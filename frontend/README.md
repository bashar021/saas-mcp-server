# MCP SaaS Frontend

React + TypeScript + Vite + Ant Design frontend for the MT organization-management slice.

## Run locally

```bash
cd mcp/frontend
npm install
npm run dev
```

Open `http://127.0.0.1:5173`. Vite proxies `/api/*` to `http://127.0.0.1:4100` by default. Copy `.env.example` to `.env.local` to change `VITE_API_PROXY_TARGET`, or set `VITE_MCP_API_URL` when using a direct API URL.

## Included

- Login, registration, email verification, password-reset, and TOTP/recovery-code MFA screens.
- In-memory access-token handling with HttpOnly refresh-cookie renewal and the API's double-submit CSRF flow.
- Organization list/create/switch/rename/deactivate UI.
- Member list, invitations, role changes, and removal controls gated by organization role.
- Organization API-key list/create/edit/revoke controls; a newly created secret is displayed once and can be copied.

The backend's email verification and password-reset delivery is still a stub because the EMAIL/JOBS modules are not implemented. The current backend emits those one-time tokens in its logs; treat them as secrets, keep logs access-controlled, and do not use the stub in production. Invitation tokens are shown once to an authorized manager for secure manual delivery and also require a production email-delivery path before production use.
