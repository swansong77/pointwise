-- AlterTable: CreditCard affiliate override URL
ALTER TABLE "CreditCard" ADD COLUMN "affiliateUrl" TEXT;

-- AlterTable: CashbackSite PointWise Boost commission share fields
ALTER TABLE "CashbackSite"
  ADD COLUMN "affiliateUrlTemplate" TEXT,
  ADD COLUMN "boostShareBps" INTEGER NOT NULL DEFAULT 0;

-- CreateEnum
CREATE TYPE "ReferralStatus" AS ENUM ('PENDING', 'QUALIFIED', 'REWARDED');

-- CreateEnum
CREATE TYPE "BoostStatus" AS ENUM ('PENDING', 'CONFIRMED', 'PAID');

-- CreateTable
CREATE TABLE "BillingWebhookEvent" (
  "id" TEXT NOT NULL,
  "provider" VARCHAR(24) NOT NULL,
  "eventId" VARCHAR(120) NOT NULL,
  "eventType" VARCHAR(80) NOT NULL,
  "userId" TEXT,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "BillingWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralCode" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "code" VARCHAR(32) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ReferralCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Referral" (
  "id" TEXT NOT NULL,
  "referrerUserId" TEXT NOT NULL,
  "referredUserId" TEXT NOT NULL,
  "code" VARCHAR(32) NOT NULL,
  "status" "ReferralStatus" NOT NULL DEFAULT 'PENDING',
  "rewardDays" INTEGER NOT NULL DEFAULT 30,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "qualifiedAt" TIMESTAMP(3),
  "rewardedAt" TIMESTAMP(3),

  CONSTRAINT "Referral_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AffiliateClick" (
  "id" TEXT NOT NULL,
  "userId" TEXT,
  "kind" VARCHAR(16) NOT NULL,
  "targetSlug" VARCHAR(120) NOT NULL,
  "portalCode" VARCHAR(60),
  "subId" VARCHAR(64) NOT NULL,
  "sourcePage" VARCHAR(80) NOT NULL,
  "targetUrl" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AffiliateClick_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BoostEarning" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "siteId" TEXT NOT NULL,
  "clickId" TEXT,
  "subId" VARCHAR(64) NOT NULL,
  "grossCommissionCents" INTEGER NOT NULL,
  "userShareCents" INTEGER NOT NULL,
  "status" "BoostStatus" NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "confirmedAt" TIMESTAMP(3),

  CONSTRAINT "BoostEarning_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BillingWebhookEvent_eventId_key" ON "BillingWebhookEvent"("eventId");
CREATE INDEX "BillingWebhookEvent_provider_processedAt_idx" ON "BillingWebhookEvent"("provider", "processedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralCode_userId_key" ON "ReferralCode"("userId");
CREATE UNIQUE INDEX "ReferralCode_code_key" ON "ReferralCode"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Referral_referredUserId_key" ON "Referral"("referredUserId");
CREATE INDEX "Referral_referrerUserId_status_idx" ON "Referral"("referrerUserId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AffiliateClick_subId_key" ON "AffiliateClick"("subId");
CREATE INDEX "AffiliateClick_kind_targetSlug_createdAt_idx" ON "AffiliateClick"("kind", "targetSlug", "createdAt");
CREATE INDEX "AffiliateClick_userId_createdAt_idx" ON "AffiliateClick"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "BoostEarning_userId_status_idx" ON "BoostEarning"("userId", "status");
CREATE INDEX "BoostEarning_subId_idx" ON "BoostEarning"("subId");

-- AddForeignKey
ALTER TABLE "BoostEarning" ADD CONSTRAINT "BoostEarning_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "CashbackSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
