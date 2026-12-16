-- A one-statement trigger sent with its ';' keeps it inside the stored body, and mysqldump then
-- writes a dump that cannot be loaded. Each is made again as BEGIN ... END; nothing else changes.

DROP TRIGGER `trg_audit_anchors_no_delete`;
CREATE TRIGGER `trg_audit_anchors_no_delete` BEFORE DELETE ON `audit_anchors` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_anchors is insert-only';
END;

DROP TRIGGER `trg_audit_anchors_no_update`;
CREATE TRIGGER `trg_audit_anchors_no_update` BEFORE UPDATE ON `audit_anchors` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_anchors is insert-only';
END;

DROP TRIGGER `trg_audit_chain_heads_no_delete`;
CREATE TRIGGER `trg_audit_chain_heads_no_delete` BEFORE DELETE ON `audit_chain_heads` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit chain heads cannot be deleted';
END;

DROP TRIGGER `trg_audit_logs_no_delete`;
CREATE TRIGGER `trg_audit_logs_no_delete` BEFORE DELETE ON `audit_logs` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is insert-only';
END;

DROP TRIGGER `trg_audit_logs_no_update`;
CREATE TRIGGER `trg_audit_logs_no_update` BEFORE UPDATE ON `audit_logs` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is insert-only';
END;

DROP TRIGGER `trg_cancellations_no_delete`;
CREATE TRIGGER `trg_cancellations_no_delete` BEFORE DELETE ON `cancellations` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'cancellations cannot be changed or deleted';
END;

DROP TRIGGER `trg_cancellations_no_update`;
CREATE TRIGGER `trg_cancellations_no_update` BEFORE UPDATE ON `cancellations` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'cancellations cannot be changed or deleted';
END;

DROP TRIGGER `trg_discount_rules_no_delete`;
CREATE TRIGGER `trg_discount_rules_no_delete` BEFORE DELETE ON `discount_rules` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'discount rules cannot be deleted';
END;

DROP TRIGGER `trg_document_files_no_delete`;
CREATE TRIGGER `trg_document_files_no_delete` BEFORE DELETE ON `document_files` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'document_files cannot be changed or deleted';
END;

DROP TRIGGER `trg_document_files_no_update`;
CREATE TRIGGER `trg_document_files_no_update` BEFORE UPDATE ON `document_files` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'document_files cannot be changed or deleted';
END;

DROP TRIGGER `trg_document_series_no_delete`;
CREATE TRIGGER `trg_document_series_no_delete` BEFORE DELETE ON `document_series` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'number series cannot be deleted';
END;

DROP TRIGGER `trg_eis_documents_no_delete`;
CREATE TRIGGER `trg_eis_documents_no_delete` BEFORE DELETE ON `eis_documents` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'eis_documents cannot be changed or deleted';
END;

DROP TRIGGER `trg_invoice_discount_claims_no_delete`;
CREATE TRIGGER `trg_invoice_discount_claims_no_delete` BEFORE DELETE ON `invoice_discount_claims` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_discount_claims cannot be changed or deleted';
END;

DROP TRIGGER `trg_invoice_discount_claims_no_update`;
CREATE TRIGGER `trg_invoice_discount_claims_no_update` BEFORE UPDATE ON `invoice_discount_claims` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_discount_claims cannot be changed or deleted';
END;

DROP TRIGGER `trg_invoice_items_no_delete`;
CREATE TRIGGER `trg_invoice_items_no_delete` BEFORE DELETE ON `invoice_items` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_items cannot be changed or deleted';
END;

DROP TRIGGER `trg_invoice_items_no_update`;
CREATE TRIGGER `trg_invoice_items_no_update` BEFORE UPDATE ON `invoice_items` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_items cannot be changed or deleted';
END;

DROP TRIGGER `trg_invoices_no_delete`;
CREATE TRIGGER `trg_invoices_no_delete` BEFORE DELETE ON `invoices` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoices cannot be changed or deleted';
END;

DROP TRIGGER `trg_memo_items_no_delete`;
CREATE TRIGGER `trg_memo_items_no_delete` BEFORE DELETE ON `memo_items` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memo_items cannot be changed or deleted';
END;

DROP TRIGGER `trg_memo_items_no_update`;
CREATE TRIGGER `trg_memo_items_no_update` BEFORE UPDATE ON `memo_items` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memo_items cannot be changed or deleted';
END;

DROP TRIGGER `trg_memos_no_delete`;
CREATE TRIGGER `trg_memos_no_delete` BEFORE DELETE ON `memos` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'memos cannot be changed or deleted';
END;

DROP TRIGGER `trg_tax_rates_no_delete`;
CREATE TRIGGER `trg_tax_rates_no_delete` BEFORE DELETE ON `tax_rates` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'tax_rates cannot be deleted';
END;

DROP TRIGGER `trg_tax_rates_no_update`;
CREATE TRIGGER `trg_tax_rates_no_update` BEFORE UPDATE ON `tax_rates` FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'tax_rates are added, never edited';
END;
