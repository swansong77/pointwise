-- AlterTable
ALTER TABLE "ProviderLink" ADD COLUMN     "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[];

