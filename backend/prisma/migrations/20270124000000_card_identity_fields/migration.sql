-- OPP-CHASE-UR-002: Separate card product identity, optional nickname, account holder name, and provider account ID on SubAccountBalance
ALTER TABLE "SubAccountBalance"
  ADD COLUMN IF NOT EXISTS "providerAccountId" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "cardProductName" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "cardNickname" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "accountHolderName" VARCHAR(80);

CREATE INDEX IF NOT EXISTS "SubAccountBalance_userId_providerAccountId_idx"
  ON "SubAccountBalance"("userId", "providerAccountId");

-- Historical repair step 1: attach unlinked card SubAccountBalance rows whose last4 uniquely matches an active WalletCard for the same user
WITH unique_wallet_by_last4 AS (
  SELECT w."userId" AS "userId",
         wc."id" AS "walletCardId",
         wc."lastFour" AS "last4"
  FROM "WalletCard" wc
  JOIN "Wallet" w ON w."id" = wc."walletId"
  WHERE wc."status" <> 'CLOSED' AND wc."lastFour" IS NOT NULL
  GROUP BY w."userId", wc."lastFour", wc."id"
),
single_matches AS (
  SELECT "userId", "last4", MIN("walletCardId") AS "walletCardId"
  FROM unique_wallet_by_last4
  GROUP BY "userId", "last4"
  HAVING COUNT(*) = 1
)
UPDATE "SubAccountBalance" sb
SET "walletCardId" = sm."walletCardId"
FROM single_matches sm
WHERE sb."walletCardId" IS NULL
  AND sb."userId" = sm."userId"
  AND sb."last4" = sm."last4";

-- Historical repair step 2: backfill separated product, nickname, holder, and display names from authoritative CreditCard & Profile records
UPDATE "SubAccountBalance" sb
SET "cardProductName" = LEFT(cc."name", 120),
    "cardNickname" = LEFT(NULLIF(BTRIM(wc."nickname"), ''), 80),
    "accountHolderName" = LEFT(NULLIF(BTRIM(p."nickname"), ''), 80),
    "cardName" = LEFT(COALESCE(NULLIF(BTRIM(wc."nickname"), ''), cc."name"), 120)
FROM "WalletCard" wc
JOIN "CreditCard" cc ON cc."id" = wc."cardId"
LEFT JOIN "Profile" p ON p."id" = wc."profileId"
WHERE sb."walletCardId" = wc."id";

-- Historical repair step 3: flag remaining unlinked rows whose stored cardName looks like a merchant/transaction/holder string
UPDATE "SubAccountBalance"
SET "status" = 'STALE',
    "lastError" = 'Suspect card identity: link card in Wallet or recapture.'
WHERE "walletCardId" IS NULL
  AND "subType" = 'CARD'
  AND (
    "cardName" ~* '(wal[-\s]?mart|sam''?s\s*club|costco|amazon|target|shell|exxon|chevron|starbucks|purchase|merchant)'
    OR BTRIM("cardName") ~ '^[A-Z]{2,20}$'
  );
