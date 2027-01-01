-- Jalon 120 : le socle de la machine d'acquisition. Des tables neuves, aucune colonne existante modifiée.

-- CreateTable
CREATE TABLE "acquisition_agents" (
    "slug" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "mode" TEXT NOT NULL DEFAULT 'propose',
    "dailyCap" INTEGER,
    "campaignId" TEXT NOT NULL DEFAULT '',
    "lastRunDay" TEXT NOT NULL DEFAULT '',
    "failures" INTEGER NOT NULL DEFAULT 0,
    "stoppedReason" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "acquisition_agents_pkey" PRIMARY KEY ("slug")
);

-- CreateTable
CREATE TABLE "acquisition_runs" (
    "id" TEXT NOT NULL,
    "agentSlug" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "outcome" TEXT NOT NULL DEFAULT 'running',
    "produced" INTEGER NOT NULL DEFAULT 0,
    "detail" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "acquisition_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "acquisition_items" (
    "id" TEXT NOT NULL,
    "agentSlug" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "reason" TEXT NOT NULL DEFAULT '',
    "detail" TEXT NOT NULL DEFAULT '',
    "refId" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "acquisition_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "acquisition_reports" (
    "id" TEXT NOT NULL,
    "fromDay" TEXT NOT NULL,
    "toDay" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "acquisition_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "acquisition_runs_agentSlug_startedAt_idx" ON "acquisition_runs"("agentSlug", "startedAt");

-- CreateIndex
CREATE INDEX "acquisition_items_agentSlug_status_idx" ON "acquisition_items"("agentSlug", "status");

-- CreateIndex
CREATE INDEX "acquisition_items_day_idx" ON "acquisition_items"("day");

-- CreateIndex
CREATE UNIQUE INDEX "acquisition_items_agentSlug_scope_contactId_key" ON "acquisition_items"("agentSlug", "scope", "contactId");

-- CreateIndex
CREATE UNIQUE INDEX "acquisition_reports_toDay_key" ON "acquisition_reports"("toDay");

-- AddForeignKey
ALTER TABLE "acquisition_items" ADD CONSTRAINT "acquisition_items_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
