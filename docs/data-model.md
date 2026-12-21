# EIRS Data Model

Every table EIRS uses, for MySQL 8.4 (InnoDB, `utf8mb4`, `utf8mb4_0900_ai_ci`). It extends specifications section 10 and proposal D4. When it is final, copy it into specifications section 10 (Annex A item 14.2).

Conventions (see [system-design.md §3](system-design.md#3-cross-cutting-rules)):

- `id CHAR(36)` UUIDv7 primary key unless stated.
- Times are `DATETIME(3)` in UTC.
- Money is `DECIMAL(18,2)`, unit prices and quantities `DECIMAL(18,4)`, rates `DECIMAL(7,6)`.
- **Standard columns** on every business table: `created_at`, `created_by`, `updated_at`, `updated_by`. Insert-only tables have only `created_at` and `created_by`.
- **co** = has `company_id CHAR(36) NOT NULL` (FK companies) and goes through the company filter.
- **enc** = encrypted value `VARBINARY` (key version + nonce + ciphertext + tag, SEC-CR-2). **bidx** = blind index `BINARY(32)` (SEC-CR-3).
- **Insert-only** = the app user has no UPDATE or DELETE on it, and triggers refuse changes (section 9).

---

## 1. Companies and branches

### companies
| Column | Type | Notes |
|---|---|---|
| id | CHAR(36) | |
| registered_name | VARCHAR(255) | As on BIR registration |
| trade_name | VARCHAR(255) NULL | |
| tin | CHAR(9) | Seller TIN (printed on every invoice, so not encrypted) |
| head_office_branch_code | CHAR(5) | e.g. `00000` |
| rdo_code | VARCHAR(5) | |
| address_line, barangay, city, province, zip | VARCHAR | Structured for BIR payload |
| vat_registered | BOOLEAN | |
| business_style | VARCHAR(255) NULL | |
| pti_number, pti_date | VARCHAR(50) NULL, DATE NULL | Permit to issue e-invoices |
| eis_cert_number | CHAR(8) NULL | EIS Cert Number (2-digit source code + 6 digits); part of every EIS unique ID; sent as `accreditationId` |
| acknowledgement_cert_no | VARCHAR(50) NULL | CAS Acknowledgement Certificate or PTU number, printed in the invoice footer |
| acknowledgement_cert_date | DATE NULL | Printed as "date issued" |
| permit_to_transmit_no, ptt_date | VARCHAR(50) NULL, DATE NULL | Needed before live sending |
| bir_environment | ENUM('fake','certification','live') | Default `fake` on developer PCs, `certification` on staging |
| access_mode | ENUM('active','read_only','closed') | License lapse and exit |
| sandbox_of | CHAR(36) NULL | FK companies: this is a sandbox for that company |
| standard columns | | |

Unique: `(tin, head_office_branch_code)` where `sandbox_of IS NULL`. MySQL has no partial indexes, so this is a stored generated column `production_key` (TIN + branch code, NULL for sandboxes) with a unique key.

### branches (co)
| Column | Type | Notes |
|---|---|---|
| branch_code | CHAR(5) | TIN branch code |
| name | VARCHAR(255) | |
| address fields | VARCHAR | |
| is_head_office | BOOLEAN | |
| status | ENUM('active','inactive') | |

Unique: `(company_id, branch_code)`.

### document_series (co)
| Column | Type | Notes |
|---|---|---|
| branch_id | CHAR(36) | |
| doc_type | ENUM('INVOICE','CREDIT_MEMO','DEBIT_MEMO') | BIR types 01, 03, 02; DEBIT_MEMO off by default (JSON v2.1 drops it) |
| end_number | BIGINT NULL | Approved series range end, printed in the footer |
| prefix | VARCHAR(10) | |
| padding | TINYINT | Digits, e.g. 10 |
| start_number | BIGINT | |
| next_number | BIGINT | Locked `FOR UPDATE` when issuing |
| first_used_at | DATETIME(3) NULL | Set at first issue; after that only `next_number` and `status` change |
| status | ENUM('active','closed') | |

Unique: `(company_id, branch_id, doc_type, active_flag)`, where `active_flag` is a generated column (1 when active, NULL otherwise), so there is only one active series per branch and type.

## 2. Users and access

### users
| Column | Type | Notes |
|---|---|---|
| email | VARCHAR(254) | Unique, stored lower-case |
| name | VARCHAR(255) | |
| password_hash | VARCHAR(255) NULL | Argon2id encoded string; NULL until invite accepted |
| password_changed_at | DATETIME(3) NULL | |
| mfa_secret | enc NULL | TOTP secret |
| mfa_enabled_at | DATETIME(3) NULL | |
| status | ENUM('invited','active','deactivated') | Never deleted |
| failed_logins | SMALLINT | |
| locked_until | DATETIME(3) NULL | |
| last_login_at | DATETIME(3) NULL | |
| is_platform_staff | BOOLEAN | Mode B staff |
| platform_role_id | CHAR(36) NULL | FK roles (scope `platform`): ESP admin or ESP support. NULL for client users |

### roles, permissions, role_permissions
Seeded and fixed in v1 (from [api-and-screens.md §1](api-and-screens.md#1-permissions-and-roles)). `roles(id, code, name, scope ENUM('company','platform'))`; `permissions(id, code, description)`; `role_permissions(role_id, permission_id)` composite primary key. Changed only by migrations.

### user_memberships (co)
| Column | Type | Notes |
|---|---|---|
| user_id | CHAR(36) | |
| role_id | CHAR(36) | One role per company |
| branch_id | CHAR(36) NULL | Limits a cashier to a branch |
| status | ENUM('active','deactivated') | |

Unique: `(user_id, company_id)`.

### sessions
| Column | Type | Notes |
|---|---|---|
| id_hash | BINARY(32) PK | SHA-256 of the cookie value |
| user_id | CHAR(36) | |
| active_company_id | CHAR(36) NULL | |
| mfa_passed | BOOLEAN | |
| csrf_secret | BINARY(32) | |
| step_up_at | DATETIME(3) NULL | Last password + TOTP (or passkey) re-check |
| webauthn_challenge, webauthn_purpose, webauthn_at | VARBINARY(64), VARCHAR(10), DATETIME(3) NULL | The one passkey challenge waiting for an answer: single use, 5 minutes |
| created_at, last_seen_at, expires_at, revoked_at | DATETIME(3) | Idle 15 min, absolute 8 h |
| ip, user_agent | VARCHAR | |

### webauthn_credentials
`(id, user_id, credential_id_hash BINARY(32) UNIQUE, credential_id VARBINARY(1023), public_key VARBINARY(1024), sign_count BIGINT, transports NULL, name VARCHAR(60), created_at, last_used_at NULL)`. Passkeys; public keys only, so nothing is encrypted. Removed by the owner or by a two-step reset.

### mfa_recovery_codes
`(id, user_id, code_hash BINARY(32), used_at NULL)`.

### user_tokens
`(id, user_id, purpose ENUM('invite','password_reset'), token_hash BINARY(32) UNIQUE, expires_at, used_at NULL)`.

### support_grants (Mode B)
| Column | Type | Notes |
|---|---|---|
| staff_user_id | CHAR(36) | |
| company_id | CHAR(36) | |
| ticket_ref | VARCHAR(50) | |
| reason | VARCHAR(500) | |
| duration_minutes | SMALLINT | Asked for: 15 to 240. Access starts on approval and lasts this long |
| approved_by | CHAR(36) | A second staff member |
| starts_at, ends_at, revoked_at | DATETIME(3) | At most 4 hours |

## 3. Master data and tax

### customers (co)
| Column | Type | Notes |
|---|---|---|
| code | VARCHAR(50) NULL | Unique per company if set |
| name | VARCHAR(255) | |
| tin | enc NULL | |
| tin_bidx | bidx NULL | The company ID is part of the hashed value, so equal TINs in two companies differ |
| branch_code | CHAR(5) NULL | Buyer's TIN branch code; `00000` when a TIN is given without one. Unique `(company_id, tin_bidx, branch_code)` |
| address fields | VARCHAR | |
| category | ENUM('individual','business','government') | |
| email | VARCHAR(254) NULL | For emailing PDFs |
| status | ENUM('active','inactive') | |

### products (co)
| Column | Type | Notes |
|---|---|---|
| code | VARCHAR(50) | Unique per company; used by the client API |
| description | VARCHAR(500) | |
| unit | VARCHAR(20) | |
| unit_price | DECIMAL(18,4) | |
| price_includes_vat | BOOLEAN | |
| tax_type | ENUM('VATABLE','EXEMPT','ZERO_RATED') | |
| discount_flags | JSON | Eligibility and exclusion flags, e.g. `["sc_pwd_general","bnpc","solo_parent_child_item"]` |
| status | ENUM('active','inactive') | |

### tax_rates
`(id, company_id NULL, vat_rate DECIMAL(7,6), effective_from DATE, approved_by, created_by, created_at)`. NULL company = system default (12%). Rows are added, never edited or removed (grants and triggers).

### discount_rules
| Column | Type | Notes |
|---|---|---|
| company_id | CHAR(36) NULL | NULL = system default |
| category | ENUM('SC','PWD','NAC','SP','SC_BNPC','PWD_BNPC') | BNPC = 5% basic necessities and prime commodities |
| rate | DECIMAL(7,6) | e.g. 0.200000 |
| vat_exempt | BOOLEAN | SC, PWD, SP: true. False: VAT stays, charged on the discounted amount (NAC, BNPC) |
| eligible_flag | VARCHAR(30) | Product flag that qualifies |
| excluded_flags | JSON | e.g. `["childrens_meal","party_package","bulk_order","delivery_fee"]` |
| cap_amount | DECIMAL(18,2) NULL | e.g. 125.00 for BNPC; applied per transaction (system-design T-6) |
| effective_from | DATE | |
| active | BOOLEAN | Inactive until Accounting approves. System rows stay inactive: approving one copies it to the company |
| approved_by, approved_at | | |

## 4. Drafts (editable)

### invoice_drafts (co)
`(branch_id, doc_type, customer_id NULL, buyer_name, buyer_address, buyer_tin enc NULL, buyer_branch_code, references_invoice_id NULL, notes, status ENUM('draft','issued','discarded'), invoice_id NULL, standard columns)`

### invoice_draft_items
`(draft_id, line_no, product_id NULL, description, unit, qty, unit_price, price_includes_vat, tax_type, line_discount)`

### invoice_draft_claims
`(draft_id, claim_no, category, id_type, id_number enc, holder_name enc, child_name enc NULL, diners SMALLINT NULL, line_nos JSON)`. Only name, ID type and ID number are kept (NPC Circular 2026-02); never ID images or the holder's TIN.

Every child table (draft items and claims, invoice items and claims) carries `company_id`, and its foreign key is `(company_id, parent_id)`, so a row cannot hang under another company's record.

## 5. Issued documents (insert-only except status columns)

### invoices (co)
| Column | Type | Notes |
|---|---|---|
| branch_id | CHAR(36) | |
| doc_type | ENUM | |
| serial_number | BIGINT | |
| serial_no | VARCHAR(30) | Formatted (prefix + padded) |
| source | ENUM('screen','api','upload','replacement') | `replacement` = replaces a manual outage invoice |
| pos_reference | VARCHAR(100) NULL | Unique `(company_id, pos_reference)` |
| request_hash | BINARY(32) NULL | API body hash for the 409 check |
| api_client_id | CHAR(36) NULL | |
| replaces_manual_invoice_no | VARCHAR(50) NULL | Manual outage invoice this replaces |
| manual_no_in_use | VARCHAR(50), generated | The manual number while the invoice is `issued`, else NULL. Unique `(company_id, branch_id, manual_no_in_use)`: one standing replacement per manual invoice, and cancelling frees it |
| replaces_manual_invoice_date | DATE NULL | |
| sale_at | DATETIME(3) | POS sale time; equals `issued_at` for screen sales |
| issued_at | DATETIME(3) | |
| references_invoice_id | CHAR(36) NULL | A new invoice that increases an earlier one (7.2) |
| seller_registered_name, seller_trade_name, seller_business_style, seller_tin, seller_branch_code, seller_address, seller_vat_registered | | Snapshot at issue |
| permit_no, permit_date | VARCHAR(50), DATE NULL | Acknowledgement Certificate number (or PTI number), as printed |
| series_from, series_to | VARCHAR(30) | The approved range printed in the footer; `series_to` NULL if no end is set |
| customer_id | CHAR(36) NULL | |
| buyer_name, buyer_address, buyer_branch_code | VARCHAR | Snapshot |
| buyer_tin | enc NULL | |
| buyer_tin_bidx | bidx NULL | Same input as `customers.tin_bidx`, so one buyer can be found in both |
| notes | VARCHAR(500) NULL | Printed |
| gross_amount, regular_discount, special_discount, vat_removed, vatable_sales, vat_amount, vat_exempt_sales, zero_rated_sales, total_amount_due | DECIMAL(18,2) | |
| vat_rate | DECIMAL(7,6) | Rate used |
| content_hash | BINARY(32) | SHA-256 of the canonical JSON of every locked column of the invoice, its lines and its claims (encrypted columns as stored, so checking needs no key) |
| software_version, software_release | VARCHAR | Build that issued it |
| **status** | ENUM('issued','cancelled') | Updatable |
| **status_changed_at, status_changed_by** | | Updatable |
| created_at, created_by | | |

Unique: `(company_id, branch_id, doc_type, serial_number)`. Indexes: `(company_id, issued_at, id)`, `(company_id, customer_id, issued_at)`. Transmission state lives in `eis_documents`.

### invoice_items
`(invoice_id, line_no, product_id NULL, product_code, description, unit, qty, unit_price, price_includes_vat, tax_type, line_discount, special_discount, vatable_amount, vat_amount, exempt_amount, zero_rated_amount, line_total)`. Unique `(invoice_id, line_no)`.

### invoice_discount_claims
`(invoice_id, claim_no, category, id_type, id_number enc, holder_name enc, child_name enc NULL, diners SMALLINT NULL, gross_amount, discount_amount, vat_removed, exempt_sales, net_amount, line_nos JSON)`. Same minimum-data rule as drafts (NPC Circular 2026-02). Index `(company_id, category, created_at)` for special-category reports (carries `company_id`).

### cancellations (co)
`(document_type ENUM('invoice','memo'), document_id, reason VARCHAR(500), cancelled_by, cancelled_at)`. One per document (unique).

### memos (co)
| Column | Type | Notes |
|---|---|---|
| branch_id | CHAR(36) | Same as the invoice |
| doc_type, serial_number, serial_no | | Own series (`CREDIT_MEMO`); unique `(company_id, branch_id, doc_type, serial_number)` |
| memo_type | ENUM('CREDIT','DEBIT') | DEBIT is not built (off until BIR confirms) |
| invoice_id | CHAR(36) | Seller and buyer are read from this locked invoice |
| reason_code | ENUM('RETURN','PRICE_ADJUSTMENT','ERROR') | Step 6 maps these to BIR's codes |
| reason | VARCHAR(500) | Printed |
| issued_at, permit_no, permit_date, series_from, series_to | | As on invoices |
| regular_discount, special_discount, vatable_sales, vat_amount, vat_exempt_sales, zero_rated_sales, total_amount | DECIMAL(18,2) | `total_amount` is the sum of the four sales amounts |
| content_hash, software_version, software_release | | As on invoices |
| **status, status_changed_at, status_changed_by** | | Updatable: issued → cancelled only |
| created_at, created_by | | |

### memo_items
`(memo_id, line_no, invoice_item_id, description, unit, qty, unit_price, tax_type, regular_discount, special_discount, vatable_amount, vat_amount, exempt_amount, zero_rated_amount, line_total)`. `qty` is 0 for a price adjustment. Carries `company_id`; composite foreign keys to the memo and the invoice line.

### document_files (co)
`(document_type, document_id, kind ENUM('pdf'), path, sha256 BINARY(32), size, software_version, generated_at)`. Unique `(document_type, document_id, kind)`. `path` is relative to `DOCUMENT_DIR`, outside any web folder.

## 6. BIR transmission

### eis_documents (co) — one per invoice or memo per transaction class
| Column | Type | Notes |
|---|---|---|
| document_type | ENUM('invoice','memo') | |
| document_id | CHAR(36) | |
| trans_class | ENUM('01','02','03','04') | VATable, zero-rated, exempt, RBE local sales |
| eis_unique_id | CHAR(24) | Unique. `YYYYMMDD` + EIS Cert Number (8) + 8 `[A-Z0-9]` |
| original_eis_unique_id | CHAR(24) NULL | For credit memos: the corrected e-document |
| sales_amount, vat_amount, total_amount | DECIMAL(18,2) | For this class |
| content_hash | BINARY(32) | Set at issue: SHA-256 over the invoice's hash, the unique ID, class and amounts. The sender (Step 6) re-checks the invoice before building the payload |
| **status** | ENUM('pending','sending','received','registered','retrying','failed_needs_action','cancelled') | Updatable. `cancelled` is set when the invoice or memo is cancelled: never sent, not counted as waiting |
| **bir_reference** | VARCHAR(100) NULL | Updatable |
| **received_at, registered_at, next_attempt_at** | DATETIME(3) NULL | Updatable |
| **attempts** | SMALLINT | Updatable |
| created_at | DATETIME(3) | |

Unique `(document_type, document_id, trans_class)`, `(eis_unique_id)`. Index `(company_id, status, next_attempt_at)`. Immutable except the bold columns.

### bir_sessions (co)
The BIR login a company's sender holds now: `(id, company_id, environment, accreditation_id, application_id, session_key_enc VARBINARY(400) encrypted field, expires_at, created_at)`. Unique `(company_id, environment)`, indexed by `(accreditation_id, application_id)`. BIR signs its result callbacks with the session key, so the API needs it to check one; the worker replaces the row at each login. Short-lived (rows are removed a day after they end), secret, never exported, and the application can read, write and delete it. The key-rotation job counts those not yet ended in `lockedByVersion`.

### bir_credentials (co)
A new version replaces the old one; the old is kept as `revoked` (never changed or deleted). Unique `(company_id, environment, version)`.

| Column | Type | Notes |
|---|---|---|
| environment | ENUM('fake','certification','live') | |
| version | SMALLINT | 1, 2, … per company and environment |
| application_id | VARCHAR(100) | As BIR issues |
| user_id | VARCHAR(100) | BIR user for the login |
| app_key_enc | enc | Application key (signs the login call) |
| password_enc | enc | BIR password |
| signing_key_enc | enc | Taxpayer's RSA key that signs each document (PEM) |
| bir_public_key | TEXT | BIR's public key for the login data; not secret |
| eis_key_id | VARCHAR(100) | The key ID BIR knows our signing key by (JWS `kid`) |
| valid_from, valid_to | DATE NULL | The sender refuses an expired credential |
| status | ENUM('active','revoked') | Updatable: active → revoked only |
| created_at, created_by | | |

The three enc columns are field-encrypted with the company, table, column and row ID as context. Only the worker's sender, the health probe and the connection test read them; the API never returns them and the audit record holds only the environment, version, application ID and key ID. The EIS certificate number is the company's (`companies.eis_cert_number`).

### transmission_batches (co)
One call to BIR's submit service. The submit ID is made and stored **before** the call. `(environment, submit_id VARCHAR(64) UNIQUE, bir_batch_reference VARCHAR(100) NULL, doc_count SMALLINT, request_sha256, http_status, response_code, status ENUM('submitted','resolved','failed'), submitted_at, next_inquiry_at NULL, inquiries SMALLINT)`. Updatable: reference, http status, response code, status, next inquiry, inquiries; never deleted. Index `(company_id, status, next_inquiry_at)`.

### transmissions (co) — one row per attempt
| Column | Type | Notes |
|---|---|---|
| eis_document_id | CHAR(36) | |
| batch_id | CHAR(36) NULL | |
| attempt_no | SMALLINT | |
| payload_sha256 | BINARY(32) | |
| status | ENUM('sent','accepted','rejected','duplicate','unknown','error') | Updatable once, from `sent` to a final value |
| result_code | VARCHAR(20) NULL | e.g. SUC001, SYN003 |
| result_message | VARCHAR(500) NULL | |
| bir_reference | VARCHAR(100) NULL | |
| sent_at, result_at | DATETIME(3) | |

Unique `(eis_document_id, attempt_no)`.

## 7. Jobs, status, alerts

### jobs
| Column | Type | Notes |
|---|---|---|
| id | BIGINT AUTO_INCREMENT | |
| type | VARCHAR(50) | |
| company_id | CHAR(36) NULL | |
| unique_key | VARCHAR(150) NULL | Unique: stops duplicate jobs (e.g. `transmit:<invoice id>`) |
| payload | JSON | IDs only, never personal data |
| status | ENUM('queued','running','done','failed','dead') | |
| run_at | DATETIME(3) | |
| attempts, max_attempts | SMALLINT | |
| lease_until | DATETIME(3) NULL | |
| locked_by | VARCHAR(100) NULL | Worker instance |
| last_error | VARCHAR(1000) NULL | |
| created_at, finished_at | | |

Index `(status, run_at)`. Done jobs are deleted after 30 days.

### system_status
`(key VARCHAR(100) PK, company_id NULL, status ENUM('online','offline','degraded'), last_ok_at, last_error_at, detail JSON, updated_at)`. Key `bir:<company>:<environment>`; written by the `bir-health` job.

### alerts (co, `company_id` NULL for platform)
`(type, severity ENUM('SEV1','SEV2','SEV3','SEV4'), message, detail JSON, dedupe_key VARCHAR(150), created_at, acknowledged_by, acknowledged_at, resolved_at)`. Unique `(company_id, dedupe_key)`, so the same alert is never raised twice; the key carries the thing it is about (an e-document or batch ID, or an hour). Only the acknowledge and resolve columns can change; no delete. Messages hold no secret and no personal data.

### pending_changes (co)
`(kind ENUM('bir_credentials','bir_environment','credit_memo','approval_off'), summary VARCHAR(255) plain, payload_enc LONGBLOB encrypted field, status ENUM('pending','approved','rejected','failed'), requested_by, requested_at, expires_at, decided_by, decided_at, decision_note)`. Written when `companies.require_second_approval` is on. The app role can insert and can change only the decision columns; a trigger refuses approval by `requested_by`, any change to a decided row (except approved to failed) and any delete.

## 8. Client integration, files, exit

### api_clients (co)
| Column | Type | Notes |
|---|---|---|
| branch_id | CHAR(36) | |
| name | VARCHAR(100) | |
| key_id | CHAR(16) | Unique, public part |
| secret_hash | BINARY(32) | HMAC-SHA256 with pepper |
| secret_last4 | CHAR(4) | For display |
| environment | ENUM('test','live') | Test keys belong to sandbox companies |
| allowed_actions | JSON | e.g. `["invoice.issue","invoice.read","invoice.pdf"]` |
| ip_allowlist | JSON NULL | |
| rate_limit_per_min | INT | |
| expires_at, last_used_at, revoked_at | DATETIME(3) | |
| notified_at | DATETIME(3) NULL | When admins were told the key is about to expire |

### webhooks (co)
`(url VARCHAR(500), secret enc, events JSON, allow_private_network BOOLEAN, status ENUM('active','disabled'), standard columns)`.

### webhook_deliveries (co)
`(webhook_id, event_id CHAR(36), event_type, payload JSON, attempt SMALLINT, status ENUM('pending','delivered','failed'), response_status SMALLINT NULL, next_attempt_at, created_at, delivered_at)`.

### import_jobs (co)
`(branch_id, file_sha256, original_name, status ENUM('queued','processing','done','failed'), rows_total, rows_issued, rows_rejected, created_at, created_by, finished_at)`. The file itself is not kept; the result file is made on request.

### import_rows (co)
`(import_job_id, row_no, pos_reference, data enc NULL, status ENUM('pending','issued','duplicate','rejected'), invoice_id NULL, error_code NULL, error_message NULL)`. `data` holds the row's values until it is processed.

### export_jobs (co)
`(id, company_id, status, requested_by, created_at, finished_at NULL, expires_at NULL, downloaded_at NULL, file_sha256 NULL, zip_sha256 NULL, zip_size NULL, error NULL)`. Only full exports exist (no period scope). The package is stored encrypted outside any web folder; `file_sha256` is of that stored file and is checked before download, `zip_sha256` is of the ZIP the client receives.

### generated_files (co)
`(kind ENUM('report','export','import_result'), path, sha256, size, expires_at, created_at, created_by)`. Files are stored encrypted at rest outside any web folder.

Not created yet: reports are made on request and not kept (the audit trail holds each file's SHA-256). The table comes with exports and uploads.

## 9. Audit trail

### audit_logs (insert-only)
| Column | Type | Notes |
|---|---|---|
| id | BIGINT AUTO_INCREMENT PK | |
| company_id | CHAR(36) NULL | NULL = platform chain |
| company_key | VARCHAR(36) | Company ID, or `platform`; the chain the row belongs to (same key as `audit_chain_heads`) |
| seq | BIGINT | Per-chain sequence; unique `(company_key, seq)`. Not `(company_id, seq)`: MySQL treats NULLs as distinct in unique keys, so that would not protect the platform chain |
| occurred_at | DATETIME(3) | |
| actor_type | ENUM('user','api_client','system','staff') | |
| actor_id | CHAR(36) NULL | |
| actor_name | VARCHAR(255) | Snapshot |
| role_code | VARCHAR(50) NULL | |
| support_grant_id | CHAR(36) NULL | |
| ip | VARCHAR(45) NULL | |
| user_agent | VARCHAR(255) NULL | |
| request_id | CHAR(36) NULL | |
| module | VARCHAR(50) | |
| action | VARCHAR(100) | e.g. `invoice.issue` |
| entity_type, entity_id | VARCHAR(50), CHAR(36) NULL | |
| before_json, after_json | JSON NULL | Encrypted fields shown as `[encrypted]` |
| prev_hash | BINARY(32) | |
| row_hash | BINARY(32) | |

Indexes: `(company_id, occurred_at)`, `(company_id, entity_type, entity_id)`, `(company_id, actor_id, occurred_at)`.

### audit_chain_heads
`(company_key CHAR(36) PK, last_seq BIGINT, last_hash BINARY(32), updated_at)`. `company_key` = company ID or `platform`. Locked `FOR UPDATE` by every append.

### audit_anchors (insert-only)
`(id, company_key, seq, row_hash, signature VARBINARY(64), key_id, anchored_at, external_location)`.

## 10. System

### system_settings
`(key VARCHAR(100) PK, value TEXT, updated_at, updated_by)`. The `software.*` keys are written only by the deploy process (migrator user).

### key_versions
`(id, purpose ENUM('field','blind_index','api_pepper','audit_anchor'), version INT, status ENUM('active','retiring','retired'), created_at, retired_at)`. Holds key **metadata only**; key material stays in the secrets store.

### backup_runs
`(id, kind ENUM('binlog','full','snapshot','files'), started_at, finished_at, size_bytes, sha256, location, status, error)`. Written by backup scripts with their own database user.

### licenses (Mode A)
`(id, license_file TEXT, license_id, plan, expires_at, last_check_at, last_check_ok_at, refused_at NULL, status ENUM('valid','grace','lapsed'))`. `refused_at` is set when our licence server answers that it will not renew; there is no grace after that.

---

## 11. Database users and grants

Created by `packages/db/sql/grants.sql`, run by an administrator once per environment (the migrator cannot grant).

| User | Rights |
|---|---|
| `eirs_migrator` | ALL on the EIRS schema (DDL, triggers). Used only by deploy and migrations. Never by the running app |
| `eirs_app` | Section below |
| `eirs_backup` | `SELECT, SHOW VIEW, TRIGGER, LOCK TABLES, EVENT` on the schema; `RELOAD, PROCESS, REPLICATION CLIENT, REPLICATION SLAVE` on the server (a dump, closing a change log and copying it); INSERT on `backup_runs`. Made only where backups run (`DB_BACKUP_USER`) |
| `eirs_readonly` | SELECT only, for support investigation under a grant (Mode B), on a replica if available |

**`eirs_app` rights**

| Tables | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| Editable tables (companies, branches, users, memberships, sessions, tokens, customers, products, drafts, api_clients, webhooks, deliveries, jobs, system_status, alerts, import/export jobs, generated_files, licenses, support_grants) | ✓ | ✓ | ✓ | Only sessions, user_tokens, jobs, drafts and their child rows, generated_files, webhook_deliveries (by the cleanup job) |
| `document_series` | ✓ | ✓ | `next_number, first_used_at, status, updated_at, updated_by` | ✗ |
| `invoices`, `memos` | ✓ | ✓ | Status columns only (bold in section 5) | ✗ |
| `invoice_items`, `invoice_discount_claims`, `memo_items`, `cancellations`, `document_files` | ✓ | ✓ | ✗ | ✗ |
| `eis_documents` | ✓ | ✓ | `status, bir_reference, received_at, registered_at, next_attempt_at, attempts` | ✗ |
| `transmissions` | ✓ | ✓ | `status, result_code, result_message, bir_reference, result_at` | ✗ |
| `transmission_batches` | ✓ | ✓ | `bir_batch_reference, http_status, response_code, status` | ✗ |
| `audit_logs`, `audit_anchors` | ✓ | ✓ | ✗ | ✗ |
| `audit_chain_heads` | ✓ | ✓ | `last_seq, last_hash, updated_at` | ✗ |
| `tax_rates`, `discount_rules` | ✓ | ✓ | `active, approved_by, approved_at` (discount_rules) | ✗ |
| `roles`, `permissions`, `role_permissions` | ✓ | ✗ | ✗ | ✗ |
| `system_settings` | ✓ | ✗ | Non-`software.*` keys through a stored procedure | ✗ |
| `bir_credentials` | ✓ | ✓ | `status` | ✗ |
| `backup_runs` | ✓ | ✗ | ✗ | ✗ |

MySQL column-level UPDATE grants enforce the "status columns only" rule. `mfa_recovery_codes`: SELECT, INSERT, DELETE (a new set replaces the old) and UPDATE on `used_at` only. `document_series` UPDATE also covers `end_number` (a newly approved range end).

Foreign keys use `ON UPDATE RESTRICT` (IDs never change; MySQL also refuses `CASCADE` on a column used by a stored generated column). Child rows that name a branch carry a composite key `(company_id, branch_id)` → `branches(company_id, id)`, so a row cannot point at another company's branch.

Creating triggers as `eirs_migrator` (no SUPER) needs `log_bin_trust_function_creators = ON`, which is safe with row-based binary logs; `pnpm db:admin setup` sets it on developer PCs and the server runbook sets it in `my.cnf`.

## 12. Triggers (second lock, SEC-DB-3)

Created in migrations as raw SQL:

- `audit_logs`, `audit_anchors`: `BEFORE UPDATE` and `BEFORE DELETE` → `SIGNAL SQLSTATE '45000'`.
- `invoices`, `memos`: `BEFORE UPDATE` → refuse unless every non-status column is unchanged, compared byte for byte (`CAST(NEW.x AS BINARY) <=> CAST(OLD.x AS BINARY)`, so a change of letter case or accent is also refused); refuse `status` going from `cancelled` back to `issued`. `BEFORE DELETE` → refuse.
- `invoice_items`, `invoice_discount_claims`, `memo_items`, `cancellations`: `BEFORE UPDATE`, `BEFORE DELETE` → refuse.
- `eis_documents`: `BEFORE UPDATE` → refuse changes to anything but the status columns; `BEFORE DELETE` → refuse.
- `document_series`: `BEFORE UPDATE` → refuse `next_number` going down; changes to `company_id`, `branch_id` or `doc_type`; changes to `prefix`, `padding`, `start_number` or `first_used_at` once `first_used_at` is set; a closed series going back to active. `BEFORE DELETE` → refuse.
- `audit_chain_heads`: `BEFORE UPDATE` → refuse unless `last_seq` goes up; `BEFORE DELETE` → refuse.

A test in `packages/db` runs each forbidden statement as `eirs_app`, and again as `eirs_migrator` for the triggers, and expects failure.

## 13. Retention

| Data | Kept | Then |
|---|---|---|
| Issued documents, items, claims, cancellations, memos, e-documents, transmissions, audit trail | **5 years** from the day after the deadline of the related tax return (RR 7-2024 §4); longer while a protest or refund claim is pending (a per-company hold flag). Ask BIR whether ESPs have a longer duty | Deleted with certificate of deletion |
| Drafts (discarded) | 90 days | Deleted |
| Sessions, tokens | Until expiry + 7 days | Deleted |
| Jobs (done) | 30 days | Deleted |
| Generated reports, import files | 30 days | Deleted |
| Export packages | 7 days after ready | Deleted |
| Webhook deliveries | 90 days | Deleted |
| App logs | 12 months | Deleted |
