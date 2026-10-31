CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'ENQUEUED', 'COMPLETE', 'DEAD');
CREATE TYPE "JobReceiptStatus" AS ENUM ('PROCESSING', 'COMPLETE', 'FAILED');

CREATE TABLE "outbox_events" (
  "id" UUID NOT NULL,
  "organization_id" UUID,
  "actor_user_id" UUID,
  "event_type" TEXT NOT NULL,
  "schema_version" INTEGER NOT NULL DEFAULT 1,
  "payload" JSONB NOT NULL,
  "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "enqueued_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "last_error_code" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outbox_events_schema_version_check" CHECK ("schema_version" > 0),
  CONSTRAINT "outbox_events_attempts_check" CHECK ("attempts" >= 0)
);
CREATE INDEX "outbox_events_status_available_at_created_at_idx"
  ON "outbox_events"("status", "available_at", "created_at");
CREATE INDEX "outbox_events_organization_id_created_at_idx"
  ON "outbox_events"("organization_id", "created_at");

CREATE TABLE "job_receipts" (
  "id" UUID NOT NULL,
  "outbox_event_id" UUID NOT NULL,
  "consumer" TEXT NOT NULL,
  "status" "JobReceiptStatus" NOT NULL DEFAULT 'PROCESSING',
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "lease_expires_at" TIMESTAMP(3) NOT NULL,
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "job_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "job_receipts_attempts_check" CHECK ("attempts" > 0),
  CONSTRAINT "job_receipts_outbox_event_id_fkey" FOREIGN KEY ("outbox_event_id")
    REFERENCES "outbox_events"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "job_receipts_outbox_event_id_consumer_key" UNIQUE ("outbox_event_id", "consumer")
);
CREATE INDEX "job_receipts_status_lease_expires_at_idx"
  ON "job_receipts"("status", "lease_expires_at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_app') THEN
    RAISE EXCEPTION 'required runtime role mcp_app is missing';
  END IF;
  EXECUTE 'GRANT SELECT, INSERT, UPDATE ON "outbox_events", "job_receipts" TO "mcp_app"';
END $$;

-- The outbox is a service-owned queue ledger, not a tenant-accessible API
-- table. Runtime access is restricted to the backend DB identity; worker
-- tenant context is verified from canonical Organization/Membership records.
