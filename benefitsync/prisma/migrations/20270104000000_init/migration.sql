-- CreateEnum
CREATE TYPE "Relationship" AS ENUM ('SELF', 'SPOUSE', 'CHILD', 'PARENT', 'BUSINESS_PARTNER', 'OTHER');

-- CreateEnum
CREATE TYPE "SyncTier" AS ENUM ('API', 'EMAIL', 'AGENT');

-- CreateEnum
CREATE TYPE "FrequencyTier" AS ENUM ('HIGH', 'MEDIUM', 'LOW');

-- CreateEnum
CREATE TYPE "RiskClass" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "LinkStatus" AS ENUM ('PENDING_CONSENT', 'ACTIVE', 'NEEDS_ATTENTION', 'PAUSED', 'DISABLED', 'REVOKED');

-- CreateEnum
CREATE TYPE "ApprovalKind" AS ENUM ('CAPTCHA', 'MFA', 'CONSENT', 'RESUME');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('OPEN', 'COMPLETED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('OK', 'PARTIAL', 'FAILED', 'THROTTLED', 'NEEDS_APPROVAL', 'SKIPPED');

-- CreateEnum
CREATE TYPE "BenefitSchedule" AS ENUM ('MONTHLY', 'QUARTERLY', 'SEMIANNUAL', 'ANNUAL', 'CARDMEMBER_YEAR', 'ONE_TIME');

-- CreateEnum
CREATE TYPE "InstanceStatus" AS ENUM ('AVAILABLE', 'PARTIAL', 'USED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "EnrollmentState" AS ENUM ('NOT_REQUIRED', 'REQUIRED', 'ENROLLED');

-- CreateEnum
CREATE TYPE "OfferProgram" AS ENUM ('AMEX_OFFERS', 'CHASE_OFFERS', 'CITI_MERCHANT_OFFERS', 'BANKAMERIDEALS', 'CAPITAL_ONE_OFFERS', 'WELLS_FARGO_DEALS', 'OTHER');

-- CreateEnum
CREATE TYPE "OfferState" AS ENUM ('AVAILABLE', 'ADDED', 'USED', 'EXPIRED', 'REMOVED');

-- CreateEnum
CREATE TYPE "EnrollmentRequestStatus" AS ENUM ('PENDING', 'DONE', 'FAILED', 'REFUSED', 'SKIPPED', 'EXPIRED');

-- CreateTable
CREATE TABLE "Tenant" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "webhookUrl" VARCHAR(500),
    "webhookSecretEnc" TEXT,
    "dataKeyEnc" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "prefix" VARCHAR(16) NOT NULL,
    "hash" VARCHAR(64) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "scopes" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "actor" VARCHAR(80) NOT NULL,
    "action" VARCHAR(32) NOT NULL,
    "provider" VARCHAR(40),
    "linkId" TEXT,
    "outcome" VARCHAR(32) NOT NULL,
    "durationMs" INTEGER,
    "detail" JSONB,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VaultSecret" (
    "id" VARCHAR(80) NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sealed" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VaultSecret_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Household" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "externalRef" VARCHAR(120) NOT NULL,
    "ownerMemberId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Household_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Member" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "displayName" VARCHAR(80) NOT NULL,
    "relationship" "Relationship" NOT NULL DEFAULT 'SELF',
    "externalRef" VARCHAR(120),
    "upcomingTravelAt" TIMESTAMP(3),
    "lastActiveAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderPolicy" (
    "id" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "tier" "SyncTier" NOT NULL,
    "frequency" "FrequencyTier" NOT NULL,
    "termsReviewed" BOOLEAN NOT NULL DEFAULT false,
    "termsNote" VARCHAR(500),
    "riskOverride" "RiskClass",
    "caps" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "tier" "SyncTier" NOT NULL,
    "username" VARCHAR(200),
    "vaultRefs" JSONB NOT NULL DEFAULT '{}',
    "consentAt" TIMESTAMP(3),
    "consentText" VARCHAR(500),
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "LinkStatus" NOT NULL DEFAULT 'PENDING_CONSENT',
    "lastSyncAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinkSyncState" (
    "linkId" TEXT NOT NULL,
    "nextRunAt" TIMESTAMP(3) NOT NULL,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "backoffUntil" TIMESTAMP(3),
    "disabledReason" VARCHAR(200),
    "tierOverride" "FrequencyTier",
    "tierOverrideUntil" TIMESTAMP(3),
    "hintFields" TEXT[],
    "activityScore" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LinkSyncState_pkey" PRIMARY KEY ("linkId")
);

-- CreateTable
CREATE TABLE "HumanApproval" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "kind" "ApprovalKind" NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'OPEN',
    "prompt" VARCHAR(300) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "HumanApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderHealthDaily" (
    "id" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "tier" "SyncTier" NOT NULL,
    "day" DATE NOT NULL,
    "syncs" INTEGER NOT NULL DEFAULT 0,
    "successes" INTEGER NOT NULL DEFAULT 0,
    "logins" INTEGER NOT NULL DEFAULT 0,
    "loginFailures" INTEGER NOT NULL DEFAULT 0,
    "captchas" INTEGER NOT NULL DEFAULT 0,
    "mfas" INTEGER NOT NULL DEFAULT 0,
    "throttles" INTEGER NOT NULL DEFAULT 0,
    "sessionExpiries" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProviderHealthDaily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinkCounter" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "bucket" VARCHAR(16) NOT NULL,
    "syncs" INTEGER NOT NULL DEFAULT 0,
    "loginFailures" INTEGER NOT NULL DEFAULT 0,
    "captchas" INTEGER NOT NULL DEFAULT 0,
    "mfas" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "LinkCounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "trigger" VARCHAR(16) NOT NULL,
    "status" "RunStatus" NOT NULL,
    "decision" VARCHAR(200),
    "records" INTEGER NOT NULL DEFAULT 0,
    "observations" INTEGER NOT NULL DEFAULT 0,
    "error" VARCHAR(500),
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "SyncRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "type" VARCHAR(40) NOT NULL,
    "dedupeKey" VARCHAR(160) NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    "lastError" VARCHAR(300),

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BenefitDefinition" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "issuer" VARCHAR(40) NOT NULL,
    "product" VARCHAR(60) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "category" VARCHAR(40) NOT NULL,
    "valueCents" INTEGER NOT NULL,
    "schedule" "BenefitSchedule" NOT NULL,
    "overrides" JSONB,
    "enrollmentRequired" BOOLEAN NOT NULL DEFAULT false,
    "terms" VARCHAR(500),
    "merchants" TEXT[],
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "source" VARCHAR(300),

    CONSTRAINT "BenefitDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CardAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "issuer" VARCHAR(40) NOT NULL,
    "product" VARCHAR(60) NOT NULL,
    "externalKey" VARCHAR(120) NOT NULL,
    "last4" VARCHAR(5),
    "anniversary" DATE,
    "linkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CardAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BenefitInstance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "cardId" TEXT NOT NULL,
    "definitionId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "valueCents" INTEGER NOT NULL,
    "usedCents" INTEGER NOT NULL DEFAULT 0,
    "status" "InstanceStatus" NOT NULL DEFAULT 'AVAILABLE',
    "enrollment" "EnrollmentState" NOT NULL DEFAULT 'NOT_REQUIRED',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BenefitInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BenefitUsageEvent" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "source" VARCHAR(8) NOT NULL,
    "reliability" INTEGER NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "evidenceHash" VARCHAR(64) NOT NULL,
    "note" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BenefitUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MerchantOffer" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "cardId" TEXT NOT NULL,
    "program" "OfferProgram" NOT NULL,
    "externalKey" VARCHAR(120) NOT NULL,
    "merchant" VARCHAR(120) NOT NULL,
    "title" VARCHAR(240) NOT NULL,
    "spendCents" INTEGER,
    "rewardCents" INTEGER,
    "percentBp" INTEGER,
    "capCents" INTEGER,
    "expiresAt" TIMESTAMP(3),
    "state" "OfferState" NOT NULL DEFAULT 'AVAILABLE',
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MerchantOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OfferEnrollmentRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "approvedBy" VARCHAR(120) NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL,
    "approvalText" VARCHAR(300) NOT NULL,
    "status" "EnrollmentRequestStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "result" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "OfferEnrollmentRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_prefix_key" ON "ApiKey"("prefix");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_hash_key" ON "ApiKey"("hash");

-- CreateIndex
CREATE INDEX "AuditLog_tenantId_at_idx" ON "AuditLog"("tenantId", "at");

-- CreateIndex
CREATE INDEX "AuditLog_linkId_at_idx" ON "AuditLog"("linkId", "at");

-- CreateIndex
CREATE INDEX "AuditLog_provider_action_at_idx" ON "AuditLog"("provider", "action", "at");

-- CreateIndex
CREATE INDEX "VaultSecret_tenantId_idx" ON "VaultSecret"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Household_tenantId_externalRef_key" ON "Household"("tenantId", "externalRef");

-- CreateIndex
CREATE INDEX "Member_tenantId_householdId_idx" ON "Member"("tenantId", "householdId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderPolicy_provider_tier_key" ON "ProviderPolicy"("provider", "tier");

-- CreateIndex
CREATE INDEX "ProviderLink_tenantId_status_idx" ON "ProviderLink"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderLink_memberId_provider_tier_key" ON "ProviderLink"("memberId", "provider", "tier");

-- CreateIndex
CREATE INDEX "LinkSyncState_nextRunAt_idx" ON "LinkSyncState"("nextRunAt");

-- CreateIndex
CREATE INDEX "HumanApproval_tenantId_status_idx" ON "HumanApproval"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderHealthDaily_provider_tier_day_key" ON "ProviderHealthDaily"("provider", "tier", "day");

-- CreateIndex
CREATE UNIQUE INDEX "LinkCounter_linkId_bucket_key" ON "LinkCounter"("linkId", "bucket");

-- CreateIndex
CREATE INDEX "SyncRun_linkId_startedAt_idx" ON "SyncRun"("linkId", "startedAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_deliveredAt_nextAttemptAt_idx" ON "OutboxEvent"("deliveredAt", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_tenantId_dedupeKey_key" ON "OutboxEvent"("tenantId", "dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "BenefitDefinition_code_key" ON "BenefitDefinition"("code");

-- CreateIndex
CREATE INDEX "CardAccount_tenantId_idx" ON "CardAccount"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "CardAccount_memberId_externalKey_key" ON "CardAccount"("memberId", "externalKey");

-- CreateIndex
CREATE INDEX "BenefitInstance_tenantId_periodEnd_idx" ON "BenefitInstance"("tenantId", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "BenefitInstance_cardId_definitionId_periodStart_key" ON "BenefitInstance"("cardId", "definitionId", "periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "BenefitUsageEvent_instanceId_evidenceHash_key" ON "BenefitUsageEvent"("instanceId", "evidenceHash");

-- CreateIndex
CREATE INDEX "MerchantOffer_tenantId_state_idx" ON "MerchantOffer"("tenantId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantOffer_cardId_externalKey_key" ON "MerchantOffer"("cardId", "externalKey");

-- CreateIndex
CREATE INDEX "OfferEnrollmentRequest_tenantId_status_idx" ON "OfferEnrollmentRequest"("tenantId", "status");

-- AddForeignKey
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Household" ADD CONSTRAINT "Household_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Member" ADD CONSTRAINT "Member_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderLink" ADD CONSTRAINT "ProviderLink_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinkSyncState" ADD CONSTRAINT "LinkSyncState_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ProviderLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HumanApproval" ADD CONSTRAINT "HumanApproval_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ProviderLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyncRun" ADD CONSTRAINT "SyncRun_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ProviderLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CardAccount" ADD CONSTRAINT "CardAccount_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BenefitInstance" ADD CONSTRAINT "BenefitInstance_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "CardAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BenefitInstance" ADD CONSTRAINT "BenefitInstance_definitionId_fkey" FOREIGN KEY ("definitionId") REFERENCES "BenefitDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BenefitUsageEvent" ADD CONSTRAINT "BenefitUsageEvent_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "BenefitInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantOffer" ADD CONSTRAINT "MerchantOffer_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "CardAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferEnrollmentRequest" ADD CONSTRAINT "OfferEnrollmentRequest_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "MerchantOffer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

