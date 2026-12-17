-- AlterTable
ALTER TABLE `companies` ADD COLUMN `require_second_approval` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `pending_changes` (
    `id` CHAR(36) NOT NULL,
    `company_id` CHAR(36) NOT NULL,
    `kind` ENUM('bir_credentials', 'bir_environment', 'credit_memo', 'approval_off') NOT NULL,
    `summary` VARCHAR(255) NOT NULL,
    `payload_enc` LONGBLOB NOT NULL,
    `status` ENUM('pending', 'approved', 'rejected', 'failed') NOT NULL DEFAULT 'pending',
    `requested_by` CHAR(36) NOT NULL,
    `requested_at` DATETIME(3) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `decided_by` CHAR(36) NULL,
    `decided_at` DATETIME(3) NULL,
    `decision_note` VARCHAR(500) NULL,

    INDEX `pending_changes_company_id_status_requested_at_idx`(`company_id`, `status`, `requested_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


-- Second lock (SEC-DB-3): the person who asked cannot approve; a decided change stays decided.
CREATE TRIGGER `trg_pending_changes_guard` BEFORE UPDATE ON `pending_changes` FOR EACH ROW
BEGIN
  IF NOT (NEW.id <=> OLD.id AND NEW.company_id <=> OLD.company_id AND NEW.kind <=> OLD.kind
    AND NEW.summary <=> OLD.summary AND CAST(NEW.payload_enc AS BINARY) <=> CAST(OLD.payload_enc AS BINARY)
    AND NEW.requested_by <=> OLD.requested_by AND NEW.requested_at <=> OLD.requested_at
    AND NEW.expires_at <=> OLD.expires_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pending_changes: a locked column cannot change';
  END IF;
  IF OLD.status IN ('rejected', 'failed') OR (OLD.status = 'approved' AND NEW.status <> 'failed') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pending_changes: a decided change stays decided';
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'approved' AND NEW.decided_by <=> OLD.requested_by THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pending_changes: the person who asked cannot approve';
  END IF;
END;

CREATE TRIGGER `trg_pending_changes_no_delete` BEFORE DELETE ON `pending_changes` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pending_changes cannot be deleted';
END;
