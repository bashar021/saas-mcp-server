CREATE TYPE "BackendServiceStatus" AS ENUM ('ACTIVE', 'DISABLED');
CREATE TYPE "BackendAuthMode" AS ENUM ('NONE', 'BEARER_REF', 'API_KEY_REF');

CREATE TABLE "backend_services" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "base_url" TEXT NOT NULL,
  "allowed_hosts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "auth_mode" "BackendAuthMode" NOT NULL DEFAULT 'NONE',
  "credential_ref" TEXT,
  "status" "BackendServiceStatus" NOT NULL DEFAULT 'ACTIVE',
  "timeout_ms" INTEGER NOT NULL DEFAULT 10000,
  "max_request_bytes" INTEGER NOT NULL DEFAULT 1048576,
  "max_response_bytes" INTEGER NOT NULL DEFAULT 2097152,
  "created_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "backend_services_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "backend_services_limits_check" CHECK (
    "timeout_ms" BETWEEN 100 AND 30000 AND
    "max_request_bytes" BETWEEN 1 AND 1048576 AND
    "max_response_bytes" BETWEEN 1 AND 2097152
  ),
  CONSTRAINT "backend_services_credential_ref_check" CHECK (
    ("auth_mode" = 'NONE' AND "credential_ref" IS NULL) OR
    ("auth_mode" <> 'NONE' AND "credential_ref" IS NOT NULL)
  ),
  CONSTRAINT "backend_services_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "backend_services_organization_id_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "backend_services_organization_id_slug_key" UNIQUE ("organization_id", "slug")
);
CREATE INDEX "backend_services_organization_id_status_idx"
  ON "backend_services"("organization_id", "status");

ALTER TABLE "backend_services" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "backend_services" FORCE ROW LEVEL SECURITY;
CREATE POLICY "backend_services_tenant_isolation"
  ON "backend_services" FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
