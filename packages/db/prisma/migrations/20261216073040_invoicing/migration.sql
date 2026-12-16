-- CreateTable
CREATE TABLE `invoice_drafts` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `branch_id` CHAR(36) NOT NULL,
    `doc_type` ENUM('INVOICE', 'CREDIT_MEMO', 'DEBIT_MEMO') NOT NULL DEFAULT 'INVOICE',
    `customer_id` CHAR(36) NULL,
    `buyer_name` VARCHAR(255) NULL,
    `buyer_address` VARCHAR(500) NULL,
    `buyer_tin_enc` VARBINARY(512) NULL,
    `buyer_branch_code` CHAR(5) NULL,
    `notes` VARCHAR(500) NULL,
    `status` ENUM('draft', 'issued', 'discarded') NOT NULL DEFAULT 'draft',
    `invoice_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    INDEX `invoice_drafts_company_id_status_updated_at_idx`(`company_id`, `status`, `updated_at`),
    UNIQUE INDEX `invoice_drafts_company_id_id_key`(`company_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_draft_items` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `draft_id` CHAR(36) NOT NULL,
    `line_no` SMALLINT NOT NULL,
    `product_id` CHAR(36) NULL,
    `description` VARCHAR(500) NOT NULL,
    `unit` VARCHAR(20) NOT NULL,
    `qty` DECIMAL(18, 4) NOT NULL,
    `unit_price` DECIMAL(18, 4) NOT NULL,
    `price_includes_vat` BOOLEAN NOT NULL,
    `tax_type` ENUM('VATABLE', 'EXEMPT', 'ZERO_RATED') NOT NULL,
    `line_discount` DECIMAL(18, 2) NOT NULL DEFAULT 0,

    UNIQUE INDEX `invoice_draft_items_draft_id_line_no_key`(`draft_id`, `line_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_draft_claims` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `draft_id` CHAR(36) NOT NULL,
    `claim_no` SMALLINT NOT NULL,
    `category` ENUM('SC', 'PWD', 'NAC', 'SP', 'SC_BNPC', 'PWD_BNPC') NOT NULL,
    `id_type` VARCHAR(50) NOT NULL,
    `id_number_enc` VARBINARY(512) NOT NULL,
    `holder_name_enc` VARBINARY(1100) NOT NULL,
    `child_name_enc` VARBINARY(1100) NULL,
    `diners` SMALLINT NULL,
    `line_nos` JSON NOT NULL,

    UNIQUE INDEX `invoice_draft_claims_draft_id_claim_no_key`(`draft_id`, `claim_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoices` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `branch_id` CHAR(36) NOT NULL,
    `doc_type` ENUM('INVOICE', 'CREDIT_MEMO', 'DEBIT_MEMO') NOT NULL,
    `serial_number` BIGINT NOT NULL,
    `serial_no` VARCHAR(30) NOT NULL,
    `source` ENUM('screen', 'api', 'upload', 'replacement') NOT NULL,
    `pos_reference` VARCHAR(100) NULL,
    `request_hash` BINARY(32) NULL,
    `api_client_id` CHAR(36) NULL,
    `replaces_manual_invoice_no` VARCHAR(50) NULL,
    `replaces_manual_invoice_date` DATE NULL,
    `sale_at` DATETIME(3) NOT NULL,
    `issued_at` DATETIME(3) NOT NULL,
    `references_invoice_id` CHAR(36) NULL,
    `seller_registered_name` VARCHAR(255) NOT NULL,
    `seller_trade_name` VARCHAR(255) NULL,
    `seller_business_style` VARCHAR(255) NULL,
    `seller_tin` CHAR(9) NOT NULL,
    `seller_branch_code` CHAR(5) NOT NULL,
    `seller_address` VARCHAR(600) NOT NULL,
    `seller_vat_registered` BOOLEAN NOT NULL,
    `permit_no` VARCHAR(50) NULL,
    `permit_date` DATE NULL,
    `series_from` VARCHAR(30) NOT NULL,
    `series_to` VARCHAR(30) NULL,
    `customer_id` CHAR(36) NULL,
    `buyer_name` VARCHAR(255) NULL,
    `buyer_address` VARCHAR(500) NULL,
    `buyer_branch_code` CHAR(5) NULL,
    `buyer_tin_enc` VARBINARY(512) NULL,
    `buyer_tin_bidx` BINARY(32) NULL,
    `notes` VARCHAR(500) NULL,
    `gross_amount` DECIMAL(18, 2) NOT NULL,
    `regular_discount` DECIMAL(18, 2) NOT NULL,
    `special_discount` DECIMAL(18, 2) NOT NULL,
    `vat_removed` DECIMAL(18, 2) NOT NULL,
    `vatable_sales` DECIMAL(18, 2) NOT NULL,
    `vat_amount` DECIMAL(18, 2) NOT NULL,
    `vat_exempt_sales` DECIMAL(18, 2) NOT NULL,
    `zero_rated_sales` DECIMAL(18, 2) NOT NULL,
    `total_amount_due` DECIMAL(18, 2) NOT NULL,
    `vat_rate` DECIMAL(7, 6) NOT NULL,
    `content_hash` BINARY(32) NOT NULL,
    `software_version` VARCHAR(20) NOT NULL,
    `software_release` VARCHAR(40) NOT NULL,
    `status` ENUM('issued', 'cancelled') NOT NULL DEFAULT 'issued',
    `status_changed_at` DATETIME(3) NULL,
    `status_changed_by` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NULL,

    INDEX `invoices_company_id_issued_at_id_idx`(`company_id`, `issued_at`, `id`),
    INDEX `invoices_company_id_customer_id_issued_at_idx`(`company_id`, `customer_id`, `issued_at`),
    INDEX `invoices_company_id_buyer_tin_bidx_idx`(`company_id`, `buyer_tin_bidx`),
    UNIQUE INDEX `invoices_company_id_id_key`(`company_id`, `id`),
    UNIQUE INDEX `uq_invoices_serial`(`company_id`, `branch_id`, `doc_type`, `serial_number`),
    UNIQUE INDEX `uq_invoices_pos_reference`(`company_id`, `pos_reference`),
    UNIQUE INDEX `uq_invoices_manual_replaced`(`company_id`, `branch_id`, `replaces_manual_invoice_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_items` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `invoice_id` CHAR(36) NOT NULL,
    `line_no` SMALLINT NOT NULL,
    `product_id` CHAR(36) NULL,
    `product_code` VARCHAR(50) NULL,
    `description` VARCHAR(500) NOT NULL,
    `unit` VARCHAR(20) NOT NULL,
    `qty` DECIMAL(18, 4) NOT NULL,
    `unit_price` DECIMAL(18, 4) NOT NULL,
    `price_includes_vat` BOOLEAN NOT NULL,
    `tax_type` ENUM('VATABLE', 'EXEMPT', 'ZERO_RATED') NOT NULL,
    `line_discount` DECIMAL(18, 2) NOT NULL,
    `special_discount` DECIMAL(18, 2) NOT NULL,
    `vatable_amount` DECIMAL(18, 2) NOT NULL,
    `vat_amount` DECIMAL(18, 2) NOT NULL,
    `exempt_amount` DECIMAL(18, 2) NOT NULL,
    `zero_rated_amount` DECIMAL(18, 2) NOT NULL,
    `line_total` DECIMAL(18, 2) NOT NULL,

    UNIQUE INDEX `invoice_items_invoice_id_line_no_key`(`invoice_id`, `line_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_discount_claims` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `invoice_id` CHAR(36) NOT NULL,
    `claim_no` SMALLINT NOT NULL,
    `category` ENUM('SC', 'PWD', 'NAC', 'SP', 'SC_BNPC', 'PWD_BNPC') NOT NULL,
    `id_type` VARCHAR(50) NOT NULL,
    `id_number_enc` VARBINARY(512) NOT NULL,
    `holder_name_enc` VARBINARY(1100) NOT NULL,
    `child_name_enc` VARBINARY(1100) NULL,
    `diners` SMALLINT NULL,
    `discount_amount` DECIMAL(18, 2) NOT NULL,
    `vat_exempt_amount` DECIMAL(18, 2) NOT NULL,
    `line_nos` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL,

    INDEX `invoice_discount_claims_company_id_category_created_at_idx`(`company_id`, `category`, `created_at`),
    UNIQUE INDEX `invoice_discount_claims_invoice_id_claim_no_key`(`invoice_id`, `claim_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cancellations` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `document_type` ENUM('invoice', 'memo') NOT NULL,
    `document_id` CHAR(36) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `cancelled_by` CHAR(36) NOT NULL,
    `cancelled_at` DATETIME(3) NOT NULL,

    INDEX `cancellations_company_id_cancelled_at_idx`(`company_id`, `cancelled_at`),
    UNIQUE INDEX `cancellations_document_type_document_id_key`(`document_type`, `document_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `eis_documents` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `document_type` ENUM('invoice', 'memo') NOT NULL,
    `document_id` CHAR(36) NOT NULL,
    `trans_class` CHAR(2) NOT NULL,
    `eis_unique_id` CHAR(24) NOT NULL,
    `original_eis_unique_id` CHAR(24) NULL,
    `sales_amount` DECIMAL(18, 2) NOT NULL,
    `vat_amount` DECIMAL(18, 2) NOT NULL,
    `total_amount` DECIMAL(18, 2) NOT NULL,
    `content_hash` BINARY(32) NOT NULL,
    `status` ENUM('pending', 'sending', 'received', 'registered', 'retrying', 'failed_needs_action') NOT NULL DEFAULT 'pending',
    `bir_reference` VARCHAR(100) NULL,
    `received_at` DATETIME(3) NULL,
    `registered_at` DATETIME(3) NULL,
    `next_attempt_at` DATETIME(3) NULL,
    `attempts` SMALLINT NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `eis_documents_eis_unique_id_key`(`eis_unique_id`),
    INDEX `eis_documents_company_id_status_next_attempt_at_idx`(`company_id`, `status`, `next_attempt_at`),
    UNIQUE INDEX `eis_documents_document_type_document_id_trans_class_key`(`document_type`, `document_id`, `trans_class`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `document_files` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `document_type` ENUM('invoice', 'memo') NOT NULL,
    `document_id` CHAR(36) NOT NULL,
    `kind` ENUM('pdf') NOT NULL,
    `path` VARCHAR(255) NOT NULL,
    `sha256` BINARY(32) NOT NULL,
    `size` INTEGER NOT NULL,
    `software_version` VARCHAR(20) NOT NULL,
    `generated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `document_files_document_type_document_id_kind_key`(`document_type`, `document_id`, `kind`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `customers_company_id_id_key` ON `customers`(`company_id`, `id`);

-- CreateIndex
CREATE UNIQUE INDEX `products_company_id_id_key` ON `products`(`company_id`, `id`);

-- AddForeignKey
ALTER TABLE `invoice_drafts` ADD CONSTRAINT `invoice_drafts_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoice_drafts` ADD CONSTRAINT `invoice_drafts_company_id_branch_id_fkey` FOREIGN KEY (`company_id`, `branch_id`) REFERENCES `branches`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoice_drafts` ADD CONSTRAINT `invoice_drafts_company_id_customer_id_fkey` FOREIGN KEY (`company_id`, `customer_id`) REFERENCES `customers`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoice_draft_items` ADD CONSTRAINT `invoice_draft_items_company_id_draft_id_fkey` FOREIGN KEY (`company_id`, `draft_id`) REFERENCES `invoice_drafts`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoice_draft_items` ADD CONSTRAINT `invoice_draft_items_company_id_product_id_fkey` FOREIGN KEY (`company_id`, `product_id`) REFERENCES `products`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoice_draft_claims` ADD CONSTRAINT `invoice_draft_claims_company_id_draft_id_fkey` FOREIGN KEY (`company_id`, `draft_id`) REFERENCES `invoice_drafts`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_company_id_branch_id_fkey` FOREIGN KEY (`company_id`, `branch_id`) REFERENCES `branches`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_company_id_customer_id_fkey` FOREIGN KEY (`company_id`, `customer_id`) REFERENCES `customers`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoice_items` ADD CONSTRAINT `invoice_items_company_id_invoice_id_fkey` FOREIGN KEY (`company_id`, `invoice_id`) REFERENCES `invoices`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoice_items` ADD CONSTRAINT `invoice_items_company_id_product_id_fkey` FOREIGN KEY (`company_id`, `product_id`) REFERENCES `products`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `invoice_discount_claims` ADD CONSTRAINT `invoice_discount_claims_company_id_invoice_id_fkey` FOREIGN KEY (`company_id`, `invoice_id`) REFERENCES `invoices`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ── Locks on issued documents (SEC-IN-4, DB-2): these stop even the schema owner ──

CREATE TRIGGER `trg_invoices_guard` BEFORE UPDATE ON `invoices` FOR EACH ROW
BEGIN
  IF NOT (
    CAST(OLD.`id` AS BINARY) <=> CAST(NEW.`id` AS BINARY)
    AND CAST(OLD.`company_id` AS BINARY) <=> CAST(NEW.`company_id` AS BINARY)
    AND CAST(OLD.`branch_id` AS BINARY) <=> CAST(NEW.`branch_id` AS BINARY)
    AND CAST(OLD.`doc_type` AS BINARY) <=> CAST(NEW.`doc_type` AS BINARY)
    AND CAST(OLD.`serial_number` AS BINARY) <=> CAST(NEW.`serial_number` AS BINARY)
    AND CAST(OLD.`serial_no` AS BINARY) <=> CAST(NEW.`serial_no` AS BINARY)
    AND CAST(OLD.`source` AS BINARY) <=> CAST(NEW.`source` AS BINARY)
    AND CAST(OLD.`pos_reference` AS BINARY) <=> CAST(NEW.`pos_reference` AS BINARY)
    AND CAST(OLD.`request_hash` AS BINARY) <=> CAST(NEW.`request_hash` AS BINARY)
    AND CAST(OLD.`api_client_id` AS BINARY) <=> CAST(NEW.`api_client_id` AS BINARY)
    AND CAST(OLD.`replaces_manual_invoice_no` AS BINARY) <=> CAST(NEW.`replaces_manual_invoice_no` AS BINARY)
    AND CAST(OLD.`replaces_manual_invoice_date` AS BINARY) <=> CAST(NEW.`replaces_manual_invoice_date` AS BINARY)
    AND CAST(OLD.`sale_at` AS BINARY) <=> CAST(NEW.`sale_at` AS BINARY)
    AND CAST(OLD.`issued_at` AS BINARY) <=> CAST(NEW.`issued_at` AS BINARY)
    AND CAST(OLD.`references_invoice_id` AS BINARY) <=> CAST(NEW.`references_invoice_id` AS BINARY)
    AND CAST(OLD.`seller_registered_name` AS BINARY) <=> CAST(NEW.`seller_registered_name` AS BINARY)
    AND CAST(OLD.`seller_trade_name` AS BINARY) <=> CAST(NEW.`seller_trade_name` AS BINARY)
    AND CAST(OLD.`seller_business_style` AS BINARY) <=> CAST(NEW.`seller_business_style` AS BINARY)
    AND CAST(OLD.`seller_tin` AS BINARY) <=> CAST(NEW.`seller_tin` AS BINARY)
    AND CAST(OLD.`seller_branch_code` AS BINARY) <=> CAST(NEW.`seller_branch_code` AS BINARY)
    AND CAST(OLD.`seller_address` AS BINARY) <=> CAST(NEW.`seller_address` AS BINARY)
    AND CAST(OLD.`seller_vat_registered` AS BINARY) <=> CAST(NEW.`seller_vat_registered` AS BINARY)
    AND CAST(OLD.`permit_no` AS BINARY) <=> CAST(NEW.`permit_no` AS BINARY)
    AND CAST(OLD.`permit_date` AS BINARY) <=> CAST(NEW.`permit_date` AS BINARY)
    AND CAST(OLD.`series_from` AS BINARY) <=> CAST(NEW.`series_from` AS BINARY)
    AND CAST(OLD.`series_to` AS BINARY) <=> CAST(NEW.`series_to` AS BINARY)
    AND CAST(OLD.`customer_id` AS BINARY) <=> CAST(NEW.`customer_id` AS BINARY)
    AND CAST(OLD.`buyer_name` AS BINARY) <=> CAST(NEW.`buyer_name` AS BINARY)
    AND CAST(OLD.`buyer_address` AS BINARY) <=> CAST(NEW.`buyer_address` AS BINARY)
    AND CAST(OLD.`buyer_branch_code` AS BINARY) <=> CAST(NEW.`buyer_branch_code` AS BINARY)
    AND CAST(OLD.`buyer_tin_enc` AS BINARY) <=> CAST(NEW.`buyer_tin_enc` AS BINARY)
    AND CAST(OLD.`buyer_tin_bidx` AS BINARY) <=> CAST(NEW.`buyer_tin_bidx` AS BINARY)
    AND CAST(OLD.`notes` AS BINARY) <=> CAST(NEW.`notes` AS BINARY)
    AND CAST(OLD.`gross_amount` AS BINARY) <=> CAST(NEW.`gross_amount` AS BINARY)
    AND CAST(OLD.`regular_discount` AS BINARY) <=> CAST(NEW.`regular_discount` AS BINARY)
    AND CAST(OLD.`special_discount` AS BINARY) <=> CAST(NEW.`special_discount` AS BINARY)
    AND CAST(OLD.`vat_removed` AS BINARY) <=> CAST(NEW.`vat_removed` AS BINARY)
    AND CAST(OLD.`vatable_sales` AS BINARY) <=> CAST(NEW.`vatable_sales` AS BINARY)
    AND CAST(OLD.`vat_amount` AS BINARY) <=> CAST(NEW.`vat_amount` AS BINARY)
    AND CAST(OLD.`vat_exempt_sales` AS BINARY) <=> CAST(NEW.`vat_exempt_sales` AS BINARY)
    AND CAST(OLD.`zero_rated_sales` AS BINARY) <=> CAST(NEW.`zero_rated_sales` AS BINARY)
    AND CAST(OLD.`total_amount_due` AS BINARY) <=> CAST(NEW.`total_amount_due` AS BINARY)
    AND CAST(OLD.`vat_rate` AS BINARY) <=> CAST(NEW.`vat_rate` AS BINARY)
    AND CAST(OLD.`content_hash` AS BINARY) <=> CAST(NEW.`content_hash` AS BINARY)
    AND CAST(OLD.`software_version` AS BINARY) <=> CAST(NEW.`software_version` AS BINARY)
    AND CAST(OLD.`software_release` AS BINARY) <=> CAST(NEW.`software_release` AS BINARY)
    AND CAST(OLD.`created_at` AS BINARY) <=> CAST(NEW.`created_at` AS BINARY)
    AND CAST(OLD.`created_by` AS BINARY) <=> CAST(NEW.`created_by` AS BINARY)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoices: a locked column cannot change';
  END IF;
  IF NOT (OLD.status = 'issued' AND NEW.status = 'cancelled' AND NEW.status_changed_at IS NOT NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoices: the only status change is issued to cancelled';
  END IF;
END;
CREATE TRIGGER `trg_eis_documents_guard` BEFORE UPDATE ON `eis_documents` FOR EACH ROW
BEGIN
  IF NOT (
    CAST(OLD.`id` AS BINARY) <=> CAST(NEW.`id` AS BINARY)
    AND CAST(OLD.`company_id` AS BINARY) <=> CAST(NEW.`company_id` AS BINARY)
    AND CAST(OLD.`document_type` AS BINARY) <=> CAST(NEW.`document_type` AS BINARY)
    AND CAST(OLD.`document_id` AS BINARY) <=> CAST(NEW.`document_id` AS BINARY)
    AND CAST(OLD.`trans_class` AS BINARY) <=> CAST(NEW.`trans_class` AS BINARY)
    AND CAST(OLD.`eis_unique_id` AS BINARY) <=> CAST(NEW.`eis_unique_id` AS BINARY)
    AND CAST(OLD.`original_eis_unique_id` AS BINARY) <=> CAST(NEW.`original_eis_unique_id` AS BINARY)
    AND CAST(OLD.`sales_amount` AS BINARY) <=> CAST(NEW.`sales_amount` AS BINARY)
    AND CAST(OLD.`vat_amount` AS BINARY) <=> CAST(NEW.`vat_amount` AS BINARY)
    AND CAST(OLD.`total_amount` AS BINARY) <=> CAST(NEW.`total_amount` AS BINARY)
    AND CAST(OLD.`content_hash` AS BINARY) <=> CAST(NEW.`content_hash` AS BINARY)
    AND CAST(OLD.`created_at` AS BINARY) <=> CAST(NEW.`created_at` AS BINARY)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'eis_documents: a locked column cannot change';
  END IF;
END;
CREATE TRIGGER `trg_invoices_no_delete` BEFORE DELETE ON `invoices` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoices cannot be changed or deleted';
CREATE TRIGGER `trg_eis_documents_no_delete` BEFORE DELETE ON `eis_documents` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'eis_documents cannot be changed or deleted';
CREATE TRIGGER `trg_invoice_items_no_update` BEFORE UPDATE ON `invoice_items` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_items cannot be changed or deleted';
CREATE TRIGGER `trg_invoice_items_no_delete` BEFORE DELETE ON `invoice_items` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_items cannot be changed or deleted';
CREATE TRIGGER `trg_invoice_discount_claims_no_update` BEFORE UPDATE ON `invoice_discount_claims` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_discount_claims cannot be changed or deleted';
CREATE TRIGGER `trg_invoice_discount_claims_no_delete` BEFORE DELETE ON `invoice_discount_claims` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_discount_claims cannot be changed or deleted';
CREATE TRIGGER `trg_cancellations_no_update` BEFORE UPDATE ON `cancellations` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'cancellations cannot be changed or deleted';
CREATE TRIGGER `trg_cancellations_no_delete` BEFORE DELETE ON `cancellations` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'cancellations cannot be changed or deleted';
CREATE TRIGGER `trg_document_files_no_update` BEFORE UPDATE ON `document_files` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'document_files cannot be changed or deleted';
CREATE TRIGGER `trg_document_files_no_delete` BEFORE DELETE ON `document_files` FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'document_files cannot be changed or deleted';
CREATE TRIGGER `trg_invoices_new` BEFORE INSERT ON `invoices` FOR EACH ROW
BEGIN
  IF NEW.status <> 'issued' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a new invoice starts as issued';
  END IF;
END;
