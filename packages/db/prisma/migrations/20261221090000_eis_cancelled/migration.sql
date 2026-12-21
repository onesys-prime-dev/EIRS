-- AlterTable
ALTER TABLE `eis_documents` MODIFY `status` ENUM('pending', 'sending', 'received', 'registered', 'retrying', 'failed_needs_action', 'cancelled') NOT NULL DEFAULT 'pending';


-- Documents cancelled before this state existed (D-007): they are not waiting for BIR.
UPDATE `eis_documents` e
  JOIN `cancellations` c
    ON c.company_id = e.company_id AND c.document_type = e.document_type
   AND c.document_id = e.document_id
   SET e.status = 'cancelled', e.next_attempt_at = NULL
 WHERE e.status <> 'registered';
