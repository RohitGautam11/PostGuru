-- Contact page requests and the founding-member (first 50) extended free trial.

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "foundingMember" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "trialEndsOverride" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ContactRequest" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "company" TEXT,
    "phone" TEXT,
    "interest" TEXT NOT NULL DEFAULT 'FOUNDING_TRIAL',
    "services" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "message" TEXT NOT NULL,
    "feedbackOk" BOOLEAN NOT NULL DEFAULT false,
    "foundingSlot" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "adminNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContactRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FoundingMember" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "userId" TEXT,
    "workspaceId" TEXT,
    "trialMonths" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FoundingMember_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ContactRequest_status_createdAt_idx" ON "ContactRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ContactRequest_email_idx" ON "ContactRequest"("email");

-- CreateIndex
CREATE UNIQUE INDEX "FoundingMember_email_key" ON "FoundingMember"("email");

-- CreateIndex
CREATE UNIQUE INDEX "FoundingMember_slot_key" ON "FoundingMember"("slot");
