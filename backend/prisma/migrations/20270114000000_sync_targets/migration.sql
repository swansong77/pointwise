-- CreateTable
CREATE TABLE "SyncTarget" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "profileId" TEXT,
    "kind" VARCHAR(16) NOT NULL,
    "key" VARCHAR(80) NOT NULL,
    "label" VARCHAR(120) NOT NULL,
    "lastSyncedAt" TIMESTAMP(3),
    "lastSource" VARCHAR(12),
    "nextSyncAt" TIMESTAMP(3),
    "status" VARCHAR(12) NOT NULL DEFAULT 'DUE',
    "channel" VARCHAR(14) NOT NULL,
    "actionKind" VARCHAR(18),
    "actionText" VARCHAR(300),
    "actionUrl" VARCHAR(600),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMP(3),
    "lastError" VARCHAR(300),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SyncTarget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SyncTarget_userId_key_key" ON "SyncTarget"("userId", "key");
CREATE INDEX "SyncTarget_status_nextSyncAt_idx" ON "SyncTarget"("status", "nextSyncAt");

-- AddForeignKey
ALTER TABLE "SyncTarget" ADD CONSTRAINT "SyncTarget_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
