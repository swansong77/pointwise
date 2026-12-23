-- Purchases from an issuer's activity list were saved as cards ("Show more transaction detailsWAL-MART") and added to the
-- account's total. They leave the list and the sum; the rows stay, archived. Rows linked to a wallet card are never touched.
CREATE TEMP TABLE "_purchase_rows" ON COMMIT DROP AS
SELECT "id", "loyaltyAccountId"
FROM "SubAccountBalance"
WHERE "active" AND "subType" = 'CARD' AND "walletCardId" IS NULL
  AND (
    "cardName" ~* '(show|hide|view|see) (more|less|all)|transaction details|(recent|points?) (points? )?activity'
    OR "cardName" ~* '^(wal[- ]?mart|sam''?s club|costco( whse| wholesale)?|amazon(\.com)?|target|shell|exxon|chevron|starbucks)$'
  );

UPDATE "SubAccountBalance"
SET "active" = false, "status" = 'ARCHIVED', "lastError" = 'This was a purchase in the activity list, not a card.', "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" IN (SELECT "id" FROM "_purchase_rows");

-- only accounts whose balance is the sum of their cards
CREATE TEMP TABLE "_fixed_totals" ON COMMIT DROP AS
SELECT a."id", a."userId", a."balance" AS "before",
       COALESCE((SELECT SUM(GREATEST(s."balance", 0)) FROM "SubAccountBalance" s
                 WHERE s."loyaltyAccountId" = a."id" AND s."active" AND s."subType" = 'CARD' AND s."status" <> 'ARCHIVED'), 0)::int AS "after"
FROM "LoyaltyAccount" a
WHERE a."id" IN (SELECT "loyaltyAccountId" FROM "_purchase_rows")
  AND a."sumChildren" AND a."balance" = a."calculatedBalance"
  AND EXISTS (SELECT 1 FROM "SubAccountBalance" s WHERE s."loyaltyAccountId" = a."id" AND s."active" AND s."subType" = 'CARD');

UPDATE "LoyaltyAccount" a
SET "balance" = f."after", "calculatedBalance" = f."after",
    "reconciliationDelta" = CASE WHEN a."verificationStatus" = 'MISMATCH' AND a."reportedBalance" IS NOT NULL THEN f."after" - a."reportedBalance" ELSE a."reconciliationDelta" END
FROM "_fixed_totals" f
WHERE a."id" = f."id";

INSERT INTO "LoyaltyEvent" ("id", "userId", "accountId", "kind", "points", "balanceAfter", "occurredAt", "note")
SELECT gen_random_uuid()::text, "userId", "id", 'ADJUST', "after" - "before", "after", CURRENT_TIMESTAMP, 'Correction: purchases had been counted as cards'
FROM "_fixed_totals" WHERE "after" <> "before";

-- cards that are closed in the wallet but still on the issuer's page get their name and holder back
UPDATE "SubAccountBalance" sb
SET "walletCardId" = m."walletCardId", "cardProductName" = LEFT(m."product", 120), "cardName" = LEFT(m."product", 120), "accountHolderName" = COALESCE(sb."accountHolderName", LEFT(m."holder", 80))
FROM (
  SELECT s."id", MIN(wc."id") AS "walletCardId", MIN(cc."name") AS "product", MIN(p."nickname") AS "holder"
  FROM "SubAccountBalance" s
  JOIN "LoyaltyAccount" a ON a."id" = s."loyaltyAccountId"
  JOIN "Wallet" w ON w."userId" = s."userId"
  JOIN "WalletCard" wc ON wc."walletId" = w."id" AND wc."lastFour" = s."last4" AND wc."profileId" = a."profileId"
  JOIN "CreditCard" cc ON cc."id" = wc."cardId"
  LEFT JOIN "Profile" p ON p."id" = wc."profileId"
  WHERE s."active" AND s."subType" = 'CARD' AND s."walletCardId" IS NULL AND s."last4" IS NOT NULL
  GROUP BY s."id"
  HAVING COUNT(*) = 1
) m
WHERE sb."id" = m."id";
