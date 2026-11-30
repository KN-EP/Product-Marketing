-- M14b market & competitive loop + M16b competitor watcher: market signals
-- (each with its excerpt stored as a source), computed impact on confirmation,
-- allow-listed competitor watches whose changes become PROPOSED signals, and
-- the market_insight_brief asset type.

-- CreateEnum
CREATE TYPE "MarketSignalKind" AS ENUM ('competitor_release', 'competitor_messaging', 'competitor_pricing', 'customer_feedback', 'sales_feedback', 'market_trend', 'analyst_report');

-- CreateEnum
CREATE TYPE "MarketSignalStatus" AS ENUM ('proposed', 'confirmed', 'dismissed');

-- AlterEnum
ALTER TYPE "AssetType" ADD VALUE 'market_insight_brief';

-- CreateTable
CREATE TABLE "CompetitorWatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastHash" TEXT,
    "lastText" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "lastChangedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompetitorWatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketSignal" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "MarketSignalKind" NOT NULL,
    "status" "MarketSignalStatus" NOT NULL DEFAULT 'confirmed',
    "competitorId" TEXT,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "observedOn" DATE NOT NULL,
    "sourceId" TEXT NOT NULL,
    "watchId" TEXT,
    "impact" JSONB,
    "recordedById" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketSignal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompetitorWatch_id_tenantId_key" ON "CompetitorWatch"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "CompetitorWatch_tenantId_url_key" ON "CompetitorWatch"("tenantId", "url");

-- CreateIndex
CREATE INDEX "CompetitorWatch_tenantId_active_idx" ON "CompetitorWatch"("tenantId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "MarketSignal_id_tenantId_key" ON "MarketSignal"("id", "tenantId");

-- CreateIndex
CREATE INDEX "MarketSignal_tenantId_status_observedOn_idx" ON "MarketSignal"("tenantId", "status", "observedOn");

-- CreateIndex
CREATE INDEX "MarketSignal_tenantId_competitorId_idx" ON "MarketSignal"("tenantId", "competitorId");

-- AddForeignKey
ALTER TABLE "CompetitorWatch" ADD CONSTRAINT "CompetitorWatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitorWatch" ADD CONSTRAINT "CompetitorWatch_competitorId_tenantId_fkey" FOREIGN KEY ("competitorId", "tenantId") REFERENCES "Competitor"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketSignal" ADD CONSTRAINT "MarketSignal_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketSignal" ADD CONSTRAINT "MarketSignal_competitorId_tenantId_fkey" FOREIGN KEY ("competitorId", "tenantId") REFERENCES "Competitor"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketSignal" ADD CONSTRAINT "MarketSignal_sourceId_tenantId_fkey" FOREIGN KEY ("sourceId", "tenantId") REFERENCES "Source"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketSignal" ADD CONSTRAINT "MarketSignal_watchId_tenantId_fkey" FOREIGN KEY ("watchId", "tenantId") REFERENCES "CompetitorWatch"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;
