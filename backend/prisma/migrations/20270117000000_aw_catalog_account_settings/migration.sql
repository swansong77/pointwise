-- CreateEnum
CREATE TYPE "ProgramOrigin" AS ENUM ('POINTWISE', 'AWARDWALLET');

-- CreateEnum
CREATE TYPE "CredentialMode" AS ENUM ('EXTENSION', 'SERVER_VAULT', 'EMAIL', 'MANUAL');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "LoyaltyKind" ADD VALUE 'TRAIN';
ALTER TYPE "LoyaltyKind" ADD VALUE 'CARD_REWARDS';
ALTER TYPE "LoyaltyKind" ADD VALUE 'SURVEY';
ALTER TYPE "LoyaltyKind" ADD VALUE 'PARKING';
ALTER TYPE "LoyaltyKind" ADD VALUE 'ACTIVITY';

-- AlterTable
ALTER TABLE "RewardCurrency" ADD COLUMN     "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "awCode" TEXT,
ADD COLUMN     "awId" INTEGER,
ADD COLUMN     "awValueAt" TIMESTAMP(3),
ADD COLUMN     "awValueCents" DECIMAL(6,3),
ADD COLUMN     "domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "popularity" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "LoyaltyProgram" ADD COLUMN     "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "awCode" TEXT,
ADD COLUMN     "awId" INTEGER,
ADD COLUMN     "awValueAt" TIMESTAMP(3),
ADD COLUMN     "awValueCents" DECIMAL(6,3),
ADD COLUMN     "corporate" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "displayName" TEXT,
ADD COLUMN     "domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "origin" "ProgramOrigin" NOT NULL DEFAULT 'POINTWISE',
ADD COLUMN     "popularity" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "shortName" TEXT,
ADD COLUMN     "syncModes" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "LoyaltyAccount" ADD COLUMN     "archived" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "autoLogin" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "backgroundUpdating" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "credentialMode" "CredentialMode" NOT NULL DEFAULT 'EXTENSION',
ADD COLUMN     "doNotExpire" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "dontUpdate" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "goalPoints" INTEGER,
ADD COLUMN     "watchExpectedPoints" INTEGER,
ADD COLUMN     "watchRequestedAt" TIMESTAMP(3),
ADD COLUMN     "watchSource" VARCHAR(80),
ADD COLUMN     "watchStartedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ProgramCredential" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "loginEnc" TEXT NOT NULL,
    "login2Enc" TEXT,
    "login3Enc" TEXT,
    "passwordEnc" TEXT NOT NULL,
    "loginMasked" VARCHAR(40) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProgramCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CredentialAudit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "actor" VARCHAR(40) NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CredentialAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProgramCredential_accountId_key" ON "ProgramCredential"("accountId");

-- CreateIndex
CREATE INDEX "ProgramCredential_userId_idx" ON "ProgramCredential"("userId");

-- CreateIndex
CREATE INDEX "CredentialAudit_userId_at_idx" ON "CredentialAudit"("userId", "at");

-- CreateIndex
CREATE INDEX "CredentialAudit_accountId_idx" ON "CredentialAudit"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "RewardCurrency_awId_key" ON "RewardCurrency"("awId");

-- CreateIndex
CREATE UNIQUE INDEX "RewardCurrency_awCode_key" ON "RewardCurrency"("awCode");

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyProgram_awId_key" ON "LoyaltyProgram"("awId");

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyProgram_awCode_key" ON "LoyaltyProgram"("awCode");

-- AddForeignKey
ALTER TABLE "ProgramCredential" ADD CONSTRAINT "ProgramCredential_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProgramCredential" ADD CONSTRAINT "ProgramCredential_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LoyaltyAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CredentialAudit" ADD CONSTRAINT "CredentialAudit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CredentialAudit" ADD CONSTRAINT "CredentialAudit_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "LoyaltyAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

