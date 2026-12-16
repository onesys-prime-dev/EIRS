-- AlterTable
ALTER TABLE `invoice_discount_claims` DROP COLUMN `vat_exempt_amount`,
    ADD COLUMN `exempt_sales` DECIMAL(18, 2) NOT NULL,
    ADD COLUMN `gross_amount` DECIMAL(18, 2) NOT NULL,
    ADD COLUMN `net_amount` DECIMAL(18, 2) NOT NULL,
    ADD COLUMN `vat_removed` DECIMAL(18, 2) NOT NULL;

