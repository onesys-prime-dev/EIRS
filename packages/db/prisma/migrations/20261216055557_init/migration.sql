-- CreateTable
CREATE TABLE `companies` (
    `id` CHAR(36) NOT NULL,
    `registered_name` VARCHAR(255) NOT NULL,
    `trade_name` VARCHAR(255) NULL,
    `tin` CHAR(9) NOT NULL,
    `head_office_branch_code` CHAR(5) NOT NULL,
    `rdo_code` VARCHAR(5) NOT NULL,
    `address_line` VARCHAR(255) NOT NULL,
    `barangay` VARCHAR(100) NULL,
    `city` VARCHAR(100) NOT NULL,
    `province` VARCHAR(100) NOT NULL,
    `zip` VARCHAR(10) NOT NULL,
    `vat_registered` BOOLEAN NOT NULL,
    `business_style` VARCHAR(255) NULL,
    `pti_number` VARCHAR(50) NULL,
    `pti_date` DATE NULL,
    `eis_cert_number` CHAR(8) NULL,
    `acknowledgement_cert_no` VARCHAR(50) NULL,
    `acknowledgement_cert_date` DATE NULL,
    `permit_to_transmit_no` VARCHAR(50) NULL,
    `ptt_date` DATE NULL,
    `bir_environment` ENUM('fake', 'certification', 'live') NOT NULL DEFAULT 'fake',
    `access_mode` ENUM('active', 'read_only', 'closed') NOT NULL DEFAULT 'active',
    `sandbox_of` CHAR(36) NULL,
    `production_key` VARCHAR(14) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    INDEX `companies_sandbox_of_idx`(`sandbox_of`),
    UNIQUE INDEX `uq_companies_production_key`(`production_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `branches` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `branch_code` CHAR(5) NOT NULL,
    `name` VARCHAR(255) NOT NULL,
    `address_line` VARCHAR(255) NOT NULL,
    `barangay` VARCHAR(100) NULL,
    `city` VARCHAR(100) NOT NULL,
    `province` VARCHAR(100) NOT NULL,
    `zip` VARCHAR(10) NOT NULL,
    `is_head_office` BOOLEAN NOT NULL DEFAULT false,
    `status` ENUM('active', 'inactive') NOT NULL DEFAULT 'active',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    UNIQUE INDEX `branches_company_id_branch_code_key`(`company_id`, `branch_code`),
    UNIQUE INDEX `branches_company_id_id_key`(`company_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `document_series` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `branch_id` CHAR(36) NOT NULL,
    `doc_type` ENUM('INVOICE', 'CREDIT_MEMO', 'DEBIT_MEMO') NOT NULL,
    `prefix` VARCHAR(10) NOT NULL DEFAULT '',
    `padding` TINYINT NOT NULL,
    `start_number` BIGINT NOT NULL,
    `end_number` BIGINT NULL,
    `next_number` BIGINT NOT NULL,
    `first_used_at` DATETIME(3) NULL,
    `status` ENUM('active', 'closed') NOT NULL DEFAULT 'active',
    `active_flag` TINYINT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    INDEX `document_series_branch_id_idx`(`branch_id`),
    UNIQUE INDEX `uq_series_one_active`(`company_id`, `branch_id`, `doc_type`, `active_flag`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `users` (
    `id` CHAR(36) NOT NULL,
    `email` VARCHAR(254) NOT NULL,
    `name` VARCHAR(255) NOT NULL,
    `password_hash` VARCHAR(255) NULL,
    `password_changed_at` DATETIME(3) NULL,
    `mfa_secret` VARBINARY(255) NULL,
    `mfa_enabled_at` DATETIME(3) NULL,
    `status` ENUM('invited', 'active', 'deactivated') NOT NULL DEFAULT 'invited',
    `failed_logins` SMALLINT NOT NULL DEFAULT 0,
    `locked_until` DATETIME(3) NULL,
    `last_login_at` DATETIME(3) NULL,
    `is_platform_staff` BOOLEAN NOT NULL DEFAULT false,
    `platform_role_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    UNIQUE INDEX `users_email_key`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `roles` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(50) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `scope` ENUM('company', 'platform') NOT NULL,

    UNIQUE INDEX `roles_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `permissions` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(100) NOT NULL,
    `description` VARCHAR(255) NOT NULL,

    UNIQUE INDEX `permissions_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `role_permissions` (
    `role_id` CHAR(36) NOT NULL,
    `permission_id` CHAR(36) NOT NULL,

    INDEX `role_permissions_permission_id_idx`(`permission_id`),
    PRIMARY KEY (`role_id`, `permission_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_memberships` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `role_id` CHAR(36) NOT NULL,
    `branch_id` CHAR(36) NULL,
    `status` ENUM('active', 'deactivated') NOT NULL DEFAULT 'active',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    INDEX `user_memberships_company_id_idx`(`company_id`),
    INDEX `user_memberships_role_id_idx`(`role_id`),
    INDEX `user_memberships_branch_id_idx`(`branch_id`),
    UNIQUE INDEX `user_memberships_user_id_company_id_key`(`user_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sessions` (
    `id_hash` BINARY(32) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `active_company_id` CHAR(36) NULL,
    `mfa_passed` BOOLEAN NOT NULL DEFAULT false,
    `csrf_secret` BINARY(32) NOT NULL,
    `step_up_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_seen_at` DATETIME(3) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `revoked_at` DATETIME(3) NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(255) NULL,

    INDEX `sessions_user_id_idx`(`user_id`),
    INDEX `sessions_expires_at_idx`(`expires_at`),
    PRIMARY KEY (`id_hash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `mfa_recovery_codes` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `code_hash` BINARY(32) NOT NULL,
    `used_at` DATETIME(3) NULL,

    UNIQUE INDEX `mfa_recovery_codes_user_id_code_hash_key`(`user_id`, `code_hash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_tokens` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `purpose` ENUM('invite', 'password_reset') NOT NULL,
    `token_hash` BINARY(32) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NOT NULL,
    `used_at` DATETIME(3) NULL,

    UNIQUE INDEX `user_tokens_token_hash_key`(`token_hash`),
    INDEX `user_tokens_user_id_idx`(`user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `support_grants` (
    `id` CHAR(36) NOT NULL,
    `staff_user_id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `ticket_ref` VARCHAR(50) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `approved_by` CHAR(36) NULL,
    `starts_at` DATETIME(3) NULL,
    `ends_at` DATETIME(3) NULL,
    `revoked_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    INDEX `support_grants_company_id_idx`(`company_id`),
    INDEX `support_grants_staff_user_id_idx`(`staff_user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `company_id` CHAR(36) NULL,
    `company_key` VARCHAR(36) NOT NULL,
    `seq` BIGINT NOT NULL,
    `occurred_at` DATETIME(3) NOT NULL,
    `actor_type` ENUM('user', 'api_client', 'system', 'staff') NOT NULL,
    `actor_id` CHAR(36) NULL,
    `actor_name` VARCHAR(255) NOT NULL,
    `role_code` VARCHAR(50) NULL,
    `support_grant_id` CHAR(36) NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(255) NULL,
    `request_id` CHAR(36) NULL,
    `module` VARCHAR(50) NOT NULL,
    `action` VARCHAR(100) NOT NULL,
    `entity_type` VARCHAR(50) NULL,
    `entity_id` CHAR(36) NULL,
    `before_json` JSON NULL,
    `after_json` JSON NULL,
    `prev_hash` BINARY(32) NOT NULL,
    `row_hash` BINARY(32) NOT NULL,

    INDEX `audit_logs_company_id_occurred_at_idx`(`company_id`, `occurred_at`),
    INDEX `audit_logs_company_id_entity_type_entity_id_idx`(`company_id`, `entity_type`, `entity_id`),
    INDEX `audit_logs_company_id_actor_id_occurred_at_idx`(`company_id`, `actor_id`, `occurred_at`),
    UNIQUE INDEX `audit_logs_company_key_seq_key`(`company_key`, `seq`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_chain_heads` (
    `company_key` VARCHAR(36) NOT NULL,
    `last_seq` BIGINT NOT NULL,
    `last_hash` BINARY(32) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`company_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_anchors` (
    `id` CHAR(36) NOT NULL,
    `company_key` VARCHAR(36) NOT NULL,
    `seq` BIGINT NOT NULL,
    `row_hash` BINARY(32) NOT NULL,
    `signature` VARBINARY(64) NOT NULL,
    `key_id` VARCHAR(50) NOT NULL,
    `anchored_at` DATETIME(3) NOT NULL,
    `external_location` VARCHAR(500) NULL,

    INDEX `audit_anchors_company_key_seq_idx`(`company_key`, `seq`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `system_settings` (
    `key` VARCHAR(100) NOT NULL,
    `value` TEXT NOT NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_by` CHAR(36) NULL,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `key_versions` (
    `id` CHAR(36) NOT NULL,
    `purpose` ENUM('field', 'blind_index', 'api_pepper', 'audit_anchor') NOT NULL,
    `version` INTEGER NOT NULL,
    `status` ENUM('active', 'retiring', 'retired') NOT NULL DEFAULT 'active',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `retired_at` DATETIME(3) NULL,

    UNIQUE INDEX `key_versions_purpose_version_key`(`purpose`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `backup_runs` (
    `id` CHAR(36) NOT NULL,
    `kind` ENUM('binlog', 'full', 'snapshot', 'files') NOT NULL,
    `started_at` DATETIME(3) NOT NULL,
    `finished_at` DATETIME(3) NULL,
    `size_bytes` BIGINT NULL,
    `sha256` BINARY(32) NULL,
    `location` VARCHAR(500) NULL,
    `status` ENUM('running', 'ok', 'failed') NOT NULL,
    `error` VARCHAR(1000) NULL,

    INDEX `backup_runs_kind_started_at_idx`(`kind`, `started_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `licenses` (
    `id` CHAR(36) NOT NULL,
    `license_file` TEXT NOT NULL,
    `license_id` VARCHAR(50) NOT NULL,
    `plan` VARCHAR(50) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `last_check_at` DATETIME(3) NULL,
    `last_check_ok_at` DATETIME(3) NULL,
    `status` ENUM('valid', 'grace', 'lapsed') NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `companies` ADD CONSTRAINT `companies_sandbox_of_fkey` FOREIGN KEY (`sandbox_of`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `branches` ADD CONSTRAINT `branches_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `document_series` ADD CONSTRAINT `document_series_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `document_series` ADD CONSTRAINT `document_series_company_id_branch_id_fkey` FOREIGN KEY (`company_id`, `branch_id`) REFERENCES `branches`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `users` ADD CONSTRAINT `users_platform_role_id_fkey` FOREIGN KEY (`platform_role_id`) REFERENCES `roles`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `role_permissions` ADD CONSTRAINT `role_permissions_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `role_permissions` ADD CONSTRAINT `role_permissions_permission_id_fkey` FOREIGN KEY (`permission_id`) REFERENCES `permissions`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `user_memberships` ADD CONSTRAINT `user_memberships_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `user_memberships` ADD CONSTRAINT `user_memberships_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `user_memberships` ADD CONSTRAINT `user_memberships_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `user_memberships` ADD CONSTRAINT `user_memberships_branch_id_fkey` FOREIGN KEY (`branch_id`) REFERENCES `branches`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `mfa_recovery_codes` ADD CONSTRAINT `mfa_recovery_codes_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `user_tokens` ADD CONSTRAINT `user_tokens_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `support_grants` ADD CONSTRAINT `support_grants_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- -- ───────── Raw SQL that Prisma cannot express (data-model §1, §12) ─────────

-- One production company per TIN + head-office branch code; sandboxes are exempt.
ALTER TABLE `companies`
  MODIFY `production_key` VARCHAR(14)
  AS (IF(`sandbox_of` IS NULL, CONCAT(`tin`, `head_office_branch_code`), NULL)) STORED NULL;

-- One active series per company, branch and document type.
ALTER TABLE `document_series`
  MODIFY `active_flag` TINYINT AS (IF(`status` = 'active', 1, NULL)) STORED NULL;

-- Audit trail: insert-only, even for the schema owner (SEC-DB-3).
CREATE TRIGGER `trg_audit_logs_no_update` BEFORE UPDATE ON `audit_logs` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is insert-only';
CREATE TRIGGER `trg_audit_logs_no_delete` BEFORE DELETE ON `audit_logs` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is insert-only';
CREATE TRIGGER `trg_audit_anchors_no_update` BEFORE UPDATE ON `audit_anchors` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_anchors is insert-only';
CREATE TRIGGER `trg_audit_anchors_no_delete` BEFORE DELETE ON `audit_anchors` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_anchors is insert-only';

-- Chain heads only move forward and are never removed.
CREATE TRIGGER `trg_audit_chain_heads_forward` BEFORE UPDATE ON `audit_chain_heads` FOR EACH ROW
BEGIN
  IF NEW.`company_key` <> OLD.`company_key` OR NEW.`last_seq` <= OLD.`last_seq` THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit chain head can only move forward';
  END IF;
END;
CREATE TRIGGER `trg_audit_chain_heads_no_delete` BEFORE DELETE ON `audit_chain_heads` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit chain heads cannot be deleted';

-- Number series: identity never changes; the counter never goes down; format is fixed after first use.
CREATE TRIGGER `trg_document_series_guard` BEFORE UPDATE ON `document_series` FOR EACH ROW
BEGIN
  IF NEW.`company_id` <> OLD.`company_id` OR NEW.`branch_id` <> OLD.`branch_id`
     OR NEW.`doc_type` <> OLD.`doc_type` THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'series company, branch and type cannot change';
  END IF;
  IF NEW.`next_number` < OLD.`next_number` THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'series next_number cannot go down';
  END IF;
  IF OLD.`first_used_at` IS NOT NULL AND (
       NOT (NEW.`prefix` <=> OLD.`prefix`) OR NOT (NEW.`padding` <=> OLD.`padding`)
       OR NOT (NEW.`start_number` <=> OLD.`start_number`)
       OR NOT (NEW.`first_used_at` <=> OLD.`first_used_at`)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'series format is fixed after first use';
  END IF;
  IF OLD.`status` = 'closed' AND NEW.`status` = 'active' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'a closed series cannot be reopened';
  END IF;
END;
CREATE TRIGGER `trg_document_series_no_delete` BEFORE DELETE ON `document_series` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'number series cannot be deleted';
