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
| eis_certification_id | VARCHAR(50) NULL | Used in EIS unique ID (as reported) |
| permit_to_transmit_no, ptt_date | VARCHAR(50) NULL, DATE NULL | Needed before live sending |
| bir_environment | ENUM('fake','certification','live') | Default `fake` on developer PCs, `certification` on staging |
| access_mode | ENUM('active','read_only','closed') | License lapse and exit |
| sandbox_of | CHAR(36) NULL | FK companies: this is a sandbox for that company |
| standard columns | | |

Unique: `(tin, head_office_branch_code)` where `sandbox_of IS NULL`.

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
| doc_type | ENUM('SALES_INVOICE','CREDIT_MEMO','DEBIT_MEMO', …) | List confirmed with BIR (item 12) |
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
| step_up_at | DATETIME(3) NULL | Last password + TOTP re-check |
| created_at, last_seen_at, expires_at, revoked_at | DATETIME(3) | Idle 15 min, absolute 8 h |
| ip, user_agent | VARCHAR | |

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
| approved_by | CHAR(36) | A second staff member |
| starts_at, ends_at, revoked_at | DATETIME(3) | At most 4 hours |

## 3. Master data and tax

### customers (co)
| Column | Type | Notes |
|---|---|---|
| code | VARCHAR(50) NULL | Unique per company if set |
| name | VARCHAR(255) | |
| tin | enc NULL | |
| tin_bidx | bidx NULL | Index `(company_id, tin_bidx)` |
| branch_code | CHAR(5) NULL | Buyer's TIN branch code |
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
| eligible_sc, eligible_pwd, eligible_nac, eligible_sp | BOOLEAN | Special discount eligibility |
| status | ENUM('active','inactive') | |

### tax_rates
`(id, company_id NULL, vat_rate DECIMAL(7,6), effective_from DATE, approved_by, standard columns)`. NULL company = system default (12%). Rows are added, never edited.

### discount_rules
| Column | Type | Notes |
|---|---|---|
| company_id | CHAR(36) NULL | NULL = system default |
| category | ENUM('SC','PWD','NAC','SP') | |
| discount_rate | DECIMAL(7,6) | e.g. 0.200000 |
| vat_exempt | BOOLEAN | |
| applies_to_flag | VARCHAR(20) | Which product flag qualifies |
| cap_amount | DECIMAL(18,2) NULL | If the law sets one |
| effective_from | DATE | |
| active | BOOLEAN | Inactive until Accounting approves |
| approved_by, approved_at | | |

## 4. Drafts (editable)

### invoice_drafts (co)
`(branch_id, doc_type, customer_id NULL, buyer_name, buyer_address, buyer_tin enc NULL, notes, status ENUM('draft','issued','discarded'), invoice_id NULL, standard columns)`

### invoice_draft_items
`(draft_id, line_no, product_id NULL, description, unit, qty, unit_price, price_includes_vat, tax_type, line_discount, claim_share DECIMAL(7,6) NULL)`

### invoice_draft_claims
`(draft_id, category, id_number enc, holder_name enc, holder_tin enc NULL, line_nos JSON)`

## 5. Issued documents (insert-only except status columns)

### invoices (co)
| Column | Type | Notes |
|---|---|---|
| branch_id | CHAR(36) | |
| doc_type | ENUM | |
| serial_number | BIGINT | |
| serial_no | VARCHAR(30) | Formatted (prefix + padded) |
| eis_unique_id | CHAR(24) | Unique (as reported) |
| source | ENUM('screen','api','upload','manual') | |
| pos_reference | VARCHAR(100) NULL | Unique `(company_id, pos_reference)` |
| request_hash | BINARY(32) NULL | API body hash for the 409 check |
| api_client_id | CHAR(36) NULL | |
| manual_paper_serial | VARCHAR(50) NULL | Unique `(company_id, branch_id, manual_paper_serial)` |
| sale_at | DATETIME(3) | POS sale time or paper date; equals `issued_at` for screen sales |
| issued_at | DATETIME(3) | |
| corrects_invoice_id | CHAR(36) NULL | Correction invoice path (7.2) |
| sale_group_id | CHAR(36) NULL | Links invoices split by VAT class |
| seller_registered_name, seller_trade_name, seller_tin, seller_branch_code, seller_address, seller_vat_registered | | Snapshot at issue |
| customer_id | CHAR(36) NULL | |
| buyer_name, buyer_address, buyer_branch_code | VARCHAR | Snapshot |
| buyer_tin | enc NULL | |
| buyer_tin_bidx | bidx NULL | |
| gross_amount, regular_discount, special_discount, vatable_sales, vat_amount, vat_exempt_sales, zero_rated_sales, total_amount_due | DECIMAL(18,2) | |
| vat_rate | DECIMAL(7,6) | Rate used |
| content_hash | BINARY(32) | SHA-256 of canonical content |
| software_version | VARCHAR(20) | Version that issued it |
| **status** | ENUM('issued','cancelled') | Updatable |
| **status_changed_at, status_changed_by** | | Updatable |
| **transmission_status** | ENUM('pending','sending','sent_awaiting_result','accepted','retrying','failed_needs_action') | Updatable |
| **transmitted_at** | DATETIME(3) NULL | Updatable |
| **bir_reference** | VARCHAR(100) NULL | Updatable; last accepted reference |
| **next_attempt_at** | DATETIME(3) NULL | Updatable |
| created_at, created_by | | |

