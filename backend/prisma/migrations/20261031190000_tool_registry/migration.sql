CREATE TYPE "ToolStatus" AS ENUM ('DRAFT', 'ARCHIVED');
CREATE TYPE "PublicationStatus" AS ENUM ('ACTIVE', 'REPLACED', 'DISABLED');

CREATE TABLE "tools" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "backend_service_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "normalized_name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "status" "ToolStatus" NOT NULL DEFAULT 'DRAFT',
  "created_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "tools_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tools_organization_id_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "tools_organization_id_normalized_name_key" UNIQUE ("organization_id", "normalized_name"),
  CONSTRAINT "tools_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tools_organization_id_backend_service_id_fkey" FOREIGN KEY ("organization_id", "backend_service_id") REFERENCES "backend_services"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "tools_organization_id_status_updated_at_idx" ON "tools"("organization_id", "status", "updated_at");
CREATE INDEX "tools_organization_id_backend_service_id_idx" ON "tools"("organization_id", "backend_service_id");

CREATE TABLE "tool_versions" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "tool_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "input_schema" JSONB NOT NULL,
  "output_schema" JSONB NOT NULL,
  "request_mapping" JSONB NOT NULL,
  "response_mapping" JSONB NOT NULL,
  "privacy_policy_key" TEXT,
  "created_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tool_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tool_versions_version_positive" CHECK ("version" > 0),
  CONSTRAINT "tool_versions_organization_id_tool_id_fkey" FOREIGN KEY ("organization_id", "tool_id") REFERENCES "tools"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tool_versions_organization_id_tool_id_id_key" UNIQUE ("organization_id", "tool_id", "id"),
  CONSTRAINT "tool_versions_organization_id_tool_id_version_key" UNIQUE ("organization_id", "tool_id", "version")
);
CREATE INDEX "tool_versions_organization_id_tool_id_created_at_idx" ON "tool_versions"("organization_id", "tool_id", "created_at" DESC);

CREATE TABLE "tool_publications" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "tool_id" UUID NOT NULL,
  "version_id" UUID NOT NULL,
  "status" "PublicationStatus" NOT NULL DEFAULT 'ACTIVE',
  "execution_snapshot" JSONB NOT NULL,
  "published_by_user_id" UUID NOT NULL,
  "disabled_at" TIMESTAMPTZ,
  "disabled_reason" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tool_publications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tool_publications_organization_id_tool_id_fkey" FOREIGN KEY ("organization_id", "tool_id") REFERENCES "tools"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tool_publications_organization_id_tool_id_version_id_fkey" FOREIGN KEY ("organization_id", "tool_id", "version_id") REFERENCES "tool_versions"("organization_id", "tool_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "tool_publications_one_active_idx" ON "tool_publications"("organization_id", "tool_id") WHERE "status" = 'ACTIVE';
CREATE INDEX "tool_publications_organization_id_tool_id_status_created_at_idx" ON "tool_publications"("organization_id", "tool_id", "status", "created_at" DESC);

CREATE TABLE "tool_access_policies" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "tool_id" UUID NOT NULL,
  "role" "MembershipRole" NOT NULL,
  "can_execute" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "tool_access_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tool_access_policies_organization_id_tool_id_fkey" FOREIGN KEY ("organization_id", "tool_id") REFERENCES "tools"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "tool_access_policies_organization_id_tool_id_role_key" UNIQUE ("organization_id", "tool_id", "role")
);
CREATE INDEX "tool_access_policies_organization_id_tool_id_can_execute_idx" ON "tool_access_policies"("organization_id", "tool_id", "can_execute");

CREATE FUNCTION reject_tool_version_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'tool versions are immutable'; END; $$;
CREATE TRIGGER "tool_versions_immutable" BEFORE UPDATE OR DELETE ON "tool_versions"
FOR EACH ROW EXECUTE FUNCTION reject_tool_version_mutation();

CREATE FUNCTION protect_tool_publication_snapshot() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."organization_id", NEW."tool_id", NEW."version_id", NEW."execution_snapshot", NEW."published_by_user_id", NEW."created_at")
     IS DISTINCT FROM
     (OLD."organization_id", OLD."tool_id", OLD."version_id", OLD."execution_snapshot", OLD."published_by_user_id", OLD."created_at") THEN
    RAISE EXCEPTION 'tool publication snapshots are immutable';
  END IF;
  IF OLD."status" <> 'ACTIVE' OR NEW."status" NOT IN ('REPLACED', 'DISABLED') THEN
    RAISE EXCEPTION 'tool publication transition is invalid';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "tool_publications_snapshot_immutable" BEFORE UPDATE ON "tool_publications"
FOR EACH ROW EXECUTE FUNCTION protect_tool_publication_snapshot();
CREATE FUNCTION reject_tool_publication_delete() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'tool publication history is immutable'; END; $$;
CREATE TRIGGER "tool_publications_no_delete" BEFORE DELETE ON "tool_publications"
FOR EACH ROW EXECUTE FUNCTION reject_tool_publication_delete();

DO $$
DECLARE table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['tools', 'tool_versions', 'tool_publications', 'tool_access_policies'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (organization_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (organization_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      table_name || '_tenant_isolation', table_name
    );
  END LOOP;
END $$;
