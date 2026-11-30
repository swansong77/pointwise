-- LoyaltySync: links to the separate sync service and processed webhook events
CREATE TABLE "LoyaltySyncLink" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "loyaltyAccountId" TEXT,
    "remoteMemberId" VARCHAR(64) NOT NULL,
    "remoteLinkId" VARCHAR(64) NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "tier" VARCHAR(8) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING_CONSENT',
    "notice" VARCHAR(300),
    "actionUrl" VARCHAR(600),
    "lastEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LoyaltySyncLink_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "LoyaltySyncReceipt" (
    "eventId" VARCHAR(64) NOT NULL,
    "userId" TEXT,
    "type" VARCHAR(40) NOT NULL,
    "outcome" VARCHAR(40) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LoyaltySyncReceipt_pkey" PRIMARY KEY ("eventId")
);
CREATE UNIQUE INDEX "LoyaltySyncLink_userId_remoteLinkId_key" ON "LoyaltySyncLink"("userId", "remoteLinkId");
CREATE INDEX "LoyaltySyncLink_remoteMemberId_idx" ON "LoyaltySyncLink"("remoteMemberId");
CREATE INDEX "LoyaltySyncReceipt_receivedAt_idx" ON "LoyaltySyncReceipt"("receivedAt");
ALTER TABLE "LoyaltySyncLink" ADD CONSTRAINT "LoyaltySyncLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
