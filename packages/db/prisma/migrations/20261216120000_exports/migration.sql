-- CreateTable
CREATE TABLE `export_jobs` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `status` ENUM('queued', 'building', 'ready', 'failed', 'expired') NOT NULL DEFAULT 'queued',
    `requested_by` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finished_at` DATETIME(3) NULL,
    `expires_at` DATETIME(3) NULL,
    `downloaded_at` DATETIME(3) NULL,
    `file_sha256` BINARY(32) NULL,
    `zip_sha256` BINARY(32) NULL,
    `zip_size` BIGINT NULL,
    `error` VARCHAR(500) NULL,

    INDEX `export_jobs_company_id_created_at_idx`(`company_id`, `created_at`),
    INDEX `export_jobs_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `export_jobs` ADD CONSTRAINT `export_jobs_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

