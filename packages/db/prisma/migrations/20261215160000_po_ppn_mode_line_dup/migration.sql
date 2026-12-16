-- PO header PPN mode (#594), PO line order (#593), accessory over-receive % (#588).

ALTER TABLE `PurchaseOrder`
  ADD COLUMN `ppnMode` ENUM('INCLUSIVE', 'EXCLUSIVE', 'NONE') NULL;

ALTER TABLE `POItem`
  ADD COLUMN `lineNo` INT NULL;

CREATE INDEX `POItem_poId_lineNo_idx` ON `POItem`(`poId`, `lineNo`);

ALTER TABLE `Item`
  ADD COLUMN `overReceiveTolerancePercent` DECIMAL(5, 2) NULL;
