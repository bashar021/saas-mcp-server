-- SSO configuration is the only current tenant data-plane table with an
-- independently safe public bootstrap path: resolve Organization by public
-- slug, then load this row inside a transaction-local tenant context.
-- Auth/session/API-key/MFA tables remain excluded until B20.5 bootstrap
-- controls are implemented and verified.

ALTER TABLE "sso_configurations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sso_configurations" FORCE ROW LEVEL SECURITY;

CREATE POLICY "sso_configurations_tenant_isolation"
ON "sso_configurations"
FOR ALL
USING (
  "organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid
)
WITH CHECK (
  "organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid
);
