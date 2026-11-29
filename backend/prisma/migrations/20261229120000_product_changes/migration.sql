-- Product changes on a card account (upgrade / downgrade, same account), and when each benefit was the account's.
ALTER TABLE "UserBenefit" ADD COLUMN "activeFrom" TIMESTAMP(3);
ALTER TABLE "UserBenefit" ADD COLUMN "activeUntil" TIMESTAMP(3);

CREATE TABLE "ProductChange" (
  "id" TEXT NOT NULL,
  "walletCardId" TEXT NOT NULL,
  "fromCardId" TEXT NOT NULL,
  "toCardId" TEXT NOT NULL,
  "changedOn" TIMESTAMP(3) NOT NULL,
  "recordedAs" TEXT NOT NULL DEFAULT 'CHANGE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductChange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProductChange_walletCardId_idx" ON "ProductChange"("walletCardId");
ALTER TABLE "ProductChange" ADD CONSTRAINT "ProductChange_walletCardId_fkey" FOREIGN KEY ("walletCardId") REFERENCES "WalletCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductChange" ADD CONSTRAINT "ProductChange_fromCardId_fkey" FOREIGN KEY ("fromCardId") REFERENCES "CreditCard"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductChange" ADD CONSTRAINT "ProductChange_toCardId_fkey" FOREIGN KEY ("toCardId") REFERENCES "CreditCard"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
