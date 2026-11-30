-- AlterTable
ALTER TABLE "LinkSyncState" ADD COLUMN     "lastCheckedAt" TIMESTAMP(3),
ADD COLUMN     "lastResult" JSONB,
ADD COLUMN     "lastSnapshotHash" VARCHAR(64);

-- AlterTable
ALTER TABLE "HumanApproval" ADD COLUMN     "codeRef" VARCHAR(80),
ADD COLUMN     "live" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "liveUntil" TIMESTAMP(3);

