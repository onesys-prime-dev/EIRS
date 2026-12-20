-- CreateTable
CREATE TABLE `bir_sessions` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `environment` ENUM('fake', 'certification', 'live') NOT NULL,
    `accreditation_id` VARCHAR(100) NOT NULL,
    `application_id` VARCHAR(100) NOT NULL,
    `session_key_enc` VARBINARY(400) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `bir_sessions_accreditation_id_application_id_idx`(`accreditation_id`, `application_id`),
    UNIQUE INDEX `bir_sessions_company_id_environment_key`(`company_id`, `environment`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

