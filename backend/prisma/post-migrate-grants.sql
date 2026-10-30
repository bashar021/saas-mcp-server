-- Reassert least privilege after each deploy migration. The runtime may use
-- application data tables, but never owns or modifies Prisma's ledger.
REVOKE ALL ON TABLE public."_prisma_migrations" FROM mcp_app;
REVOKE ALL ON TABLE public."_prisma_migrations" FROM mcp_reporting;
REVOKE ALL ON TABLE public."_prisma_migrations" FROM mcp_breakglass;
REVOKE ALL ON TABLE public."_prisma_migrations" FROM mcp_breakglass_login;
