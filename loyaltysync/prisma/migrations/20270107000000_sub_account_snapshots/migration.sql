UPDATE "LoyaltyAccount" SET "balance" = 0 WHERE "balance" < 0;
UPDATE "LoyaltyAccount" SET "pendingBalance" = 0 WHERE "pendingBalance" < 0;

CREATE TABLE "SubAccountSnapshot" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "externalKey" VARCHAR(120) NOT NULL,
  "subType" VARCHAR(24) NOT NULL DEFAULT 'CARD',
  "label" VARCHAR(120) NOT NULL,
  "last4" VARCHAR(6),
  "balance" INTEGER NOT NULL DEFAULT 0,
  "pendingBalance" INTEGER,
  "status" VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  "observedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "SubAccountSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SubAccountSnapshot_accountId_externalKey_key" ON "SubAccountSnapshot"("accountId", "externalKey");
CREATE INDEX "SubAccountSnapshot_accountId_observedAt_idx" ON "SubAccountSnapshot"("accountId", "observedAt");

ALTER TABLE "SubAccountSnapshot" ADD CONSTRAINT "SubAccountSnapshot_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LoyaltyAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LoyaltyAccount" ADD CONSTRAINT "LoyaltyAccount_balance_nonneg_chk" CHECK ("balance" >= 0 AND ("pendingBalance" IS NULL OR "pendingBalance" >= 0));
ALTER TABLE "SubAccountSnapshot" ADD CONSTRAINT "SubAccountSnapshot_balance_nonneg_chk" CHECK ("balance" >= 0 AND ("pendingBalance" IS NULL OR "pendingBalance" >= 0));
