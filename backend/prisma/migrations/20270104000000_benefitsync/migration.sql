-- BenefitSync: PointWise stops holding issuer credentials and signing in to issuers. Issuer automation now lives in
-- the separate BenefitSync service; PointWise keeps links (ids and status) and receives signed events.

ALTER TYPE "OfferConnectorKind" ADD VALUE 'BENEFITSYNC';
ALTER TYPE "OfferSource" ADD VALUE 'BENEFITSYNC';
ALTER TYPE "UsageSource" ADD VALUE 'BENEFITSYNC';

-- former server-side issuer sign-in accounts keep their offers and become manual until reconnected through BenefitSync
UPDATE "OfferAccount" SET "connectorKind" = 'MANUAL', "automationOptIn" = false, "syncHealth" = 'DISABLED',
  "lastError" = 'Issuer sign-ins moved to BenefitSync. Connect this account in Settings → Integrations.'
  WHERE "connectorKind" = 'ISSUER_LOGIN';

-- no stored issuer secrets remain
ALTER TABLE "OfferAccount" DROP COLUMN "credentialEnc",
DROP COLUMN "credentialRef",
DROP COLUMN "deviceTrustEnc",
DROP COLUMN "sessionEnc",
DROP COLUMN "sessionExpiresAt";

-- one receipt table for both sync services
ALTER TABLE "LoyaltySyncReceipt" RENAME TO "SyncReceipt";
ALTER TABLE "SyncReceipt" RENAME CONSTRAINT "LoyaltySyncReceipt_pkey" TO "SyncReceipt_pkey";
ALTER INDEX "LoyaltySyncReceipt_receivedAt_idx" RENAME TO "SyncReceipt_receivedAt_idx";
ALTER TABLE "SyncReceipt" ADD COLUMN "service" VARCHAR(20) NOT NULL DEFAULT 'loyaltysync';

CREATE TABLE "BenefitSyncLink" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "offerAccountId" TEXT,
    "remoteMemberId" VARCHAR(64) NOT NULL,
    "remoteLinkId" VARCHAR(64) NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "tier" VARCHAR(8) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING_CONSENT',
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notice" VARCHAR(300),
    "actionUrl" VARCHAR(600),
    "lastEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BenefitSyncLink_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "BenefitSyncCard" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "walletCardId" TEXT NOT NULL,
    "remoteCardId" VARCHAR(64) NOT NULL,
    "remoteMemberId" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BenefitSyncCard_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BenefitSyncLink_remoteMemberId_idx" ON "BenefitSyncLink"("remoteMemberId");
CREATE UNIQUE INDEX "BenefitSyncLink_userId_remoteLinkId_key" ON "BenefitSyncLink"("userId", "remoteLinkId");
CREATE UNIQUE INDEX "BenefitSyncCard_walletCardId_key" ON "BenefitSyncCard"("walletCardId");
CREATE INDEX "BenefitSyncCard_remoteCardId_idx" ON "BenefitSyncCard"("remoteCardId");
CREATE INDEX "BenefitSyncCard_userId_idx" ON "BenefitSyncCard"("userId");
ALTER TABLE "BenefitSyncLink" ADD CONSTRAINT "BenefitSyncLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
