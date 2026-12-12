-- Jalon 119 : la connexion OAuth LinkedIn et la publication d'un commentaire par l'API.

-- AlterTable
ALTER TABLE "linkedin_queue_items" ADD COLUMN "postedVia" TEXT NOT NULL DEFAULT '',
ADD COLUMN "commentUrn" TEXT NOT NULL DEFAULT '',
ADD COLUMN "apiDetail" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "linkedin_accounts" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "memberSub" TEXT NOT NULL,
    "memberName" TEXT NOT NULL DEFAULT '',
    "scope" TEXT NOT NULL DEFAULT '',
    "tokenSealed" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "haltReason" TEXT NOT NULL DEFAULT '',
    "haltDetail" TEXT NOT NULL DEFAULT '',
    "haltedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "linkedin_accounts_pkey" PRIMARY KEY ("id")
);
