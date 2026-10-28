-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "previous_refresh_token_hash" TEXT;

-- CreateIndex
CREATE INDEX "sessions_previous_refresh_token_hash_idx" ON "sessions"("previous_refresh_token_hash");
