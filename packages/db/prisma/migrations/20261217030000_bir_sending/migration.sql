-- CreateTable
CREATE TABLE `bir_credentials` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `environment` ENUM('fake', 'certification', 'live') NOT NULL,
    `version` SMALLINT NOT NULL,
    `application_id` VARCHAR(100) NOT NULL,
    `user_id` VARCHAR(100) NOT NULL,
    `app_key_enc` VARBINARY(400) NOT NULL,
    `password_enc` VARBINARY(400) NOT NULL,
    `signing_key_enc` VARBINARY(8000) NOT NULL,
    `bir_public_key` TEXT NOT NULL,
    `eis_key_id` VARCHAR(100) NOT NULL,
    `valid_from` DATE NULL,
    `valid_to` DATE NULL,
    `status` ENUM('active', 'revoked') NOT NULL DEFAULT 'active',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,

    UNIQUE INDEX `bir_credentials_company_id_environment_version_key`(`company_id`, `environment`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `transmission_batches` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `environment` ENUM('fake', 'certification', 'live') NOT NULL,
    `submit_id` VARCHAR(64) NOT NULL,
    `bir_batch_reference` VARCHAR(100) NULL,
    `doc_count` SMALLINT NOT NULL,
    `request_sha256` BINARY(32) NOT NULL,
    `http_status` SMALLINT NULL,
    `response_code` VARCHAR(20) NULL,
    `status` ENUM('submitted', 'resolved', 'failed') NOT NULL DEFAULT 'submitted',
    `submitted_at` DATETIME(3) NOT NULL,
    `next_inquiry_at` DATETIME(3) NULL,
    `inquiries` SMALLINT NOT NULL DEFAULT 0,

    UNIQUE INDEX `transmission_batches_submit_id_key`(`submit_id`),
    INDEX `transmission_batches_company_id_status_next_inquiry_at_idx`(`company_id`, `status`, `next_inquiry_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `transmissions` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `eis_document_id` CHAR(36) NOT NULL,
    `batch_id` CHAR(36) NULL,
    `attempt_no` SMALLINT NOT NULL,
    `payload_sha256` BINARY(32) NOT NULL,
    `status` ENUM('sent', 'accepted', 'rejected', 'duplicate', 'unknown', 'error') NOT NULL DEFAULT 'sent',
    `result_code` VARCHAR(20) NULL,
    `result_message` VARCHAR(500) NULL,
    `bir_reference` VARCHAR(100) NULL,
    `sent_at` DATETIME(3) NOT NULL,
    `result_at` DATETIME(3) NULL,

    INDEX `transmissions_company_id_batch_id_idx`(`company_id`, `batch_id`),
    UNIQUE INDEX `transmissions_eis_document_id_attempt_no_key`(`eis_document_id`, `attempt_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `system_status` (
    `key` VARCHAR(100) NOT NULL,
    `company_id` CHAR(36) NULL,
    `status` ENUM('online', 'offline', 'degraded') NOT NULL,
    `last_ok_at` DATETIME(3) NULL,
    `last_error_at` DATETIME(3) NULL,
    `detail` JSON NULL,
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `system_status_company_id_idx`(`company_id`),
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `alerts` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NULL,
    `type` VARCHAR(50) NOT NULL,
    `severity` ENUM('SEV1', 'SEV2', 'SEV3', 'SEV4') NOT NULL,
    `message` VARCHAR(500) NOT NULL,
    `detail` JSON NULL,
    `dedupe_key` VARCHAR(150) NOT NULL,
    `created_at` DATETIME(3) NOT NULL,
    `acknowledged_by` CHAR(36) NULL,
    `acknowledged_at` DATETIME(3) NULL,
    `resolved_at` DATETIME(3) NULL,

    INDEX `alerts_company_id_resolved_at_created_at_idx`(`company_id`, `resolved_at`, `created_at`),
    UNIQUE INDEX `alerts_company_id_dedupe_key_key`(`company_id`, `dedupe_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

