DO $verify$
DECLARE
  app_oid oid;
  migrator_oid oid;
  reporting_oid oid;
  breakglass_oid oid;
  breakglass_login_oid oid;
BEGIN
  SELECT oid INTO app_oid FROM pg_roles WHERE rolname='mcp_app';
  SELECT oid INTO migrator_oid FROM pg_roles WHERE rolname='mcp_migrator';
  SELECT oid INTO reporting_oid FROM pg_roles WHERE rolname='mcp_reporting';
  SELECT oid INTO breakglass_oid FROM pg_roles WHERE rolname='mcp_breakglass';
  SELECT oid INTO breakglass_login_oid FROM pg_roles WHERE rolname='mcp_breakglass_login';

  IF app_oid IS NULL OR migrator_oid IS NULL OR reporting_oid IS NULL
     OR breakglass_oid IS NULL OR breakglass_login_oid IS NULL THEN
    RAISE EXCEPTION 'B00.12 role missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE oid IN (app_oid,migrator_oid,reporting_oid,breakglass_login_oid)
             AND NOT rolcanlogin) THEN
    RAISE EXCEPTION 'Expected role login is NOLOGIN';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE oid IN (app_oid,migrator_oid,reporting_oid,breakglass_login_oid)
             AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)) THEN
    RAISE EXCEPTION 'Login role has prohibited privilege attributes';
  END IF;
  IF (SELECT rolcanlogin FROM pg_roles WHERE oid=breakglass_oid)
     OR NOT (SELECT rolbypassrls FROM pg_roles WHERE oid=breakglass_oid) THEN
    RAISE EXCEPTION 'Break-glass group must be NOLOGIN and BYPASSRLS';
  END IF;
  IF pg_has_role(app_oid,migrator_oid,'MEMBER')
     OR pg_has_role(app_oid,breakglass_oid,'MEMBER')
     OR pg_has_role(reporting_oid,migrator_oid,'MEMBER')
     OR pg_has_role(breakglass_login_oid,breakglass_oid,'MEMBER') THEN
    RAISE EXCEPTION 'Unexpected elevated role membership';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','S') AND c.relowner=app_oid
  ) THEN RAISE EXCEPTION 'Runtime owns a public table, partition or sequence'; END IF;
  IF (SELECT datdba FROM pg_database WHERE datname=current_database()) <> migrator_oid
     OR (SELECT nspowner FROM pg_namespace WHERE nspname='public') <> migrator_oid THEN
    RAISE EXCEPTION 'Database or public schema owner is not the migrator';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')
      AND c.relname <> '_prisma_migrations'
      AND pg_get_userbyid(c.relowner) <> 'mcp_migrator'
  ) THEN RAISE EXCEPTION 'Unexpected non-migrator table owner'; END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='_prisma_migrations'
      AND (has_table_privilege(app_oid,c.oid,'SELECT') OR has_table_privilege(app_oid,c.oid,'INSERT')
        OR has_table_privilege(app_oid,c.oid,'UPDATE') OR has_table_privilege(app_oid,c.oid,'DELETE')
        OR has_table_privilege(reporting_oid,c.oid,'SELECT') OR has_table_privilege(reporting_oid,c.oid,'INSERT')
        OR has_table_privilege(reporting_oid,c.oid,'UPDATE') OR has_table_privilege(reporting_oid,c.oid,'DELETE')
        OR has_table_privilege(breakglass_login_oid,c.oid,'SELECT') OR has_table_privilege(breakglass_login_oid,c.oid,'INSERT')
        OR has_table_privilege(breakglass_login_oid,c.oid,'UPDATE') OR has_table_privilege(breakglass_login_oid,c.oid,'DELETE')
        OR has_table_privilege(reporting_oid,c.oid,'TRUNCATE') OR has_table_privilege(reporting_oid,c.oid,'REFERENCES')
        OR has_table_privilege(reporting_oid,c.oid,'TRIGGER') OR has_table_privilege(breakglass_login_oid,c.oid,'TRUNCATE')
        OR has_table_privilege(breakglass_login_oid,c.oid,'REFERENCES') OR has_table_privilege(breakglass_login_oid,c.oid,'TRIGGER'))
  ) THEN RAISE EXCEPTION 'Non-migrator role has migration ledger access'; END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')
      AND c.relname <> '_prisma_migrations'
      AND (has_table_privilege(reporting_oid,c.oid,'SELECT') OR has_table_privilege(reporting_oid,c.oid,'INSERT')
        OR has_table_privilege(reporting_oid,c.oid,'UPDATE') OR has_table_privilege(reporting_oid,c.oid,'DELETE')
        OR has_table_privilege(breakglass_login_oid,c.oid,'SELECT') OR has_table_privilege(breakglass_login_oid,c.oid,'INSERT')
        OR has_table_privilege(breakglass_login_oid,c.oid,'UPDATE') OR has_table_privilege(breakglass_login_oid,c.oid,'DELETE')
        OR has_table_privilege(breakglass_oid,c.oid,'SELECT') OR has_table_privilege(breakglass_oid,c.oid,'INSERT')
        OR has_table_privilege(breakglass_oid,c.oid,'UPDATE') OR has_table_privilege(breakglass_oid,c.oid,'DELETE')
        OR has_table_privilege(reporting_oid,c.oid,'TRUNCATE') OR has_table_privilege(reporting_oid,c.oid,'REFERENCES')
        OR has_table_privilege(reporting_oid,c.oid,'TRIGGER') OR has_table_privilege(breakglass_login_oid,c.oid,'TRUNCATE')
        OR has_table_privilege(breakglass_login_oid,c.oid,'REFERENCES') OR has_table_privilege(breakglass_login_oid,c.oid,'TRIGGER')
        OR has_table_privilege(breakglass_oid,c.oid,'TRUNCATE') OR has_table_privilege(breakglass_oid,c.oid,'REFERENCES')
        OR has_table_privilege(breakglass_oid,c.oid,'TRIGGER'))
  ) THEN RAISE EXCEPTION 'Reporting or dormant break-glass has business-table access'; END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')
      AND c.relname <> '_prisma_migrations'
      AND NOT (has_table_privilege(app_oid,c.oid,'SELECT') AND has_table_privilege(app_oid,c.oid,'INSERT')
        AND has_table_privilege(app_oid,c.oid,'UPDATE') AND has_table_privilege(app_oid,c.oid,'DELETE'))
  ) THEN RAISE EXCEPTION 'Runtime DML grants do not cover all application tables'; END IF;
END
$verify$;
