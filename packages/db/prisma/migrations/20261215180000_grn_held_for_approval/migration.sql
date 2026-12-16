-- Over-receipt hold (#597): GRN saved but nothing posts until owner approval.
-- Decline reason is TEXT so a long note is not cut by notes varchar(191).

ALTER TABLE `GRN`
  ADD COLUMN `heldForApproval` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `ownerDeclineReason` TEXT NULL;

CREATE INDEX `GRN_heldForApproval_idx` ON `GRN`(`heldForApproval`);
