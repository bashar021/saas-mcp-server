BEGIN;
SELECT set_config('mcp.breakglass_incident_id', :'incident_id', true);
SELECT set_config('mcp.breakglass_approved_by', :'approved_by', true);

DO $preflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname='pgaudit')
     OR current_setting('pgaudit.log',true) IS NULL
     OR NOT ('role'=ANY(regexp_split_to_array(current_setting('pgaudit.log'), '\s*,\s*'))) THEN
    RAISE EXCEPTION 'Break-glass deactivation requires pgAudit ROLE logging to be enabled';
  END IF;
END
$preflight$;

REVOKE mcp_breakglass FROM mcp_breakglass_login;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM mcp_breakglass;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM mcp_breakglass;
REVOKE USAGE ON SCHEMA public FROM mcp_breakglass;
SELECT format('COMMENT ON ROLE mcp_breakglass_login IS %L',
  format('revoked incident=%s approved_by=%s',current_setting('mcp.breakglass_incident_id'),current_setting('mcp.breakglass_approved_by'))) \gexec
COMMIT;

SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE usename='mcp_breakglass_login' AND pid<>pg_backend_pid();
