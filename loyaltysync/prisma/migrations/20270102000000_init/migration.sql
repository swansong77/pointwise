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
CREATE TYPE "ProgramKind" AS ENUM ('AIRLINE', 'HOTEL', 'BANK', 'CASHBACK', 'MERCHANT', 'GAS', 'DINING', 'ENTERTAINMENT', 'CAR_RENTAL', 'OTHER');

-- CreateEnum
CREATE TYPE "CertificateCategory" AS ENUM ('FREE_NIGHT', 'COMPANION', 'UPGRADE', 'TRAVEL_CREDIT', 'ECREDIT', 'TRAVEL_BANK', 'OTHER');

-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('OK', 'PARTIAL', 'FAILED', 'THROTTLED', 'NEEDS_APPROVAL', 'SKIPPED');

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
CREATE TABLE "LoyaltyAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "programType" "ProgramKind" NOT NULL,
    "accountLast4" VARCHAR(6),
    "accountNumberEnc" TEXT,
    "statusLevel" VARCHAR(60),
    "balance" INTEGER NOT NULL DEFAULT 0,
    "pendingBalance" INTEGER,
    "estimatedValueCents" INTEGER,
    "expiresAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "lastTier" "SyncTier",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoyaltyAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BalanceSnapshot" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "balance" INTEGER NOT NULL,
    "pending" INTEGER,
    "tier" "SyncTier" NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BalanceSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatusSnapshot" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "level" VARCHAR(60) NOT NULL,
    "validThrough" TIMESTAMP(3),
    "progress" INTEGER,
    "required" INTEGER,
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StatusSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Certificate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "externalKey" VARCHAR(120) NOT NULL,
    "category" "CertificateCategory" NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "valueCents" INTEGER,
    "pointCap" INTEGER,
    "expiresAt" TIMESTAMP(3),
    "used" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Certificate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashbackAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "balanceCents" INTEGER NOT NULL DEFAULT 0,
    "pendingCents" INTEGER NOT NULL DEFAULT 0,
    "lifetimeCents" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CashbackAccount_pkey" PRIMARY KEY ("id")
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
CREATE INDEX "LoyaltyAccount_tenantId_idx" ON "LoyaltyAccount"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyAccount_memberId_provider_key" ON "LoyaltyAccount"("memberId", "provider");

-- CreateIndex
CREATE INDEX "BalanceSnapshot_accountId_observedAt_idx" ON "BalanceSnapshot"("accountId", "observedAt");

-- CreateIndex
CREATE INDEX "StatusSnapshot_accountId_observedAt_idx" ON "StatusSnapshot"("accountId", "observedAt");

-- CreateIndex
CREATE INDEX "Certificate_tenantId_expiresAt_idx" ON "Certificate"("tenantId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Certificate_accountId_externalKey_key" ON "Certificate"("accountId", "externalKey");

-- CreateIndex
CREATE INDEX "CashbackAccount_tenantId_idx" ON "CashbackAccount"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "CashbackAccount_memberId_provider_key" ON "CashbackAccount"("memberId", "provider");

-- CreateIndex
CREATE INDEX "SyncRun_linkId_startedAt_idx" ON "SyncRun"("linkId", "startedAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_deliveredAt_nextAttemptAt_idx" ON "OutboxEvent"("deliveredAt", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_tenantId_dedupeKey_key" ON "OutboxEvent"("tenantId", "dedupeKey");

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
ALTER TABLE "LoyaltyAccount" ADD CONSTRAINT "LoyaltyAccount_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BalanceSnapshot" ADD CONSTRAINT "BalanceSnapshot_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LoyaltyAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatusSnapshot" ADD CONSTRAINT "StatusSnapshot_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LoyaltyAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Certificate" ADD CONSTRAINT "Certificate_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LoyaltyAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyncRun" ADD CONSTRAINT "SyncRun_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ProviderLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

