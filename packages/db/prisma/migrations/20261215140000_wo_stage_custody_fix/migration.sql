-- WO stage custody review fixes: audited void of a stage event (the row is kept, excluded from sums),
-- and the supplier a WO accessory return came back from (NULL on rows written before this).

ALTER TABLE `WorkOrderStageEvent`
  ADD COLUMN `voidedAt` DATETIME(3) NULL,
  ADD COLUMN `voidedById` VARCHAR(191) NULL,
  ADD COLUMN `voidReason` VARCHAR(191) NULL;

ALTER TABLE `StockAdjustment`
  ADD COLUMN `supplierId` VARCHAR(191) NULL;
CREATE INDEX `StockAdjustment_supplierId_idx` ON `StockAdjustment`(`supplierId`);
