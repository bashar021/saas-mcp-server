CREATE TYPE "audit_category" AS ENUM (
  'AUTH', 'ORGANIZATION', 'MEMBERSHIP', 'AUTHORIZATION', 'API_KEY',
  'BACKEND', 'TOOL', 'PRIVACY', 'SYSTEM'
);
CREATE TYPE "audit_severity" AS ENUM ('INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
CREATE TYPE "audit_outcome" AS ENUM ('SUCCESS', 'FAILURE', 'DENIED');

CREATE TABLE "audit_events" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "actor_id" UUID,
  "actor_type" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "category" "audit_category" NOT NULL,
  "severity" "audit_severity" NOT NULL DEFAULT 'INFO',
  "outcome" "audit_outcome" NOT NULL DEFAULT 'SUCCESS',
  "resource_type" TEXT,
  "resource_id" TEXT,
  "request_id" TEXT,
  "correlation_id" TEXT,
  "duration_ms" INTEGER,
  "upstream_code" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_events_duration_nonnegative" CHECK ("duration_ms" IS NULL OR "duration_ms" >= 0)
);

CREATE INDEX "audit_events_organization_id_created_at_idx"
  ON "audit_events" ("organization_id", "created_at" DESC);
CREATE INDEX "audit_events_organization_id_event_type_created_at_idx"
  ON "audit_events" ("organization_id", "event_type", "created_at" DESC);
CREATE INDEX "audit_events_actor_id_created_at_idx"
  ON "audit_events" ("actor_id", "created_at" DESC);
CREATE INDEX "audit_events_request_id_idx" ON "audit_events" ("request_id");

CREATE FUNCTION reject_audit_event_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events are append-only';
END;
$$;
CREATE TRIGGER "audit_events_immutable"
  BEFORE UPDATE OR DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION reject_audit_event_mutation();

ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "audit_events_tenant_isolation"
  ON "audit_events" FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
