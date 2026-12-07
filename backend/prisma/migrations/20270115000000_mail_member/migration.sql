-- AlterEnum
ALTER TYPE "InboundStatus" ADD VALUE 'NEEDS_MEMBER';

-- AlterTable
ALTER TABLE "InboundEmail" ADD COLUMN "messageHash" VARCHAR(64),
ADD COLUMN "pending" JSONB;
ALTER TABLE "Profile" ADD COLUMN "emailAliases" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateIndex
CREATE UNIQUE INDEX "InboundEmail_userId_messageHash_key" ON "InboundEmail"("userId", "messageHash");