Unique: `(company_id, branch_id, doc_type, serial_number)`, `(eis_unique_id)`. Indexes: `(company_id, issued_at, id)`, `(company_id, transmission_status, next_attempt_at)`, `(company_id, customer_id, issued_at)`.

### invoice_items
`(invoice_id, line_no, product_id NULL, product_code, description, unit, qty, unit_price, price_includes_vat, tax_type, line_discount, special_discount, vatable_amount, vat_amount, exempt_amount, zero_rated_amount, line_total)`. Unique `(invoice_id, line_no)`.

### invoice_discount_claims
`(invoice_id, category, id_number enc, holder_name enc, holder_tin enc NULL, discount_amount, vat_exempt_amount, line_nos JSON)`. Index `(company_id, category, created_at)` for special-category reports (carries `company_id`).

### cancellations (co)
`(document_type ENUM('invoice','memo'), document_id, reason VARCHAR(500), cancelled_by, cancelled_at)`. One per document (unique).

### memos (co)
Same shape as `invoices` for identity, amounts, hash and status columns, plus `memo_type ENUM('CREDIT','DEBIT')`, `invoice_id`, `reason`. Unique `(company_id, branch_id, doc_type, serial_number)` and `(eis_unique_id)`.

### memo_items
`(memo_id, line_no, invoice_item_id NULL, description, qty, unit_price, tax_type, vatable_amount, vat_amount, exempt_amount, zero_rated_amount, line_total)`.

### document_files (co)
`(document_type, document_id, kind ENUM('pdf'), path, sha256 BINARY(32), size, software_version, generated_at)`. Unique `(document_type, document_id, kind)`.

## 6. BIR transmission

### bir_credentials (co; `company_id` NULL for ESP-level credentials if BIR requires them)
| Column | Type | Notes |
|---|---|---|
| environment | ENUM('certification','live') | |
| application_id | VARCHAR(100) | As BIR issues (as reported) |
| app_key | enc | |
| signing_private_key | enc | Taxpayer's JWS key (shown once on BIR's portal) |
| bir_public_key | TEXT | BIR's public key for the session key |
| accreditation_or_cert_id | VARCHAR(50) | |
| valid_from, valid_to | DATE | |
| status | ENUM('active','revoked') | |

Readable only by the worker's code path; the API never returns the enc columns.

### transmission_batches (co)
`(environment, bir_batch_reference VARCHAR(100) NULL, submitted_at, doc_count SMALLINT, request_sha256, http_status, response_code, status ENUM('submitted','resolved','failed'), standard columns)`.

### transmissions (co) — one row per attempt
| Column | Type | Notes |
|---|---|---|
| document_type | ENUM('invoice','memo') | |
| document_id | CHAR(36) | |
| batch_id | CHAR(36) NULL | |
| attempt_no | SMALLINT | |
| payload_sha256 | BINARY(32) | |
| status | ENUM('sent','accepted','rejected','duplicate','unknown','error') | Updatable once, from `sent` to a final value |
| result_code | VARCHAR(20) NULL | e.g. SUC001, SYN003 |
| result_message | VARCHAR(500) NULL | |
| bir_reference | VARCHAR(100) NULL | |
| sent_at, result_at | DATETIME(3) | |

Unique `(document_type, document_id, attempt_no)`.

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
`(key VARCHAR(100) PK, company_id NULL, status ENUM('online','offline','degraded'), last_ok_at, last_error_at, detail JSON, updated_at)`. Key e.g. `bir:<company>:<environment>`.

### alerts (co, `company_id` NULL for platform)
`(type, severity ENUM('SEV1','SEV2','SEV3','SEV4'), message, detail JSON, created_at, acknowledged_by, acknowledged_at, resolved_at)`.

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

### webhooks (co)
`(url VARCHAR(500), secret enc, events JSON, allow_private_network BOOLEAN, status ENUM('active','disabled'), standard columns)`.

### webhook_deliveries (co)
`(webhook_id, event_id CHAR(36), event_type, payload JSON, attempt SMALLINT, status ENUM('pending','delivered','failed'), response_status SMALLINT NULL, next_attempt_at, created_at, delivered_at)`.

### import_jobs (co)
`(branch_id, file_path, file_sha256, original_name, status ENUM('queued','processing','done','failed'), rows_total, rows_issued, rows_rejected, result_file_id NULL, created_at, created_by, finished_at)`.

### import_rows (co)
`(import_job_id, row_no, pos_reference, status ENUM('issued','duplicate','rejected'), invoice_id NULL, error_code NULL, error_message NULL)`.

