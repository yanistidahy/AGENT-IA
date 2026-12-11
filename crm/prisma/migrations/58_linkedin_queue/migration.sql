-- CreateTable
CREATE TABLE "linkedin_config" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "lemlistRetired" BOOLEAN NOT NULL DEFAULT false,
    "lemlistRetiredAt" TIMESTAMP(3),
    "dmDailyCap" INTEGER,
    "thanksDays" INTEGER NOT NULL DEFAULT 14,
    "dmMaxChars" INTEGER NOT NULL DEFAULT 400,
    "forbiddenTerms" TEXT NOT NULL DEFAULT '',
    "voiceDm" TEXT NOT NULL DEFAULT '',
    "voiceComment" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "linkedin_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "linkedin_connections" (
    "id" TEXT NOT NULL,
    "urlKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "firstName" TEXT NOT NULL DEFAULT '',
    "lastName" TEXT NOT NULL DEFAULT '',
    "company" TEXT NOT NULL DEFAULT '',
    "position" TEXT NOT NULL DEFAULT '',
    "connectedOn" TIMESTAMP(3),
    "contactId" TEXT,
    "match" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "linkedin_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "linkedin_prefs" (
    "contactId" TEXT NOT NULL,
    "tutoiement" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "linkedin_prefs_pkey" PRIMARY KEY ("contactId")
);

-- CreateTable
CREATE TABLE "linkedin_queue_items" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "slot" INTEGER,
    "dedupeKey" TEXT,
    "reason" TEXT NOT NULL,
    "reasonText" TEXT NOT NULL DEFAULT '',
    "contactId" TEXT,
    "firstMessage" BOOLEAN NOT NULL DEFAULT true,
    "mustThank" BOOLEAN NOT NULL DEFAULT false,
    "text" TEXT NOT NULL DEFAULT '',
    "draftState" TEXT NOT NULL DEFAULT 'pending',
    "issues" TEXT NOT NULL DEFAULT '',
    "state" TEXT NOT NULL DEFAULT 'open',
    "calls" INTEGER NOT NULL DEFAULT 0,
    "postUrl" TEXT NOT NULL DEFAULT '',
    "postText" TEXT NOT NULL DEFAULT '',
    "authorName" TEXT NOT NULL DEFAULT '',
    "doneAt" TIMESTAMP(3),
    "activityId" TEXT,
    "repliedAt" TIMESTAMP(3),
    "replyCategory" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "linkedin_queue_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "linkedin_connections_urlKey_key" ON "linkedin_connections"("urlKey");

-- CreateIndex
CREATE INDEX "linkedin_connections_contactId_idx" ON "linkedin_connections"("contactId");

-- CreateIndex
CREATE INDEX "linkedin_connections_match_idx" ON "linkedin_connections"("match");

-- CreateIndex
CREATE UNIQUE INDEX "linkedin_queue_items_dedupeKey_key" ON "linkedin_queue_items"("dedupeKey");

-- CreateIndex
CREATE INDEX "linkedin_queue_items_day_idx" ON "linkedin_queue_items"("day");

-- CreateIndex
CREATE INDEX "linkedin_queue_items_contactId_idx" ON "linkedin_queue_items"("contactId");

-- CreateIndex
CREATE INDEX "linkedin_queue_items_state_idx" ON "linkedin_queue_items"("state");

-- CreateIndex
CREATE UNIQUE INDEX "linkedin_queue_items_day_slot_key" ON "linkedin_queue_items"("day", "slot");

-- AddForeignKey
ALTER TABLE "linkedin_connections" ADD CONSTRAINT "linkedin_connections_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "linkedin_prefs" ADD CONSTRAINT "linkedin_prefs_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "linkedin_queue_items" ADD CONSTRAINT "linkedin_queue_items_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

