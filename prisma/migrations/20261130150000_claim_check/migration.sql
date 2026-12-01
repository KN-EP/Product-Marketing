-- CreateEnum
CREATE TYPE "ClaimCheckJobStatus" AS ENUM ('awaiting_payment', 'awaiting_input', 'running', 'completed', 'failed');

-- CreateTable
CREATE TABLE "ClaimCheckJob" (
    "id" UUID NOT NULL,
    "identifierFromPurchaser" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "blockchainIdentifier" TEXT NOT NULL,
    "agentIdentifier" TEXT NOT NULL,
    "status" "ClaimCheckJobStatus" NOT NULL DEFAULT 'awaiting_payment',
    "payByTime" TIMESTAMP(3) NOT NULL,
    "submitResultTime" TIMESTAMP(3) NOT NULL,
    "unlockTime" TIMESTAMP(3),
    "externalDisputeUnlockTime" TIMESTAMP(3),
    "amounts" JSONB NOT NULL,
    "sellerVKey" TEXT,
    "payload" TEXT,
    "pending" TEXT,
    "result" TEXT,
    "resultHash" TEXT,
    "resultSubmittedAt" TIMESTAMP(3),
    "refundDue" BOOLEAN NOT NULL DEFAULT false,
    "refundRequestedAt" TIMESTAMP(3),
    "message" TEXT,
    "lastPaymentCheckAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "purgedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimCheckJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClaimCheckJob_blockchainIdentifier_key" ON "ClaimCheckJob"("blockchainIdentifier");

-- CreateIndex
CREATE INDEX "ClaimCheckJob_status_updatedAt_idx" ON "ClaimCheckJob"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "ClaimCheckJob_completedAt_idx" ON "ClaimCheckJob"("completedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimCheckJob_identifierFromPurchaser_inputHash_key" ON "ClaimCheckJob"("identifierFromPurchaser", "inputHash");
