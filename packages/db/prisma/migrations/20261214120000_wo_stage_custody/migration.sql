-- WO stage / WIP recording / accessory custody (Phases 1–3b schema)

ALTER TABLE `WorkOrder`
  ADD COLUMN `custodyMode` ENUM('LEGACY', 'CUSTODY') NOT NULL DEFAULT 'LEGACY',
  ADD COLUMN `custodyClosedAt` DATETIME(3) NULL,
  ADD COLUMN `custodyClosedById` VARCHAR(191) NULL;
CREATE INDEX `WorkOrder_custodyMode_idx` ON `WorkOrder`(`custodyMode`);

ALTER TABLE `ConsumptionRule`
  ADD COLUMN `unlockAfterServiceTypeId` VARCHAR(191) NULL,
  ADD COLUMN `consumedByServiceTypeId` VARCHAR(191) NULL;
CREATE INDEX `ConsumptionRule_unlockAfterServiceTypeId_idx` ON `ConsumptionRule`(`unlockAfterServiceTypeId`);
CREATE INDEX `ConsumptionRule_consumedByServiceTypeId_idx` ON `ConsumptionRule`(`consumedByServiceTypeId`);
ALTER TABLE `ConsumptionRule`
  ADD CONSTRAINT `ConsumptionRule_unlockAfterServiceTypeId_fkey`
    FOREIGN KEY IF NOT EXISTS (`unlockAfterServiceTypeId`) REFERENCES `ServiceType`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT `ConsumptionRule_consumedByServiceTypeId_fkey`
    FOREIGN KEY IF NOT EXISTS (`consumedByServiceTypeId`) REFERENCES `ServiceType`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE `WorkOrderStageEvent` (
  `id` VARCHAR(191) NOT NULL,
  `woId` VARCHAR(191) NOT NULL,
  `stepId` VARCHAR(191) NOT NULL,
  `supplierId` VARCHAR(191) NOT NULL,
  `kind` ENUM('HANDOFF', 'UNLOCK_REPORT') NOT NULL,
  `disposition` ENUM('OK', 'REJECT', 'LOST', 'REWORK') NOT NULL,
  `qtyConfirmed` DECIMAL(10, 2) NOT NULL,
  `skuBreakdown` JSON NULL,
  `countedByParty` ENUM('NEXT_VENDOR', 'ELORAE', 'ADMIN_FROM_CMT_REPORT') NOT NULL,
  `countedById` VARCHAR(191) NULL,
  `actorId` VARCHAR(191) NOT NULL,
  `notes` VARCHAR(191) NULL,
  `reworkToStepId` VARCHAR(191) NULL,
  `idempotencyKey` VARCHAR(191) NOT NULL,
  `confirmedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `WorkOrderStageEvent_idempotencyKey_key`(`idempotencyKey`),
  INDEX `WorkOrderStageEvent_woId_stepId_idx`(`woId`, `stepId`),
  INDEX `WorkOrderStageEvent_supplierId_idx`(`supplierId`),
  INDEX `WorkOrderStageEvent_confirmedAt_idx`(`confirmedAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `WorkOrderStageEvent`
  ADD CONSTRAINT `WorkOrderStageEvent_woId_fkey`
    FOREIGN KEY IF NOT EXISTS (`woId`) REFERENCES `WorkOrder`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT `WorkOrderStageEvent_stepId_fkey`
    FOREIGN KEY IF NOT EXISTS (`stepId`) REFERENCES `WorkOrderStep`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT `WorkOrderStageEvent_supplierId_fkey`
    FOREIGN KEY IF NOT EXISTS (`supplierId`) REFERENCES `Supplier`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `MaterialIssue`
  ADD COLUMN `supplierId` VARCHAR(191) NULL,
  ADD COLUMN `stepId` VARCHAR(191) NULL;
CREATE INDEX `MaterialIssue_supplierId_idx` ON `MaterialIssue`(`supplierId`);
CREATE INDEX `MaterialIssue_stepId_idx` ON `MaterialIssue`(`stepId`);
ALTER TABLE `MaterialIssue`
  ADD CONSTRAINT `MaterialIssue_supplierId_fkey`
    FOREIGN KEY IF NOT EXISTS (`supplierId`) REFERENCES `Supplier`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT `MaterialIssue_stepId_fkey`
    FOREIGN KEY IF NOT EXISTS (`stepId`) REFERENCES `WorkOrderStep`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill issue supplier from WO header vendor (legacy attribution).
UPDATE `MaterialIssue` mi
INNER JOIN `WorkOrder` wo ON wo.`id` = mi.`woId`
SET mi.`supplierId` = wo.`vendorId`
WHERE mi.`supplierId` IS NULL;

CREATE TABLE `CmtMaterialClaim` (
  `id` VARCHAR(191) NOT NULL,
  `docNumber` VARCHAR(191) NOT NULL,
  `woId` VARCHAR(191) NOT NULL,
  `supplierId` VARCHAR(191) NOT NULL,
  `status` ENUM('DISETUJUI', 'SEBAGIAN', 'LUNAS', 'DIBATALKAN') NOT NULL DEFAULT 'DISETUJUI',
  `totalAmount` DECIMAL(15, 2) NOT NULL,
  `openAmount` DECIMAL(15, 2) NOT NULL,
  `appliedAmount` DECIMAL(15, 2) NOT NULL DEFAULT 0,
  `finalizedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `finalizedById` VARCHAR(191) NOT NULL,
  `notes` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `CmtMaterialClaim_docNumber_key`(`docNumber`),
  INDEX `CmtMaterialClaim_woId_idx`(`woId`),
  INDEX `CmtMaterialClaim_supplierId_status_idx`(`supplierId`, `status`),
  INDEX `CmtMaterialClaim_status_openAmount_idx`(`status`, `openAmount`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `CmtMaterialClaim`
  ADD CONSTRAINT `CmtMaterialClaim_woId_fkey`
    FOREIGN KEY IF NOT EXISTS (`woId`) REFERENCES `WorkOrder`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT `CmtMaterialClaim_supplierId_fkey`
    FOREIGN KEY IF NOT EXISTS (`supplierId`) REFERENCES `Supplier`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE `CmtMaterialClaimLine` (
  `id` VARCHAR(191) NOT NULL,
  `claimId` VARCHAR(191) NOT NULL,
  `itemId` VARCHAR(191) NOT NULL,
  `qty` DECIMAL(10, 4) NOT NULL,
  `unitCost` DECIMAL(15, 2) NOT NULL,
  `amount` DECIMAL(15, 2) NOT NULL,
  INDEX `CmtMaterialClaimLine_claimId_idx`(`claimId`),
  INDEX `CmtMaterialClaimLine_itemId_idx`(`itemId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `CmtMaterialClaimLine`
  ADD CONSTRAINT `CmtMaterialClaimLine_claimId_fkey`
    FOREIGN KEY IF NOT EXISTS (`claimId`) REFERENCES `CmtMaterialClaim`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE `CmtMaterialClaimWaiver` (
  `id` VARCHAR(191) NOT NULL,
  `claimId` VARCHAR(191) NULL,
  `woId` VARCHAR(191) NOT NULL,
  `supplierId` VARCHAR(191) NOT NULL,
  `itemId` VARCHAR(191) NOT NULL,
  `qty` DECIMAL(10, 4) NOT NULL,
  `reason` VARCHAR(191) NOT NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `CmtMaterialClaimWaiver_woId_supplierId_itemId_idx`(`woId`, `supplierId`, `itemId`),
  INDEX `CmtMaterialClaimWaiver_claimId_idx`(`claimId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `CmtMaterialClaimWaiver`
  ADD CONSTRAINT `CmtMaterialClaimWaiver_claimId_fkey`
    FOREIGN KEY IF NOT EXISTS (`claimId`) REFERENCES `CmtMaterialClaim`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `VendorBillLine`
  ADD COLUMN `cmtMaterialClaimId` VARCHAR(191) NULL;
CREATE INDEX `VendorBillLine_cmtMaterialClaimId_idx` ON `VendorBillLine`(`cmtMaterialClaimId`);
ALTER TABLE `VendorBillLine`
  ADD CONSTRAINT `VendorBillLine_cmtMaterialClaimId_fkey`
    FOREIGN KEY IF NOT EXISTS (`cmtMaterialClaimId`) REFERENCES `CmtMaterialClaim`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `VendorBillLine` MODIFY `type` ENUM('PO_ITEM', 'WO_STEP', 'GRN_ITEM', 'CMT_MATERIAL_CLAIM') NOT NULL;
