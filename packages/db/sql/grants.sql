-- Rights of the running app (eirs_app) on one EIRS schema. data-model §11; SEC-DB-2.
-- Run by an administrator after every migration that adds tables: `pnpm db:admin grants`.
-- The script first revokes everything from the app user, then runs this file once per schema
-- with {{db}} and {{app}} filled in. Keep this file in step with data-model §11.

-- Editable tables
GRANT SELECT, INSERT, UPDATE ON {{db}}.companies TO {{app}};
GRANT SELECT, INSERT, UPDATE ON {{db}}.branches TO {{app}};
GRANT SELECT, INSERT, UPDATE ON {{db}}.users TO {{app}};
GRANT SELECT, INSERT, UPDATE ON {{db}}.user_memberships TO {{app}};
GRANT SELECT, INSERT, UPDATE ON {{db}}.support_grants TO {{app}};
GRANT SELECT, INSERT, UPDATE ON {{db}}.licenses TO {{app}};
GRANT SELECT, INSERT, UPDATE, DELETE ON {{db}}.sessions TO {{app}};
GRANT SELECT, INSERT, UPDATE, DELETE ON {{db}}.user_tokens TO {{app}};
-- Recovery codes: marked used, or replaced as a set when the user makes new ones.
GRANT SELECT, INSERT, DELETE ON {{db}}.mfa_recovery_codes TO {{app}};
GRANT UPDATE (used_at) ON {{db}}.mfa_recovery_codes TO {{app}};
-- Passkeys: added and removed by their owner; only the use counter and time change.
GRANT SELECT, INSERT, DELETE ON {{db}}.webauthn_credentials TO {{app}};
GRANT UPDATE (sign_count, last_used_at) ON {{db}}.webauthn_credentials TO {{app}};

-- Number series: only the counter and status change after set-up (triggers check the rest).
GRANT SELECT, INSERT ON {{db}}.document_series TO {{app}};
GRANT UPDATE (next_number, first_used_at, status, end_number, updated_at, updated_by)
  ON {{db}}.document_series TO {{app}};

-- Audit trail: insert-only.
GRANT SELECT, INSERT ON {{db}}.audit_logs TO {{app}};
GRANT SELECT, INSERT ON {{db}}.audit_anchors TO {{app}};
GRANT SELECT, INSERT ON {{db}}.audit_chain_heads TO {{app}};
GRANT UPDATE (last_seq, last_hash, updated_at) ON {{db}}.audit_chain_heads TO {{app}};

-- Fixed by migrations and the seed.
GRANT SELECT ON {{db}}.roles TO {{app}};
GRANT SELECT ON {{db}}.permissions TO {{app}};
GRANT SELECT ON {{db}}.role_permissions TO {{app}};
GRANT SELECT ON {{db}}.system_settings TO {{app}};
GRANT SELECT ON {{db}}.key_versions TO {{app}};
GRANT SELECT ON {{db}}.backup_runs TO {{app}};
GRANT SELECT ON {{db}}._prisma_migrations TO {{app}};

-- Master data (deactivated, never deleted).
GRANT SELECT, INSERT, UPDATE ON {{db}}.customers TO {{app}};
GRANT SELECT, INSERT, UPDATE ON {{db}}.products TO {{app}};

-- Tax: rows are added; a discount rule's approval is the only change (triggers check the rest).
GRANT SELECT, INSERT ON {{db}}.tax_rates TO {{app}};
GRANT SELECT, INSERT ON {{db}}.discount_rules TO {{app}};
GRANT UPDATE (active, approved_by, approved_at) ON {{db}}.discount_rules TO {{app}};

-- Drafts: editable. A discarded draft stays; its lines and claims are replaced on each save.
GRANT SELECT, INSERT, UPDATE ON {{db}}.invoice_drafts TO {{app}};
GRANT SELECT, INSERT, DELETE ON {{db}}.invoice_draft_items TO {{app}};
GRANT SELECT, INSERT, DELETE ON {{db}}.invoice_draft_claims TO {{app}};

