-- CreateEnum
CREATE TYPE "SyncEngine" AS ENUM ('LOCAL', 'HEADLESS');

-- CreateEnum
CREATE TYPE "RunnerJobStatus" AS ENUM ('QUEUED', 'CLAIMED', 'DONE', 'FAILED', 'EXPIRED');

-- AlterTable
ALTER TABLE "ProviderPolicy" ADD COLUMN     "acceptedAt" TIMESTAMP(3),
ADD COLUMN     "acceptedBy" VARCHAR(120),
ADD COLUMN     "engine" "SyncEngine";

-- CreateTable
CREATE TABLE "Recipe" (
    "provider" VARCHAR(40) NOT NULL,
    "json" JSONB NOT NULL,
    "version" VARCHAR(64) NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Recipe_pkey" PRIMARY KEY ("provider")
);

-- CreateTable
CREATE TABLE "Runner" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "apiKeyId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "version" VARCHAR(20),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "Runner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RunnerPairCode" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hash" VARCHAR(64) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "RunnerPairCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RunnerJob" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "status" "RunnerJobStatus" NOT NULL DEFAULT 'QUEUED',
    "spec" JSONB NOT NULL,
    "result" JSONB,
    "runnerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "deadline" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RunnerJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Runner_apiKeyId_key" ON "Runner"("apiKeyId");

-- CreateIndex
CREATE INDEX "Runner_tenantId_idx" ON "Runner"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "RunnerPairCode_hash_key" ON "RunnerPairCode"("hash");

-- CreateIndex
CREATE INDEX "RunnerJob_tenantId_status_createdAt_idx" ON "RunnerJob"("tenantId", "status", "createdAt");

-- AddForeignKey
ALTER TABLE "RunnerJob" ADD CONSTRAINT "RunnerJob_runnerId_fkey" FOREIGN KEY ("runnerId") REFERENCES "Runner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

