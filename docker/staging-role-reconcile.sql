-- Role/privilege grants deliberately run with audit logging enabled. The
-- password-bearing role attributes are set in staging-role-passwords.sql.
SELECT 'CREATE ROLE mcp_breakglass NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_breakglass') \gexec
ALTER ROLE mcp_breakglass NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS;

SELECT format('ALTER DATABASE %I OWNER TO mcp_migrator', current_database()) \gexec
ALTER SCHEMA public OWNER TO mcp_migrator;
SELECT format('GRANT CONNECT ON DATABASE %I TO mcp_app, mcp_reporting, mcp_breakglass_login', current_database()) \gexec
GRANT USAGE ON SCHEMA public TO mcp_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mcp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mcp_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mcp_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mcp_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mcp_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO mcp_app;

REVOKE ALL ON SCHEMA public FROM mcp_reporting, mcp_breakglass_login;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM mcp_reporting, mcp_breakglass_login, mcp_breakglass;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM mcp_reporting, mcp_breakglass_login, mcp_breakglass;
REVOKE ALL ON TABLE public."_prisma_migrations" FROM mcp_app;
DO $memberships$
DECLARE membership record;
BEGIN
  FOR membership IN
    SELECT granted.rolname AS granted_role, member.rolname AS member_role
    FROM pg_auth_members m
    JOIN pg_roles granted ON granted.oid=m.roleid
    JOIN pg_roles member ON member.oid=m.member
    WHERE (member.rolname='mcp_app' AND granted.rolname IN ('mcp_migrator','mcp_reporting','mcp_breakglass'))
       OR (member.rolname='mcp_reporting' AND granted.rolname IN ('mcp_migrator','mcp_app','mcp_breakglass'))
       OR (member.rolname='mcp_breakglass_login' AND granted.rolname IN ('mcp_migrator','mcp_app','mcp_reporting'))
  LOOP
    EXECUTE format('REVOKE %I FROM %I',membership.granted_role,membership.member_role);
  END LOOP;
END
$memberships$;
