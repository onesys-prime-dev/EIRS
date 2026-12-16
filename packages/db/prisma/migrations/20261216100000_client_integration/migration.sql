-- AlterTable
ALTER TABLE `memos` ADD COLUMN `pos_reference` VARCHAR(100) NULL,
    ADD COLUMN `request_hash` BINARY(32) NULL;

-- CreateTable
CREATE TABLE `api_clients` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `branch_id` CHAR(36) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `key_id` CHAR(16) NOT NULL,
    `secret_hash` BINARY(32) NOT NULL,
    `secret_last4` CHAR(4) NOT NULL,
    `environment` ENUM('test', 'live') NOT NULL,
    `allowed_actions` JSON NOT NULL,
    `ip_allowlist` JSON NULL,
    `rate_limit_per_min` INTEGER NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `last_used_at` DATETIME(3) NULL,
    `revoked_at` DATETIME(3) NULL,
    `notified_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    UNIQUE INDEX `api_clients_key_id_key`(`key_id`),
    INDEX `api_clients_company_id_idx`(`company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `webhooks` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `url` VARCHAR(500) NOT NULL,
    `secret_enc` VARBINARY(200) NOT NULL,
    `events` JSON NOT NULL,
    `allow_private_network` BOOLEAN NOT NULL DEFAULT false,
    `status` ENUM('active', 'disabled') NOT NULL DEFAULT 'active',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    UNIQUE INDEX `webhooks_company_id_id_key`(`company_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `webhook_deliveries` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `webhook_id` CHAR(36) NOT NULL,
    `event_id` CHAR(36) NOT NULL,
    `event_type` VARCHAR(50) NOT NULL,
    `payload` JSON NOT NULL,
    `attempt` SMALLINT NOT NULL DEFAULT 0,
    `status` ENUM('pending', 'delivered', 'failed') NOT NULL DEFAULT 'pending',
    `response_status` SMALLINT NULL,
    `next_attempt_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL,
    `delivered_at` DATETIME(3) NULL,

    INDEX `webhook_deliveries_status_next_attempt_at_idx`(`status`, `next_attempt_at`),
    INDEX `webhook_deliveries_company_id_webhook_id_created_at_idx`(`company_id`, `webhook_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `import_jobs` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `branch_id` CHAR(36) NOT NULL,
    `original_name` VARCHAR(255) NOT NULL,
    `file_sha256` BINARY(32) NOT NULL,
    `status` ENUM('queued', 'processing', 'done', 'failed') NOT NULL DEFAULT 'queued',
    `rows_total` INTEGER NOT NULL,
    `rows_issued` INTEGER NOT NULL DEFAULT 0,
    `rows_rejected` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NOT NULL,
    `finished_at` DATETIME(3) NULL,

    INDEX `import_jobs_company_id_created_at_idx`(`company_id`, `created_at`),
    INDEX `import_jobs_status_idx`(`status`),
    UNIQUE INDEX `import_jobs_company_id_id_key`(`company_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `import_rows` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `import_job_id` CHAR(36) NOT NULL,
    `row_no` INTEGER NOT NULL,
    `pos_reference` VARCHAR(100) NOT NULL,
    `data_enc` VARBINARY(4000) NULL,
    `status` ENUM('pending', 'issued', 'duplicate', 'rejected') NOT NULL DEFAULT 'pending',
    `invoice_id` CHAR(36) NULL,
    `error_code` VARCHAR(50) NULL,
    `error_message` VARCHAR(500) NULL,

    UNIQUE INDEX `import_rows_import_job_id_row_no_key`(`import_job_id`, `row_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `uq_memos_pos_reference` ON `memos`(`company_id`, `pos_reference`);

-- AddForeignKey
ALTER TABLE `api_clients` ADD CONSTRAINT `api_clients_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `api_clients` ADD CONSTRAINT `api_clients_company_id_branch_id_fkey` FOREIGN KEY (`company_id`, `branch_id`) REFERENCES `branches`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `webhooks` ADD CONSTRAINT `webhooks_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `webhook_deliveries` ADD CONSTRAINT `webhook_deliveries_company_id_webhook_id_fkey` FOREIGN KEY (`company_id`, `webhook_id`) REFERENCES `webhooks`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `import_jobs` ADD CONSTRAINT `import_jobs_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `import_jobs` ADD CONSTRAINT `import_jobs_company_id_branch_id_fkey` FOREIGN KEY (`company_id`, `branch_id`) REFERENCES `branches`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `import_rows` ADD CONSTRAINT `import_rows_company_id_import_job_id_fkey` FOREIGN KEY (`company_id`, `import_job_id`) REFERENCES `import_jobs`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


-- The memo guard also locks the new columns.
DROP TRIGGER `trg_memos_guard`;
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
    AND CAST(OLD.`pos_reference` AS BINARY) <=> CAST(NEW.`pos_reference` AS BINARY)
    AND CAST(OLD.`request_hash` AS BINARY) <=> CAST(NEW.`request_hash` AS BINARY)
    AND CAST(OLD.`created_at` AS BINARY) <=> CAST(NEW.`created_at` AS BINARY)
    AND CAST(OLD.`created_by` AS BINARY) <=> CAST(NEW.`created_by` AS BINARY)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memos: a locked column cannot change';
  END IF;
  IF NOT (OLD.status = 'issued' AND NEW.status = 'cancelled' AND NEW.status_changed_at IS NOT NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memos: the only status change is issued to cancelled';
  END IF;
END;