-- Issued documents: insert-only. Only the status columns named here can be updated.
GRANT SELECT, INSERT ON {{db}}.invoices TO {{app}};
GRANT UPDATE (status, status_changed_at, status_changed_by) ON {{db}}.invoices TO {{app}};
GRANT SELECT, INSERT ON {{db}}.invoice_items TO {{app}};
GRANT SELECT, INSERT ON {{db}}.invoice_discount_claims TO {{app}};
GRANT SELECT, INSERT ON {{db}}.cancellations TO {{app}};
GRANT SELECT, INSERT ON {{db}}.eis_documents TO {{app}};
GRANT UPDATE (status, bir_reference, received_at, registered_at, next_attempt_at, attempts)
  ON {{db}}.eis_documents TO {{app}};
GRANT SELECT, INSERT ON {{db}}.document_files TO {{app}};
GRANT SELECT, INSERT ON {{db}}.memos TO {{app}};
GRANT UPDATE (status, status_changed_at, status_changed_by) ON {{db}}.memos TO {{app}};
GRANT SELECT, INSERT ON {{db}}.memo_items TO {{app}};

-- Client integration. A key is revoked or expired, never deleted; its secret never changes.
GRANT SELECT, INSERT ON {{db}}.api_clients TO {{app}};
GRANT UPDATE (name, allowed_actions, ip_allowlist, rate_limit_per_min, expires_at, last_used_at,
  revoked_at, notified_at, updated_at, updated_by) ON {{db}}.api_clients TO {{app}};
GRANT SELECT, INSERT, UPDATE ON {{db}}.webhooks TO {{app}};
-- Queues and logs with their own retention (data-model §13).
GRANT SELECT, INSERT, UPDATE, DELETE ON {{db}}.webhook_deliveries TO {{app}};
GRANT SELECT, INSERT, UPDATE, DELETE ON {{db}}.import_jobs TO {{app}};
GRANT SELECT, INSERT, UPDATE, DELETE ON {{db}}.import_rows TO {{app}};
-- Full exports: the record of who took the data stays; the file is deleted when it expires.
GRANT SELECT, INSERT, UPDATE ON {{db}}.export_jobs TO {{app}};

-- BIR sending (Step 6). The credentials are written by the BIR settings screen and read by the sender.
GRANT SELECT, INSERT ON {{db}}.bir_credentials TO {{app}};
GRANT UPDATE (status) ON {{db}}.bir_credentials TO {{app}};
-- The current BIR login (session key, encrypted): written by the worker at each login, read by the
-- API to check a callback, deleted when it has long expired.
GRANT SELECT, INSERT, UPDATE, DELETE ON {{db}}.bir_sessions TO {{app}};
GRANT SELECT, INSERT ON {{db}}.transmission_batches TO {{app}};
GRANT UPDATE (bir_batch_reference, http_status, response_code, status, next_inquiry_at, inquiries)
  ON {{db}}.transmission_batches TO {{app}};
GRANT SELECT, INSERT ON {{db}}.transmissions TO {{app}};
GRANT UPDATE (status, result_code, result_message, bir_reference, result_at)
  ON {{db}}.transmissions TO {{app}};
-- The light is one row per company and environment, rewritten on each check.
GRANT SELECT, INSERT, UPDATE ON {{db}}.system_status TO {{app}};
GRANT SELECT, INSERT ON {{db}}.pending_changes TO {{app}};
GRANT UPDATE (status, decided_by, decided_at, decision_note) ON {{db}}.pending_changes TO {{app}};
GRANT SELECT, INSERT ON {{db}}.alerts TO {{app}};
GRANT UPDATE (acknowledged_by, acknowledged_at, resolved_at) ON {{db}}.alerts TO {{app}};
