-- CreateEnum
CREATE TYPE "ItineraryKind" AS ENUM ('FLIGHT', 'HOTEL', 'CAR', 'TRAIN', 'CRUISE', 'OTHER');

-- CreateEnum
CREATE TYPE "ItinerarySource" AS ENUM ('MANUAL', 'EMAIL');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'LOYALTY_WATCH';

-- AlterTable
ALTER TABLE "LoyaltyAccount" ADD COLUMN     "expiryPolicyMonths" INTEGER,
ADD COLUMN     "expiryPolicyType" "ExpirationPolicyType",
ADD COLUMN     "watchBaseline" INTEGER;

-- CreateTable
CREATE TABLE "Itinerary" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "profileId" TEXT,
    "kind" "ItineraryKind" NOT NULL,
    "provider" VARCHAR(80) NOT NULL,
    "programCode" VARCHAR(40),
    "title" VARCHAR(160) NOT NULL,
    "confirmationLast4" VARCHAR(4),
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3),
    "origin" VARCHAR(80),
    "destination" VARCHAR(80),
    "pointsUsed" INTEGER,
    "cashCents" INTEGER,
    "source" "ItinerarySource" NOT NULL DEFAULT 'MANUAL',
    "evidenceHash" VARCHAR(64),
    "notes" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Itinerary_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Itinerary_userId_startAt_idx" ON "Itinerary"("userId", "startAt");

-- CreateIndex
CREATE UNIQUE INDEX "Itinerary_userId_evidenceHash_key" ON "Itinerary"("userId", "evidenceHash");

-- AddForeignKey
ALTER TABLE "Itinerary" ADD CONSTRAINT "Itinerary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Itinerary" ADD CONSTRAINT "Itinerary_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

