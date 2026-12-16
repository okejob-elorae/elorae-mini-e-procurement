-- Over-receipt hold (#597): GRN saved but nothing posts until owner approval.

ALTER TABLE "GRN" ADD COLUMN IF NOT EXISTS "heldForApproval" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "GRN" ADD COLUMN IF NOT EXISTS "ownerDeclineReason" TEXT;

CREATE INDEX IF NOT EXISTS "GRN_heldForApproval_idx" ON "GRN"("heldForApproval");
