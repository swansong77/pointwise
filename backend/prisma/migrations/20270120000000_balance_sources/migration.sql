-- AlterTable
ALTER TABLE "LoyaltyAccount" ADD COLUMN     "emailUpdates" BOOLEAN NOT NULL DEFAULT true;


-- Keep what each member chose. "I type it in" meant no automatic changes, so e-mails stay off there; "Program e-mails"
-- becomes no live source with e-mails on. Everything else keeps e-mails on, as before (they applied to every account).
UPDATE "LoyaltyAccount" SET "emailUpdates" = false WHERE "credentialMode" = 'MANUAL';
UPDATE "LoyaltyAccount" SET "credentialMode" = 'MANUAL' WHERE "credentialMode" = 'EMAIL';