### export_jobs (co)
`(scope ENUM('full','period'), period_from NULL, period_to NULL, status, file_id NULL, manifest_sha256, requested_by, created_at, finished_at, downloaded_at)`.

### generated_files (co)
`(kind ENUM('report','export','import_result'), path, sha256, size, expires_at, created_at, created_by)`. Files are stored encrypted at rest outside any web folder.

## 9. Audit trail

### audit_logs (insert-only)
| Column | Type | Notes |
|---|---|---|
| id | BIGINT AUTO_INCREMENT PK | |
| company_id | CHAR(36) NULL | NULL = platform chain |
| seq | BIGINT | Per-company sequence; unique `(company_id, seq)` |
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
`(id, license_file TEXT, license_id, plan, expires_at, last_check_at, last_check_ok_at, status ENUM('valid','grace','lapsed'))`.

---

## 11. Database users and grants

Created by `packages/db/sql/grants.sql`, run by an administrator once per environment (the migrator cannot grant).

| User | Rights |
|---|---|
| `eirs_migrator` | ALL on the EIRS schema (DDL, triggers). Used only by deploy and migrations. Never by the running app |
| `eirs_app` | Section below |
| `eirs_backup` | `SELECT, SHOW VIEW, TRIGGER, LOCK TABLES, EVENT, RELOAD, REPLICATION CLIENT, PROCESS` as the backup tool needs; INSERT on `backup_runs` |
| `eirs_readonly` | SELECT only, for support investigation under a grant (Mode B), on a replica if available |

**`eirs_app` rights**

| Tables | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| Editable tables (companies, branches, users, memberships, sessions, tokens, customers, products, drafts, api_clients, webhooks, deliveries, jobs, system_status, alerts, import/export jobs, generated_files, licenses, support_grants) | ✓ | ✓ | ✓ | Only sessions, user_tokens, jobs, drafts and their child rows, generated_files, webhook_deliveries (by the cleanup job) |
| `document_series` | ✓ | ✓ | `next_number, first_used_at, status, updated_at, updated_by` | ✗ |
| `invoices`, `memos` | ✓ | ✓ | Status columns only (bold in section 5) | ✗ |
| `invoice_items`, `invoice_discount_claims`, `memo_items`, `cancellations`, `document_files` | ✓ | ✓ | ✗ | ✗ |
| `transmissions` | ✓ | ✓ | `status, result_code, result_message, bir_reference, result_at` | ✗ |
| `transmission_batches` | ✓ | ✓ | `bir_batch_reference, http_status, response_code, status` | ✗ |
| `audit_logs`, `audit_anchors` | ✓ | ✓ | ✗ | ✗ |
| `audit_chain_heads` | ✓ | ✓ | `last_seq, last_hash, updated_at` | ✗ |
| `tax_rates`, `discount_rules` | ✓ | ✓ | `active, approved_by, approved_at` (discount_rules) | ✗ |
| `roles`, `permissions`, `role_permissions` | ✓ | ✗ | ✗ | ✗ |
| `system_settings` | ✓ | ✗ | Non-`software.*` keys through a stored procedure | ✗ |
| `bir_credentials` | ✓ | ✓ | `status` | ✗ |
| `backup_runs` | ✓ | ✗ | ✗ | ✗ |

MySQL column-level UPDATE grants enforce the "status columns only" rule.

## 12. Triggers (second lock, SEC-DB-3)

Created in migrations as raw SQL:

- `audit_logs`, `audit_anchors`: `BEFORE UPDATE` and `BEFORE DELETE` → `SIGNAL SQLSTATE '45000'`.
- `invoices`, `memos`: `BEFORE UPDATE` → refuse unless every non-status column is unchanged (`NEW.x <=> OLD.x` for each); refuse `status` going from `cancelled` back to `issued`. `BEFORE DELETE` → refuse.
- `invoice_items`, `invoice_discount_claims`, `memo_items`, `cancellations`: `BEFORE UPDATE`, `BEFORE DELETE` → refuse.
- `document_series`: `BEFORE UPDATE` → refuse `next_number` going down, and changes to `prefix`, `padding` or `start_number` once `first_used_at` is set.

A test in `packages/db` runs each forbidden statement as `eirs_app`, and again as `eirs_migrator` for the triggers, and expects failure.

## 13. Retention

| Data | Kept | Then |
|---|---|---|
| Issued documents, items, claims, cancellations, memos, transmissions, audit trail | Legal period (planned 10 years; confirm, SEC-PR-4) | Deleted with certificate of deletion |
| Drafts (discarded) | 90 days | Deleted |
| Sessions, tokens | Until expiry + 7 days | Deleted |
| Jobs (done) | 30 days | Deleted |
| Generated reports, import files | 30 days | Deleted |
| Export packages | 7 days after ready | Deleted |
| Webhook deliveries | 90 days | Deleted |
| App logs | 12 months | Deleted |
