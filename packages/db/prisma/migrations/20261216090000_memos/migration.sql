-- DropIndex
DROP INDEX `uq_invoices_manual_replaced` ON `invoices`;

-- AlterTable
ALTER TABLE `invoice_drafts` ADD COLUMN `references_invoice_id` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `invoices` ADD COLUMN `manual_no_in_use` VARCHAR(50)
  AS (IF(`status` = 'issued', `replaces_manual_invoice_no`, NULL)) STORED NULL;

-- CreateTable
CREATE TABLE `memos` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `branch_id` CHAR(36) NOT NULL,
    `doc_type` ENUM('INVOICE', 'CREDIT_MEMO', 'DEBIT_MEMO') NOT NULL,
    `serial_number` BIGINT NOT NULL,
    `serial_no` VARCHAR(30) NOT NULL,
    `memo_type` ENUM('CREDIT', 'DEBIT') NOT NULL,
    `invoice_id` CHAR(36) NOT NULL,
    `reason_code` ENUM('RETURN', 'PRICE_ADJUSTMENT', 'ERROR') NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `issued_at` DATETIME(3) NOT NULL,
    `permit_no` VARCHAR(50) NULL,
    `permit_date` DATE NULL,
    `series_from` VARCHAR(30) NOT NULL,
    `series_to` VARCHAR(30) NULL,
    `regular_discount` DECIMAL(18, 2) NOT NULL,
    `special_discount` DECIMAL(18, 2) NOT NULL,
    `vatable_sales` DECIMAL(18, 2) NOT NULL,
    `vat_amount` DECIMAL(18, 2) NOT NULL,
    `vat_exempt_sales` DECIMAL(18, 2) NOT NULL,
    `zero_rated_sales` DECIMAL(18, 2) NOT NULL,
    `total_amount` DECIMAL(18, 2) NOT NULL,
    `content_hash` BINARY(32) NOT NULL,
    `software_version` VARCHAR(20) NOT NULL,
    `software_release` VARCHAR(40) NOT NULL,
    `status` ENUM('issued', 'cancelled') NOT NULL DEFAULT 'issued',
    `status_changed_at` DATETIME(3) NULL,
    `status_changed_by` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NULL,

    INDEX `memos_company_id_invoice_id_idx`(`company_id`, `invoice_id`),
    INDEX `memos_company_id_issued_at_id_idx`(`company_id`, `issued_at`, `id`),
    UNIQUE INDEX `memos_company_id_id_key`(`company_id`, `id`),
    UNIQUE INDEX `uq_memos_serial`(`company_id`, `branch_id`, `doc_type`, `serial_number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `memo_items` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `memo_id` CHAR(36) NOT NULL,
    `line_no` SMALLINT NOT NULL,
    `invoice_item_id` CHAR(36) NOT NULL,
    `description` VARCHAR(500) NOT NULL,
    `unit` VARCHAR(20) NOT NULL,
    `qty` DECIMAL(18, 4) NOT NULL,
    `unit_price` DECIMAL(18, 4) NOT NULL,
    `tax_type` ENUM('VATABLE', 'EXEMPT', 'ZERO_RATED') NOT NULL,
    `regular_discount` DECIMAL(18, 2) NOT NULL,
    `special_discount` DECIMAL(18, 2) NOT NULL,
    `vatable_amount` DECIMAL(18, 2) NOT NULL,
    `vat_amount` DECIMAL(18, 2) NOT NULL,
    `exempt_amount` DECIMAL(18, 2) NOT NULL,
    `zero_rated_amount` DECIMAL(18, 2) NOT NULL,
    `line_total` DECIMAL(18, 2) NOT NULL,

    INDEX `memo_items_company_id_invoice_item_id_idx`(`company_id`, `invoice_item_id`),
    UNIQUE INDEX `memo_items_memo_id_line_no_key`(`memo_id`, `line_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `invoice_items_company_id_id_key` ON `invoice_items`(`company_id`, `id`);

-- CreateIndex
CREATE UNIQUE INDEX `uq_invoices_manual_in_use` ON `invoices`(`company_id`, `branch_id`, `manual_no_in_use`);

-- AddForeignKey
ALTER TABLE `memos` ADD CONSTRAINT `memos_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `memos` ADD CONSTRAINT `memos_company_id_branch_id_fkey` FOREIGN KEY (`company_id`, `branch_id`) REFERENCES `branches`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `memos` ADD CONSTRAINT `memos_company_id_invoice_id_fkey` FOREIGN KEY (`company_id`, `invoice_id`) REFERENCES `invoices`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `memo_items` ADD CONSTRAINT `memo_items_company_id_memo_id_fkey` FOREIGN KEY (`company_id`, `memo_id`) REFERENCES `memos`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `memo_items` ADD CONSTRAINT `memo_items_company_id_invoice_item_id_fkey` FOREIGN KEY (`company_id`, `invoice_item_id`) REFERENCES `invoice_items`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A memo is locked like an invoice (SEC-IN-4, DB-2): only issued -> cancelled.
CREATE TRIGGER `trg_memos_guard` BEFORE UPDATE ON `memos` FOR EACH ROW
BEGIN
  IF NOT (
    CAST(OLD.`id` AS BINARY) <=> CAST(NEW.`id` AS BINARY)
    AND CAST(OLD.`company_id` AS BINARY) <=> CAST(NEW.`company_id` AS BINARY)
    AND CAST(OLD.`branch_id` AS BINARY) <=> CAST(NEW.`branch_id` AS BINARY)
    AND CAST(OLD.`doc_type` AS BINARY) <=> CAST(NEW.`doc_type` AS BINARY)
    AND CAST(OLD.`serial_number` AS BINARY) <=> CAST(NEW.`serial_number` AS BINARY)
    AND CAST(OLD.`serial_no` AS BINARY) <=> CAST(NEW.`serial_no` AS BINARY)
    AND CAST(OLD.`memo_type` AS BINARY) <=> CAST(NEW.`memo_type` AS BINARY)
    AND CAST(OLD.`invoice_id` AS BINARY) <=> CAST(NEW.`invoice_id` AS BINARY)
    AND CAST(OLD.`reason_code` AS BINARY) <=> CAST(NEW.`reason_code` AS BINARY)
    AND CAST(OLD.`reason` AS BINARY) <=> CAST(NEW.`reason` AS BINARY)
    AND CAST(OLD.`issued_at` AS BINARY) <=> CAST(NEW.`issued_at` AS BINARY)
    AND CAST(OLD.`permit_no` AS BINARY) <=> CAST(NEW.`permit_no` AS BINARY)
    AND CAST(OLD.`permit_date` AS BINARY) <=> CAST(NEW.`permit_date` AS BINARY)
    AND CAST(OLD.`series_from` AS BINARY) <=> CAST(NEW.`series_from` AS BINARY)
    AND CAST(OLD.`series_to` AS BINARY) <=> CAST(NEW.`series_to` AS BINARY)
    AND CAST(OLD.`regular_discount` AS BINARY) <=> CAST(NEW.`regular_discount` AS BINARY)
    AND CAST(OLD.`special_discount` AS BINARY) <=> CAST(NEW.`special_discount` AS BINARY)
    AND CAST(OLD.`vatable_sales` AS BINARY) <=> CAST(NEW.`vatable_sales` AS BINARY)
    AND CAST(OLD.`vat_amount` AS BINARY) <=> CAST(NEW.`vat_amount` AS BINARY)
    AND CAST(OLD.`vat_exempt_sales` AS BINARY) <=> CAST(NEW.`vat_exempt_sales` AS BINARY)
    AND CAST(OLD.`zero_rated_sales` AS BINARY) <=> CAST(NEW.`zero_rated_sales` AS BINARY)
    AND CAST(OLD.`total_amount` AS BINARY) <=> CAST(NEW.`total_amount` AS BINARY)
    AND CAST(OLD.`content_hash` AS BINARY) <=> CAST(NEW.`content_hash` AS BINARY)
    AND CAST(OLD.`software_version` AS BINARY) <=> CAST(NEW.`software_version` AS BINARY)
    AND CAST(OLD.`software_release` AS BINARY) <=> CAST(NEW.`software_release` AS BINARY)
    AND CAST(OLD.`created_at` AS BINARY) <=> CAST(NEW.`created_at` AS BINARY)
    AND CAST(OLD.`created_by` AS BINARY) <=> CAST(NEW.`created_by` AS BINARY)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memos: a locked column cannot change';
  END IF;
  IF NOT (OLD.status = 'issued' AND NEW.status = 'cancelled' AND NEW.status_changed_at IS NOT NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memos: the only status change is issued to cancelled';
  END IF;
END;
CREATE TRIGGER `trg_memos_new` BEFORE INSERT ON `memos` FOR EACH ROW
BEGIN
  IF NEW.status <> 'issued' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a new memo starts as issued';
  END IF;
END;
CREATE TRIGGER `trg_memos_no_delete` BEFORE DELETE ON `memos` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memos cannot be changed or deleted';
CREATE TRIGGER `trg_memo_items_no_update` BEFORE UPDATE ON `memo_items` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memo_items cannot be changed or deleted';
CREATE TRIGGER `trg_memo_items_no_delete` BEFORE DELETE ON `memo_items` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memo_items cannot be changed or deleted';
