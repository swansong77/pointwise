-- AlterTable
ALTER TABLE "LoyaltySyncLink" ADD COLUMN     "lastCheckedAt" TIMESTAMP(3),
ADD COLUMN     "lastResultAt" TIMESTAMP(3),
ADD COLUMN     "lastSnapshotHash" VARCHAR(64);

-- AlterTable
ALTER TABLE "BenefitSyncLink" ADD COLUMN     "lastCheckedAt" TIMESTAMP(3),
ADD COLUMN     "lastResultAt" TIMESTAMP(3),
ADD COLUMN     "lastSnapshotHash" VARCHAR(64);

-- CreateTable
CREATE TABLE "SyncPrompt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "service" VARCHAR(20) NOT NULL,
    "linkId" TEXT NOT NULL,
    "remoteApprovalId" VARCHAR(64) NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "prompt" VARCHAR(300) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncPrompt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SyncPrompt_userId_status_expiresAt_idx" ON "SyncPrompt"("userId", "status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "SyncPrompt_service_remoteApprovalId_key" ON "SyncPrompt"("service", "remoteApprovalId");

-- AddForeignKey
ALTER TABLE "SyncPrompt" ADD CONSTRAINT "SyncPrompt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
