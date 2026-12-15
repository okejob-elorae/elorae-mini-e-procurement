-- PO header PPN mode (#594), PO line order (#593), accessory over-receive % (#588).

DO $$ BEGIN
  CREATE TYPE "PoPpnMode" AS ENUM ('INCLUSIVE', 'EXCLUSIVE', 'NONE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "ppnMode" "PoPpnMode";
ALTER TABLE "POItem" ADD COLUMN IF NOT EXISTS "lineNo" INTEGER;
ALTER TABLE "Item" ADD COLUMN IF NOT EXISTS "overReceiveTolerancePercent" DECIMAL(5,2);

CREATE INDEX IF NOT EXISTS "POItem_poId_lineNo_idx" ON "POItem"("poId", "lineNo");
