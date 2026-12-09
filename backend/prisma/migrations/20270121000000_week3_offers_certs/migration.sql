-- AlterTable: OfferSnapshotItem.terms for raw fine-print capture from extension/API
ALTER TABLE "OfferSnapshotItem" ADD COLUMN "terms" VARCHAR(600);

-- AlterTable: LoyaltyCertificate linkage to minted UserBenefit certificate periods and WalletCard
ALTER TABLE "LoyaltyCertificate"
  ADD COLUMN "userBenefitId" TEXT,
  ADD COLUMN "periodKey" VARCHAR(32),
  ADD COLUMN "walletCardId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyCertificate_userBenefitId_periodKey_key" ON "LoyaltyCertificate"("userBenefitId", "periodKey");

-- CreateIndex
CREATE INDEX "LoyaltyCertificate_userId_walletCardId_idx" ON "LoyaltyCertificate"("userId", "walletCardId");
