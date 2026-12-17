-- Second lock on the sending tables (SEC-DB-3). Written BEGIN ... END so a dump can be restored.

CREATE TRIGGER `trg_bir_credentials_guard` BEFORE UPDATE ON `bir_credentials` FOR EACH ROW
BEGIN
  IF NOT (NEW.id <=> OLD.id AND NEW.company_id <=> OLD.company_id AND NEW.environment <=> OLD.environment
    AND NEW.version <=> OLD.version AND NEW.application_id <=> OLD.application_id
    AND NEW.user_id <=> OLD.user_id AND CAST(NEW.app_key_enc AS BINARY) <=> CAST(OLD.app_key_enc AS BINARY)
    AND CAST(NEW.password_enc AS BINARY) <=> CAST(OLD.password_enc AS BINARY)
    AND CAST(NEW.signing_key_enc AS BINARY) <=> CAST(OLD.signing_key_enc AS BINARY)
    AND CAST(NEW.bir_public_key AS BINARY) <=> CAST(OLD.bir_public_key AS BINARY)
    AND NEW.eis_key_id <=> OLD.eis_key_id AND NEW.valid_from <=> OLD.valid_from
    AND NEW.valid_to <=> OLD.valid_to AND NEW.created_at <=> OLD.created_at
    AND NEW.created_by <=> OLD.created_by) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'bir_credentials: only the status can change';
  END IF;
  IF OLD.status = 'revoked' AND NEW.status <> 'revoked' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'bir_credentials: a revoked credential stays revoked';
  END IF;
END;

CREATE TRIGGER `trg_bir_credentials_no_delete` BEFORE DELETE ON `bir_credentials` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'bir_credentials cannot be deleted';
END;

CREATE TRIGGER `trg_transmission_batches_guard` BEFORE UPDATE ON `transmission_batches` FOR EACH ROW
BEGIN
  IF NOT (NEW.id <=> OLD.id AND NEW.company_id <=> OLD.company_id AND NEW.environment <=> OLD.environment
    AND NEW.submit_id <=> OLD.submit_id AND NEW.doc_count <=> OLD.doc_count
    AND CAST(NEW.request_sha256 AS BINARY) <=> CAST(OLD.request_sha256 AS BINARY)
    AND NEW.submitted_at <=> OLD.submitted_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'transmission_batches: a locked column cannot change';
  END IF;
  IF OLD.status <> 'submitted' AND NEW.status <> OLD.status THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'transmission_batches: a finished batch stays finished';
  END IF;
END;

CREATE TRIGGER `trg_transmission_batches_no_delete` BEFORE DELETE ON `transmission_batches` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'transmission_batches cannot be deleted';
END;

-- A transmission is written when it is sent and answered once: from "sent" to a final value.
CREATE TRIGGER `trg_transmissions_guard` BEFORE UPDATE ON `transmissions` FOR EACH ROW
BEGIN
  IF NOT (NEW.id <=> OLD.id AND NEW.company_id <=> OLD.company_id
    AND NEW.eis_document_id <=> OLD.eis_document_id AND NEW.batch_id <=> OLD.batch_id
    AND NEW.attempt_no <=> OLD.attempt_no
    AND CAST(NEW.payload_sha256 AS BINARY) <=> CAST(OLD.payload_sha256 AS BINARY)
    AND NEW.sent_at <=> OLD.sent_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'transmissions: a locked column cannot change';
  END IF;
  IF OLD.status <> 'sent' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'transmissions: an answered attempt cannot change';
  END IF;
END;

CREATE TRIGGER `trg_transmissions_no_delete` BEFORE DELETE ON `transmissions` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'transmissions cannot be deleted';
END;

CREATE TRIGGER `trg_alerts_guard` BEFORE UPDATE ON `alerts` FOR EACH ROW
BEGIN
  IF NOT (NEW.id <=> OLD.id AND NEW.company_id <=> OLD.company_id AND NEW.type <=> OLD.type
    AND NEW.severity <=> OLD.severity AND NEW.message <=> OLD.message
    AND NEW.dedupe_key <=> OLD.dedupe_key AND NEW.created_at <=> OLD.created_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'alerts: only acknowledgement and resolution can change';
  END IF;
END;

CREATE TRIGGER `trg_alerts_no_delete` BEFORE DELETE ON `alerts` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'alerts cannot be deleted';
END;
