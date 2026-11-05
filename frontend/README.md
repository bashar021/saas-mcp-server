# Company MCP Console

The React console is for operators of the company's internal MCP installation. It provides an overview of registered tools, backend connections, the operator's audit trail, and service health. Sign-in requires MFA and a server-provisioned operator account.

Start the console from this directory with `npm install` and `npm run dev`. Vite serves it at `http://127.0.0.1:5173`; the backend defaults to `http://127.0.0.1:4100`. Configure `CORS_ORIGINS` in `backend/.env` for the browser origin when needed.

The console uses the existing authenticated tool, backend, readiness, operator overview, and audit APIs. Detailed configuration operations remain available through the documented API at `/docs`.
