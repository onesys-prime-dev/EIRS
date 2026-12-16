-- AlterTable
ALTER TABLE `sessions` ADD COLUMN `webauthn_at` DATETIME(3) NULL,
    ADD COLUMN `webauthn_challenge` VARBINARY(64) NULL,
    ADD COLUMN `webauthn_purpose` VARCHAR(10) NULL;

-- CreateTable
CREATE TABLE `webauthn_credentials` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `credential_id_hash` BINARY(32) NOT NULL,
    `credential_id` VARBINARY(1023) NOT NULL,
    `public_key` VARBINARY(1024) NOT NULL,
    `sign_count` BIGINT NOT NULL DEFAULT 0,
    `transports` VARCHAR(100) NULL,
    `name` VARCHAR(60) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_used_at` DATETIME(3) NULL,

    UNIQUE INDEX `webauthn_credentials_credential_id_hash_key`(`credential_id_hash`),
    INDEX `webauthn_credentials_user_id_idx`(`user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `webauthn_credentials` ADD CONSTRAINT `webauthn_credentials_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

