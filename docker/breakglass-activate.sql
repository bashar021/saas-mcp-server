BEGIN;
SELECT set_config('mcp.breakglass_expires_at', :'expires_at', true);
SELECT set_config('mcp.breakglass_incident_id', :'incident_id', true);
SELECT set_config('mcp.breakglass_approved_by', :'approved_by', true);

DO $preflight$
DECLARE expires_at timestamptz := current_setting('mcp.breakglass_expires_at')::timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname='pgaudit')
     OR current_setting('pgaudit.log',true) IS NULL
     OR NOT ('role'=ANY(regexp_split_to_array(current_setting('pgaudit.log'), '\s*,\s*'))) THEN
    RAISE EXCEPTION 'Break-glass requires pgAudit ROLE logging to be enabled';
  END IF;
  IF expires_at <= now() OR expires_at > now()+interval '2 hours' THEN
    RAISE EXCEPTION 'Break-glass expiry must be within the next 2 hours';
  END IF;
END
$preflight$;

SELECT format('COMMENT ON ROLE mcp_breakglass_login IS %L',
  format('active incident=%s approved_by=%s',current_setting('mcp.breakglass_incident_id'),current_setting('mcp.breakglass_approved_by'))) \gexec
GRANT USAGE ON SCHEMA public TO mcp_breakglass;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mcp_breakglass;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mcp_breakglass;
REVOKE ALL ON TABLE public."_prisma_migrations" FROM mcp_breakglass;
GRANT mcp_breakglass TO mcp_breakglass_login;
ALTER ROLE mcp_breakglass_login VALID UNTIL :'expires_at';
COMMIT;
