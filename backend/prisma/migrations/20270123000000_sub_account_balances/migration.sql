-- Repair any legacy corrupted negative point balances before enforcing constraints
UPDATE "LoyaltyAccount" SET "balance" = 0 WHERE "balance" < 0;
UPDATE "LoyaltyAccount" SET "pendingBalance" = 0 WHERE "pendingBalance" < 0;
UPDATE "LoyaltyAccount" SET "lifetimePoints" = 0 WHERE "lifetimePoints" < 0;

-- CreateEnum
CREATE TYPE "SubAccountType" AS ENUM ('CARD', 'SUB_POOL', 'SHARED_MEMBER', 'PROMO_BUCKET');

-- CreateEnum
CREATE TYPE "BalanceVerificationStatus" AS ENUM ('UNVERIFIED', 'MATCHED', 'MISMATCH', 'PARTIAL');

-- CreateEnum
CREATE TYPE "SubAccountStatus" AS ENUM ('ACTIVE', 'STALE', 'UNAVAILABLE', 'ARCHIVED');

-- AlterTable
ALTER TABLE "LoyaltyAccount"
  ADD COLUMN "reportedBalance" INTEGER,
  ADD COLUMN "calculatedBalance" INTEGER,
  ADD COLUMN "reconciliationDelta" INTEGER,
  ADD COLUMN "verificationStatus" "BalanceVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN "verifiedAt" TIMESTAMP(3),
  ADD COLUMN "sumChildren" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "LoyaltyObservation"
  ADD COLUMN "subAccountId" TEXT;

-- CreateTable
CREATE TABLE "SubAccountBalance" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "loyaltyAccountId" TEXT NOT NULL,
  "walletCardId" TEXT,
  "subType" "SubAccountType" NOT NULL DEFAULT 'CARD',
  "externalKey" VARCHAR(120) NOT NULL,
  "cardName" VARCHAR(120) NOT NULL,
  "last4" VARCHAR(5),
  "balance" INTEGER NOT NULL DEFAULT 0,
  "pendingBalance" INTEGER,
  "status" "SubAccountStatus" NOT NULL DEFAULT 'ACTIVE',
  "captureSource" "LoyaltyDataSource",
  "capturedAt" TIMESTAMP(3),
  "lastAttemptAt" TIMESTAMP(3),
  "lastError" VARCHAR(200),
  "verificationStatus" "BalanceVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
  "confidence" INTEGER NOT NULL DEFAULT 0,
  "evidenceHash" VARCHAR(64),
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "SubAccountBalance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SubAccountBalance_loyaltyAccountId_externalKey_key" ON "SubAccountBalance"("loyaltyAccountId", "externalKey");
CREATE INDEX "SubAccountBalance_userId_loyaltyAccountId_active_idx" ON "SubAccountBalance"("userId", "loyaltyAccountId", "active");
CREATE INDEX "SubAccountBalance_walletCardId_idx" ON "SubAccountBalance"("walletCardId");

-- AddForeignKey
ALTER TABLE "SubAccountBalance" ADD CONSTRAINT "SubAccountBalance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SubAccountBalance" ADD CONSTRAINT "SubAccountBalance_loyaltyAccountId_fkey" FOREIGN KEY ("loyaltyAccountId") REFERENCES "LoyaltyAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SubAccountBalance" ADD CONSTRAINT "SubAccountBalance_walletCardId_fkey" FOREIGN KEY ("walletCardId") REFERENCES "WalletCard"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "LoyaltyObservation" ADD CONSTRAINT "LoyaltyObservation_subAccountId_fkey" FOREIGN KEY ("subAccountId") REFERENCES "SubAccountBalance"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Non-negative balance constraints
ALTER TABLE "LoyaltyAccount" ADD CONSTRAINT "LoyaltyAccount_balance_nonneg_chk" CHECK ("balance" >= 0 AND "pendingBalance" >= 0 AND "lifetimePoints" >= 0);
ALTER TABLE "SubAccountBalance" ADD CONSTRAINT "SubAccountBalance_balance_nonneg_chk" CHECK ("balance" >= 0 AND ("pendingBalance" IS NULL OR "pendingBalance" >= 0));
