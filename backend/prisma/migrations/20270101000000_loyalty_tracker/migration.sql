-- Loyalty Membership Tracker: travel credits, reserved certificates, lifetime status, cashback balances,
-- merchant/gas/entertainment programs and business partners (docs/loyalty-tracker-spreadsheet.md).
ALTER TYPE "CardholderRelationship" ADD VALUE 'BUSINESS_PARTNER';
ALTER TYPE "LoyaltyKind" ADD VALUE 'GAS';
ALTER TYPE "LoyaltyKind" ADD VALUE 'ENTERTAINMENT';
ALTER TYPE "LoyaltyKind" ADD VALUE 'MERCHANT';
ALTER TYPE "CertificateCategory" ADD VALUE 'TRAVEL_CREDIT';
ALTER TYPE "CertificateCategory" ADD VALUE 'OTHER';
ALTER TYPE "CertificateStatus" ADD VALUE 'RESERVED';

ALTER TABLE "LoyaltyAccount" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "LoyaltyCertificate" ADD COLUMN "valueCents" INTEGER;
ALTER TABLE "EliteStatus" ADD COLUMN "earnedAt" TIMESTAMP(3), ADD COLUMN "lifetime" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "UserCashbackAccount"
  ADD COLUMN "balanceCents" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pendingCents" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lifetimeCents" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ADD COLUMN "balanceUpdatedAt" TIMESTAMP(3),
  ADD COLUMN "balanceSource" "LoyaltySource" NOT NULL DEFAULT 'MANUAL';
