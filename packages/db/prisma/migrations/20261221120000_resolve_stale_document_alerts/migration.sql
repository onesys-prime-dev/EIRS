-- Alerts left open before they could clear themselves (D-005): their document is now registered
-- with BIR or cancelled, so nothing is left to do. The dedupe key is type:e-document id:attempt.
UPDATE `alerts` a
  JOIN `eis_documents` e
    ON e.company_id = a.company_id
   AND e.id = SUBSTRING_INDEX(SUBSTRING_INDEX(a.dedupe_key, ':', 2), ':', -1)
   SET a.resolved_at = UTC_TIMESTAMP(3)
 WHERE a.resolved_at IS NULL
   AND a.type IN ('bir_rejected', 'bir_setup_problem', 'document_unsendable')
   AND e.status IN ('registered', 'cancelled');
