-- PostGuru: email marketing, inbox delivery log, database media storage, and audit fixes
-- (PG-13 / PG-14 relations, PG-15 counter constraints, PG-18 required message keys, PG-40 index).

-- ─── Data cleanup so the new constraints can be added to existing databases ───
-- PG-18: messages without a provider id get a stable unique key instead of NULL.
UPDATE "Message" SET "externalId" = 'legacy:' || "id" WHERE "externalId" IS NULL;
-- PG-13 / PG-14: remove rows that point at deleted workspaces, users or accounts.
DELETE FROM "RefreshToken" r WHERE NOT EXISTS (SELECT 1 FROM "Workspace" w WHERE w."id" = r."workspaceId");
DELETE FROM "ThreadPresence" p WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = p."userId")
  OR NOT EXISTS (SELECT 1 FROM "Workspace" w WHERE w."id" = p."workspaceId");
DELETE FROM "MutedContact" m WHERE NOT EXISTS (SELECT 1 FROM "SocialAccount" s WHERE s."id" = m."socialAccountId");
UPDATE "Conversation" c SET "assigneeId" = NULL WHERE "assigneeId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = c."assigneeId");
UPDATE "Comment" c SET "assigneeId" = NULL WHERE "assigneeId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = c."assigneeId");
-- PG-15: clamp any negative counters before adding CHECK constraints.
UPDATE "Workspace" SET "aiCreditsUsed" = 0 WHERE "aiCreditsUsed" < 0;
UPDATE "Conversation" SET "unreadCount" = 0 WHERE "unreadCount" < 0;
UPDATE "PostTarget" SET "attempts" = GREATEST("attempts", 0), "likes" = GREATEST("likes", 0), "comments" = GREATEST("comments", 0),
  "shares" = GREATEST("shares", 0), "impressions" = GREATEST("impressions", 0);
UPDATE "Feedback" SET "votes" = 0 WHERE "votes" < 0;

-- CreateEnum
CREATE TYPE "EmailCampaignStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "EmailRecipientStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'BOUNCED', 'FAILED', 'SKIPPED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Message" ALTER COLUMN "externalId" SET NOT NULL;

-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "idempotencyKey" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "hasPassword" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "MediaBlob" (
    "key" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaBlob_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "InboxDelivery" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "socialAccountId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "provider" "Provider" NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "externalId" TEXT,
    "requestKey" TEXT,
    "userId" TEXT,
    "userName" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailContact" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "fields" JSONB,
    "consent" BOOLEAN NOT NULL DEFAULT false,
    "consentSource" TEXT,
    "consentAt" TIMESTAMP(3),
    "unsubscribedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailTemplate" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailCampaign" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "fromName" TEXT,
    "replyTo" TEXT,
    "useRowContent" BOOLEAN NOT NULL DEFAULT false,
    "status" "EmailCampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "scheduledAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "lockedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailCampaignRecipient" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "contactId" TEXT,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "data" JSONB,
    "status" "EmailRecipientStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "messageId" TEXT,
    "lockedAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "bouncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailCampaignRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailEvent" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "recipientId" TEXT,
    "type" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MediaBlob_workspaceId_idx" ON "MediaBlob"("workspaceId");

-- CreateIndex
CREATE INDEX "InboxDelivery_workspaceId_createdAt_idx" ON "InboxDelivery"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "InboxDelivery_workspaceId_threadId_idx" ON "InboxDelivery"("workspaceId", "threadId");

-- CreateIndex
CREATE UNIQUE INDEX "InboxDelivery_workspaceId_threadId_requestKey_key" ON "InboxDelivery"("workspaceId", "threadId", "requestKey");

-- CreateIndex
CREATE INDEX "EmailContact_workspaceId_createdAt_idx" ON "EmailContact"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailContact_workspaceId_email_key" ON "EmailContact"("workspaceId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "EmailSuppression_workspaceId_email_key" ON "EmailSuppression"("workspaceId", "email");

-- CreateIndex
CREATE INDEX "EmailTemplate_workspaceId_idx" ON "EmailTemplate"("workspaceId");

-- CreateIndex
CREATE INDEX "EmailCampaign_workspaceId_createdAt_idx" ON "EmailCampaign"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "EmailCampaign_status_scheduledAt_idx" ON "EmailCampaign"("status", "scheduledAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailCampaign_workspaceId_idempotencyKey_key" ON "EmailCampaign"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "EmailCampaignRecipient_campaignId_status_idx" ON "EmailCampaignRecipient"("campaignId", "status");

-- CreateIndex
CREATE INDEX "EmailCampaignRecipient_workspaceId_sentAt_idx" ON "EmailCampaignRecipient"("workspaceId", "sentAt");

-- CreateIndex
CREATE INDEX "EmailCampaignRecipient_messageId_idx" ON "EmailCampaignRecipient"("messageId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailCampaignRecipient_campaignId_email_key" ON "EmailCampaignRecipient"("campaignId", "email");

-- CreateIndex
CREATE INDEX "EmailEvent_campaignId_createdAt_idx" ON "EmailEvent"("campaignId", "createdAt");

-- CreateIndex
CREATE INDEX "EmailEvent_recipientId_idx" ON "EmailEvent"("recipientId");

-- CreateIndex
CREATE INDEX "Comment_socialAccountId_externalPostId_idx" ON "Comment"("socialAccountId", "externalPostId");

-- CreateIndex
CREATE UNIQUE INDEX "Post_workspaceId_idempotencyKey_key" ON "Post"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "RefreshToken_workspaceId_idx" ON "RefreshToken"("workspaceId");

-- AddForeignKey
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MutedContact" ADD CONSTRAINT "MutedContact_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ThreadPresence" ADD CONSTRAINT "ThreadPresence_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ThreadPresence" ADD CONSTRAINT "ThreadPresence_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaBlob" ADD CONSTRAINT "MediaBlob_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxDelivery" ADD CONSTRAINT "InboxDelivery_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxDelivery" ADD CONSTRAINT "InboxDelivery_socialAccountId_fkey" FOREIGN KEY ("socialAccountId") REFERENCES "SocialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailContact" ADD CONSTRAINT "EmailContact_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailCampaign" ADD CONSTRAINT "EmailCampaign_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailCampaignRecipient" ADD CONSTRAINT "EmailCampaignRecipient_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "EmailCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailCampaignRecipient" ADD CONSTRAINT "EmailCampaignRecipient_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "EmailContact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailEvent" ADD CONSTRAINT "EmailEvent_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "EmailCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailEvent" ADD CONSTRAINT "EmailEvent_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "EmailCampaignRecipient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── PG-15: non-negative counters enforced by the database ───
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_aiCreditsUsed_nonneg" CHECK ("aiCreditsUsed" >= 0);
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_unreadCount_nonneg" CHECK ("unreadCount" >= 0);
ALTER TABLE "PostTarget" ADD CONSTRAINT "PostTarget_counters_nonneg"
  CHECK ("attempts" >= 0 AND "likes" >= 0 AND "comments" >= 0 AND "shares" >= 0 AND "impressions" >= 0);
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_votes_nonneg" CHECK ("votes" >= 0);
ALTER TABLE "InvoiceCounter" ADD CONSTRAINT "InvoiceCounter_seq_nonneg" CHECK ("seq" >= 0);
ALTER TABLE "EmailCampaignRecipient" ADD CONSTRAINT "EmailCampaignRecipient_attempts_nonneg" CHECK ("attempts" >= 0);
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_size_positive" CHECK ("size" > 0);
