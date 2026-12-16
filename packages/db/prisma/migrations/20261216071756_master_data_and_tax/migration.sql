-- CreateTable
CREATE TABLE `customers` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `code` VARCHAR(50) NULL,
    `name` VARCHAR(255) NOT NULL,
    `tin_enc` VARBINARY(512) NULL,
    `tin_bidx` BINARY(32) NULL,
    `branch_code` CHAR(5) NULL,
    `address_line` VARCHAR(255) NULL,
    `barangay` VARCHAR(100) NULL,
    `city` VARCHAR(100) NULL,
    `province` VARCHAR(100) NULL,
    `zip` VARCHAR(10) NULL,
    `category` ENUM('individual', 'business', 'government') NOT NULL,
    `email` VARCHAR(254) NULL,
    `status` ENUM('active', 'inactive') NOT NULL DEFAULT 'active',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    INDEX `customers_company_id_name_idx`(`company_id`, `name`),
    UNIQUE INDEX `customers_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `customers_company_id_tin_bidx_branch_code_key`(`company_id`, `tin_bidx`, `branch_code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `products` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `code` VARCHAR(50) NOT NULL,
    `description` VARCHAR(500) NOT NULL,
    `unit` VARCHAR(20) NOT NULL,
    `unit_price` DECIMAL(18, 4) NOT NULL,
    `price_includes_vat` BOOLEAN NOT NULL,
    `tax_type` ENUM('VATABLE', 'EXEMPT', 'ZERO_RATED') NOT NULL,
    `discount_flags` JSON NOT NULL,
    `status` ENUM('active', 'inactive') NOT NULL DEFAULT 'active',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    INDEX `products_company_id_description_idx`(`company_id`, `description`(100)),
    UNIQUE INDEX `products_company_id_code_key`(`company_id`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tax_rates` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NULL,
    `vat_rate` DECIMAL(7, 6) NOT NULL,
    `effective_from` DATE NOT NULL,
    `approved_by` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,

    UNIQUE INDEX `tax_rates_company_id_effective_from_key`(`company_id`, `effective_from`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `discount_rules` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NULL,
    `category` ENUM('SC', 'PWD', 'NAC', 'SP', 'SC_BNPC', 'PWD_BNPC') NOT NULL,
    `rate` DECIMAL(7, 6) NOT NULL,
    `vat_exempt` BOOLEAN NOT NULL,
    `eligible_flag` VARCHAR(30) NOT NULL,
    `excluded_flags` JSON NOT NULL,
    `cap_amount` DECIMAL(18, 2) NULL,
    `effective_from` DATE NOT NULL,
    `active` BOOLEAN NOT NULL DEFAULT false,
    `approved_by` CHAR(36) NULL,
    `approved_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,

    UNIQUE INDEX `discount_rules_company_id_category_effective_from_key`(`company_id`, `category`, `effective_from`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `customers` ADD CONSTRAINT `customers_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `products` ADD CONSTRAINT `products_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tax_rates` ADD CONSTRAINT `tax_rates_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `discount_rules` ADD CONSTRAINT `discount_rules_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Range checks on rates.
ALTER TABLE `tax_rates` ADD CONSTRAINT `chk_tax_rates_rate` CHECK (`vat_rate` >= 0 AND `vat_rate` <= 1);
ALTER TABLE `discount_rules` ADD CONSTRAINT `chk_discount_rules_rate` CHECK (`rate` >= 0 AND `rate` <= 1);

-- VAT rates are added, never edited (data-model §3).
CREATE TRIGGER `trg_tax_rates_no_update` BEFORE UPDATE ON `tax_rates` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'tax_rates are added, never edited';
CREATE TRIGGER `trg_tax_rates_no_delete` BEFORE DELETE ON `tax_rates` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'tax_rates cannot be deleted';

-- Discount rules: a system default (no company) is never active and never changes; a company
-- rule changes only its approval fields; no rule is deleted.
CREATE TRIGGER `trg_discount_rules_system_inactive` BEFORE INSERT ON `discount_rules` FOR EACH ROW
BEGIN
  IF NEW.`company_id` IS NULL AND NEW.`active` THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'system discount rules cannot be active';
  END IF;
END;
CREATE TRIGGER `trg_discount_rules_guard` BEFORE UPDATE ON `discount_rules` FOR EACH ROW
BEGIN
  IF OLD.`company_id` IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'system discount rules cannot change';
  END IF;
  IF NOT (NEW.`company_id` <=> OLD.`company_id` AND NEW.`category` <=> OLD.`category`
      AND NEW.`rate` <=> OLD.`rate` AND NEW.`vat_exempt` <=> OLD.`vat_exempt`
      AND NEW.`eligible_flag` <=> OLD.`eligible_flag`
      AND NEW.`excluded_flags` <=> OLD.`excluded_flags`
      AND NEW.`cap_amount` <=> OLD.`cap_amount`
      AND NEW.`effective_from` <=> OLD.`effective_from`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'only approval fields of a discount rule can change';
  END IF;
END;
CREATE TRIGGER `trg_discount_rules_no_delete` BEFORE DELETE ON `discount_rules` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'discount rules cannot be deleted';
