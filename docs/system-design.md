# EIRS System Design

How the whole system is built: parts, code layout, how each module works, the hard flows (issuing, tax, BIR sending, audit), deployment for both modes, and testing. Read with:

| Document | What it holds |
|---|---|
| [execution-plan.md](execution-plan.md) | Build steps 0 to 9, tasks, gates, order |
| [security-baseline.md](security-baseline.md) | Security controls (SEC-xx) and settings |
| [data-model.md](data-model.md) | Every table, column, key, grant and trigger |
| [api-and-screens.md](api-and-screens.md) | Every API endpoint with its permission, the client API, and every screen |

Sources: EIRS Technical and Functional Specifications (draft, 15 December 2026, "the specifications"), System Proposal Parts C and D, EIRS Full Plan, EIRS Checklist.xlsx.

**Status of choices.** This design uses the recommended Step 0 decisions (execution plan 1.2: NestJS, Prisma, zod, PDFKit, Recharts, server-side sessions, API keys, GitHub Actions) and **Node.js 26 LTS** (decided 16 December 2026). If a decision changes, update this file in the same pull request.

**BIR details** were checked on 16 December 2026 against BIR's own EIS files: API Development Guide **v2.3** (30 Jul 2026), JSON File Format **v2.1** (26 Sep 2026), Certification User Guide v1.2, API Error Solution Table v1.1 (EIS Certification Portal, Downloads posts 1331, 19, 1074) and RMC No. 98-2026. Findings and sources: [research/compliance-verification-2026-12-16.md](research/compliance-verification-2026-12-16.md). Anything still marked **(to confirm)** is not in those files.

---

## 1. The system at a glance

```
            Browser (React SPA)              Client POS / accounting system
                    │ HTTPS                              │ HTTPS  /v1  (API key)
                    ▼                                    ▼
        ┌───────────────────────── Edge ─────────────────────────────┐
        │  WAF / anti-DDoS (Mode B)  →  Nginx: TLS, static files,     │
        │                                reverse proxy /api and /v1    │
        └──────────────────────────────┬──────────────────────────────┘
                                       ▼ 127.0.0.1:3000
        ┌──────────── apps/api (NestJS) ─────────────┐
        │ auth · permissions · company filter · audit │──┐
        │ invoices · tax · reports · client API ...   │  │
        └──────────────┬──────────────────────────────┘  │
                       │ Prisma (eirs_app user)          │ jobs table
                       ▼                                 ▼
               ┌──────────────┐               ┌──────────────────────┐
               │  MySQL 8.4   │◄──────────────│ apps/worker          │
               │  (localhost) │               │ BIR sending, PDFs,   │
               └──────────────┘               │ webhooks, imports,   │
                       ▲                      │ exports, alerts,     │
          encrypted    │                      │ audit anchor, backups│
          backups ─────┘                      └───────┬──────────────┘
                                                      │ HTTPS (allowlist)
                          ┌───────────────────────────┼─────────────────────┐
                          ▼                           ▼                     ▼
                  BIR EIS (or fake-bir)      Client webhooks        License server (Mode A)
```

| Process | What it is | Runs where |
|---|---|---|
| `apps/web` | React + TypeScript single-page app, built to static files | Served by Nginx |
| `apps/api` | NestJS REST API: screens' API (`/api`) and client API (`/v1`) | PM2 (Mode B, staging) or container (Mode A) |
| `apps/worker` | Background jobs and schedules | PM2 or container; exactly one scheduler active |
| `apps/fake-bir` | Copy of BIR's EIS API for development and tests | Developer PCs, CI, staging (never production) |
| `apps/license-server` | **Added.** Issues and renews signed license files (Mode A). Holds license records only, never invoice data | Our own small server, separate database |
| MySQL 8.4 | One schema per installation | Same server, bound to localhost |
| File storage | PDFs, reports, imports, exports: a folder outside any web root behind a `FileStore` interface (local disk now; object storage later) | Same server; encrypted backups off-server |

One code base runs both modes. `EIRS_MODE=A` (client-installed, one company, license on, platform screens off) or `EIRS_MODE=B` (hosted, many companies, platform screens on, license off).

## 2. Code layout

pnpm workspace, TypeScript `strict` everywhere, Node 26 LTS.

```
apps/
  web/                React SPA
    src/app/          router, layout (header with company switcher + Online/Offline badge, footer with version)
    src/features/     one folder per module: invoices/, customers/, reports/ ...
    src/lib/          API client (typed from packages/shared), money formatting, dates (Asia/Manila)
  api/
    src/main.ts       bootstrap: helmet headers, body limits, global pipes/guards/filters
    src/common/       guards (session, api-key, permission, company), zod pipe, error filter,
                      request-context (request id, actor, company), audit interceptor, rate limiter
    src/modules/      auth, me, companies, branches, series, users, customers, products, tax,
                      drafts, invoices, memos, sales, reports, audit, transmissions, status,
                      uploads, exports, api-clients, webhooks, bir-settings, settings, license,
                      platform (Mode B), client-api-v1
  worker/
    src/runner.ts     job loop (claims jobs with SKIP LOCKED)
    src/scheduler.ts  cron schedules, guarded by a MySQL named lock so only one runs
    src/jobs/         one file per job type (section 9)
  fake-bir/           Express-free minimal HTTP server; scenario switches (accept, reject, timeout, lose-reply)
  license-server/     added in Step 8
packages/
  shared/             zod schemas, enums, permission matrix, error codes, Money and Quantity types
  tax-engine/         **added**: pure functions, no I/O; used by api (authoritative) and web (preview)
  documents/          **added**: PDFKit invoice/memo/report layouts, own XLSX writer (D-16), footer with name/version
  db/                 prisma/schema.prisma, migrations (incl. raw SQL for grants and triggers),
                      tenant extension, seed (made-up data), audit helper
  bir-adapter/        everything BIR-specific behind one interface (section 8)
  crypto/             **added**: field encryption (AES-256-GCM), blind index, key ring, API key hashing, HMAC
deploy/
  vps/                server set-up script, Nginx site, PM2 ecosystem file, backup scripts, logrotate
  mode-a/             docker-compose.yml, Dockerfiles, install.sh, update.sh, backup container
  ci/                 shared CI scripts
docs/                 these documents, decisions/, threat-models/, bir/ (BIR files; private repo only), runbooks/
.github/              workflows, CODEOWNERS, dependabot.yml, pull request template
```

The three **added** packages keep critical rules in one place with their own tests: tax (Accounting signs off), documents (Annex A items 12 and 13), crypto (security review). Add them to D3 of the proposal.

### Dependency rules (enforced by lint)

- `apps/web` may import `packages/shared` and `packages/tax-engine` only.
- Only `packages/bir-adapter` knows BIR's format, URLs and crypto.
- Only `packages/db` creates Prisma clients; apps get a client already wrapped with the company filter.
- No package imports from an `apps/*` folder.

### Main libraries (each goes in `docs/dependencies.md` when added)

| Purpose | Library |
|---|---|
| Runtime | Node.js 26 LTS |
| API framework | `@nestjs/*` 12 (Express adapter) |
| Database | `prisma`, `@prisma/client` 7 with `@prisma/adapter-mariadb` and `mariadb` ≥ 3.5.4 (Prisma 7 has no mysql2 adapter). Exact versions pinned: the `prisma` CLI's `latest` tag points to an 8.0 release candidate |
| Validation | `zod` |
| Money | `decimal.js` |
| Password hashing | `@node-rs/argon2` (prebuilt, no install script) |
| TOTP | `otplib` 13 |
| JWS / JWE for BIR | `jose` |
| Security headers | `helmet` |
| Logging | `pino`, `nestjs-pino` |
| PDF | `pdfkit` (Excel output is written in `packages/documents`, D-16) |
| CSV | `csv-parse`, `csv-stringify` |
| Email | `nodemailer` |
| Schedules | `node-cron` |
| Screens | `react`, `react-router`, `@tanstack/react-query`, `react-hook-form`, `tailwindcss`, `@radix-ui/*` (accessible primitives), `recharts` |
| Tests | `vitest`, `fast-check`, `supertest`, `@playwright/test`, `k6` (load, outside node_modules) |

## 3. Cross-cutting rules

### 3.1 Request pipeline (api)

Every request passes, in order:

1. **Request context**: request ID, client IP (from Nginx `X-Forwarded-For`, trusted proxy only), user agent.
2. **Authentication**: session cookie (`/api`) or API key (`/v1`). Public routes are listed explicitly (login, password reset, health).
3. **CSRF check** on `/api` state changes (SEC-AU-6).
4. **Company resolution**: from the session's active company or the API key. Never from the URL or body.
5. **Access mode**: if the company is `read_only` (lapsed license, exit) or `closed`, only view and export permissions pass.
6. **Permission guard**: the route's declared permission against the role's permissions (deny by default).
7. **Validation**: zod schema for params, query and body; unknown fields rejected.
8. **Handler** runs in a transaction where it writes; the audit helper writes in the **same** transaction.
9. **Error filter**: `{ "error": { "code", "message", "field", "requestId" } }`; no internal details.

### 3.2 Company separation

- Every business table has `company_id`. The Prisma tenant extension, created per request with the resolved company, adds `company_id = ?` to every read and write on those tables, and throws if a query would run without it.
- Platform code (Mode B staff, scheduled jobs across companies) uses a separate, explicitly named "system" client, and every use is reviewed (CODEOWNERS).
- Raw SQL (`$queryRaw`) must include `company_id` in its `WHERE`; a lint rule flags raw SQL in reviews.

### 3.3 Money and quantities

- Database: amounts `DECIMAL(18,2)`; unit prices `DECIMAL(18,4)`; quantities `DECIMAL(18,4)`; rates `DECIMAL(7,6)`.
- Code: `Money` and `Quantity` wrap `decimal.js`; the JSON API carries them as strings (`"1234.50"`). JS `number` is never used for money (lint rule).
- Rounding: half-up to 2 decimals per line, then totals are sums of rounded lines (specifications 3.1). Any other rule needs Accounting's written decision (section 6.4).

### 3.4 Time

- Stored as UTC `DATETIME(3)`. Shown and printed in Asia/Manila (UTC+8). BIR payloads use the format BIR's guide prescribes.
- Business dates (report periods, "today's sales") are computed in Asia/Manila.
- All servers run NTP (chrony). The worker refuses to send to BIR if its clock check fails (SEC-LG-3). Update specifications 9.5, which says "PHT", to "stored UTC, shown PHT".

### 3.5 IDs

- Primary keys: UUIDv7 stored as `CHAR(36)` (time-ordered, so index inserts stay cheap; not guessable in URLs).
- Exception: `audit_logs` uses a `BIGINT` auto-increment key plus a per-company sequence number for the hash chain.
- Business numbers (serial numbers, EIS unique IDs) are separate columns with their own unique keys.

### 3.6 Errors and codes

All error codes live in `packages/shared/errors.ts` with a message, an HTTP status and, for the client API, documentation. Examples: `AUTH_INVALID`, `AUTH_LOCKED`, `PERMISSION_DENIED`, `VALIDATION_FAILED`, `SERIES_NOT_SET`, `TOTALS_MISMATCH`, `DUPLICATE_REFERENCE_CONFLICT`, `COMPANY_READ_ONLY`, `BIR_NOT_CONFIGURED`.

## 4. Modules

Each row says where the module's code lives, its main tables, and the step that builds it. Details of each flow follow in sections 5 to 12.

| # | Module | Main code | Main tables | Step |
|---|---|---|---|---|
| 1 | Dashboard | api `reports/dashboard`, web `features/dashboard` | reads invoices, transmissions, alerts | 5 |
| 2 | Company and Branch | api `companies`, `branches`, `series` | companies, branches, document_series | 1 |
| 3 | Users and Roles | api `users`, `auth` | users, user_memberships, roles, permissions, role_permissions | 1 |
| 4 | Customers | api `customers` | customers | 2 |
| 5 | Products and Services | api `products` | products | 2 |
| 6 | Electronic Invoices | api `drafts`, `invoices`; documents | invoice_drafts…, invoices, invoice_items, invoice_discount_claims, cancellations, document_files | 3 |
| 7 | Supplementary Documents | api `memos` | memos, memo_items | 4 |
| 8 | Sales | api `sales` | reads issued documents | 4 |
| 9 | Tax | tax-engine, api `tax` | tax_rates, discount_rules | 2 |
| 10 | BIR Reports | api `reports`, documents | made on request; each one audited | 5 |
| 11 | Audit Trail | db audit helper, api `audit`, worker `audit-anchor`, `audit-verify` | audit_logs, audit_chain_heads, audit_anchors | 1 |
| 12 | BIR Transmission | bir-adapter, worker `transmit`, `inquire` | eis_documents, bir_credentials, transmission_batches, transmissions, jobs | 6 |
| 13 | Security and Access | api `auth`, `common`; crypto | sessions, mfa_recovery_codes, user_tokens, key_versions | 1, 7 |
| 14 | Monitoring | worker `bir-health`, `queue-age-alerts`; api `status` | system_status, alerts | 6, 9 |
| 15 | Backup and DR | deploy scripts, worker `backup-check` | backup_runs | 8 |
| 16 | Configuration and Versioning | api `settings`; deploy writes version | system_settings | 1 |
| 17 | Client API and Upload | api `client-api-v1`, `uploads`, `webhooks`; worker `import`, `webhook-deliver` | api_clients, webhooks, webhook_deliveries, import_jobs, import_rows | 7 |
| 18 | Data Export and Exit | api `exports`; worker `build-export` | export_jobs, generated_files | 8 |
| 19 | Subscription and License | api `license`; worker `license-check`; license-server | licenses | 8 |

## 5. Identity and access (modules 3, 13)

### 5.1 Accounts and roles

- A **user** is a person (`users`). A **membership** links a user to a company with exactly one role (`user_memberships`), optionally limited to one branch (cashiers).
- Roles are fixed in v1, seeded from the permission matrix (C3, specifications 6.1): `client_admin`, `encoder`, `accountant`, `auditor`; platform roles `esp_admin`, `esp_support` (Mode B only); `api_client` is a machine actor, not a role. Fixed roles keep the matrix in the specifications true for the submitted build. Custom roles can come later.
- The full permission list and matrix are in [api-and-screens.md §1](api-and-screens.md#1-permissions-and-roles).

### 5.2 Login flow

```
POST /api/auth/login {email, password}
  ├─ throttle per IP and per account; verify Argon2id hash (dummy hash if no user, same timing)
  ├─ fail → count; 5th failure locks 15 min; email the user; audit "login_failed"
  └─ ok → session created with mfa_passed=false
        ├─ MFA not set up (first login) → must change invited password, then enrol TOTP, get recovery codes
        └─ POST /api/auth/mfa {code}, or POST /api/auth/passkey {response}
             → mfa_passed=true, session ID rotated, audit "login"
```

- Invitations and password resets use single-use tokens (32 random bytes, stored hashed, 30-minute expiry for reset, 72 hours for invite) sent by email.
- **Passkeys** (Step 7): offered as a second step beside the authenticator app, never instead of the password. The browser binds each answer to the site's address, so it needs a domain name over HTTPS (or `localhost`): a server reached only by IP address cannot use them.
- **Step-up**: sensitive actions require the password plus a TOTP code or a passkey again within the last 10 minutes (SEC-AU-3 list).
- Sessions: SEC-AU-5. A user can belong to several companies (Mode B) and switches the active company; switching rotates the session ID and is audited.

### 5.3 Mode B staff and support access

Staff accounts have no membership in client companies. To help a client, a staff member opens a **support grant** (ticket reference, reason, client company, up to 4 hours), approved by a second staff member. While active, the staff member has `auditor`-level read access to that company, every action is audited with the grant ID, and the client admin sees the grant on their audit screen.

## 6. Master data and tax (modules 2, 4, 5, 9)

### 6.1 Company, branches, number series

- Company holds the seller details printed on every document: registered name, trade name, TIN, head-office branch code, RDO, address, VAT registration, and the BIR permits (PTI, EIS certification ID, Permit to Transmit).
- Branch codes are the TIN branch codes (5 digits).
- One **active** number series per branch and document type. A series is editable until its first number is used, then locked; a new series can replace it only if the old one ends cleanly (no reuse of numbers).
- The serial number format (prefix, padding) is a setting, kept as a template until BIR's rules are confirmed.

### 6.2 Customers and products

- Customer TIN encrypted with a blind index for search and duplicate checks (SEC-CR-2, CR-3). Walk-in sales need no customer record; the buyer name defaults to a configurable "walk-in" text.
- Products: code unique per company, unit, unit price, whether the price **includes VAT**, tax type (`VATABLE`, `EXEMPT`, `ZERO_RATED`), and eligibility flags for each special discount category.
- Products and customers are deactivated, never deleted once used.

### 6.3 Tax engine (`packages/tax-engine`)

Pure function: `compute(input, rules) → result`. No database, no clock. The same function runs on the screen for a preview and on the server for the authoritative result.

**Input:** lines (qty, unit price, price-includes-VAT, tax type, line discount, eligible categories), optional special discount claims (category, which lines it covers, share if shared), VAT rate and discount rules effective on the issue date.

**Per line:**

1. `gross = qty × unit_price`; minus regular line discount.
2. If the price includes VAT and the line is VATable: `net_of_vat = gross ÷ (1 + rate)`; else `net_of_vat = gross`.
3. If a special discount claim covers the line and the product qualifies (rule's eligible flag, not an excluded item):
   - The discount base is always the VAT-exclusive amount (`net_of_vat`).
   - `special_discount = base × rule.rate`. If the line is shared (a group meal), only the claimant's share gets it: share = VAT-exclusive amount ÷ number of diners (RMC 38-2012).
   - If `rule.vat_exempt`: the claimant's share becomes VAT-exempt (Senior Citizen, PWD, Solo Parent).
   - Otherwise VAT stays and is charged on the discounted amount (National Athletes and Coaches, groceries). On a VAT-inclusive price the amount payable drops by the discount plus its VAT.
   - If the rule has a cap (for example the 5% grocery discount, ₱125 a week), the discount stops at the cap for this transaction.
   - Only one special discount per line; a promo discount and a special discount never combine; the higher one applies (RR 7-2010 §5).
4. Split into `vatable_amount`, `vat_amount`, `exempt_amount`, `zero_rated_amount`, `line_total`, each rounded half-up to 2 decimals. On a VAT-exclusive price, `vat_amount = vatable_amount × rate`. On a VAT-inclusive price with no claim, `vatable_amount = price ÷ (1 + rate)` and VAT is the difference, so the buyer pays exactly the shelf price.

A seller that is not VAT-registered charges no VAT: VATable items are reported as VAT-exempt and prices are taken as they are.

**Checks against BIR's examples (₱1,120 VAT-inclusive):** Senior Citizen or PWD pays ₱800; Solo Parent pays ₱900; Athlete or Coach pays ₱896 (₱800 + ₱96 VAT). Group meal ₱4,480 for 4 diners with 1 senior: senior pays ₱800, the other three ₱3,360, bill ₱4,160. These are test cases in `packages/tax-engine/cases/`.

**Totals:** sums of the rounded line values: gross, regular discounts, special discounts, VATable sales, VAT, VAT-exempt sales, zero-rated sales, total amount due.

**Rules are data, not code.** `discount_rules` holds, per category and effective date: rate, VAT treatment, eligible product flag, excluded item flags and cap. Accounting approves each rule row; the engine just applies it. Seed rows (inactive until approved):

| Category | Rate | VAT | Eligible | Source |
|---|---|---|---|---|
| SC (Senior Citizen) | 20% | Exempt | Medicines, medical, transport, hotels, restaurants, recreation, funeral; not children's meals, party packages, bulk orders, delivery fees | RR 7-2010 |
| PWD | 20% | Exempt | Same as SC | RR 5-2017 |
| SP (Solo Parent) | 10% | Exempt | Baby milk, supplements, diapers, prescribed medicines and vaccines for a child aged 6 or under | RR 1-2023 |
| NAC (Athletes and Coaches) | 20% | VAT on discounted amount | Per RR 13-2020 list | RR 13-2020 |
| SC_BNPC / PWD_BNPC (groceries) | 5% | Not exempt | Basic necessities and prime commodities; cap ₱125 a week | JAO 24-02 |

**VAT classes and BIR:** one printed invoice may mix VATable, zero-rated and exempt lines (RR 7-2024). BIR's EIS needs **one e-document per transaction class** (01 VATable, 02 zero-rated, 03 exempt, 04 RBE local sales), each with its own EIS unique ID and the same invoice number (API guide v2.3 §5). The engine returns totals per class so issuing can create those e-documents (§7.1).

### 6.4 Tax decisions Accounting must make before Step 2 ends

| # | Question | Default in this design |
|---|---|---|
| T-1 | VAT per line, or once on the invoice total? | Per line, then summed (no BIR rule found) |
| T-2 | Rounding mode | Half-up, 2 decimals, per line (no BIR rule found) |
| T-3 | Approve the seed rule rows above against the official RRs (RR 5-2017, RR 13-2020, RR 1-2023, JAO 24-02) | Rows inactive until approved |
| T-4 | Group meals | **Answered:** VAT-exclusive total ÷ number of diners (RMC 38-2012) |
| T-5 | Promo plus SC/PWD | **Answered:** never both; the higher applies (RR 7-2010 §5) |
| T-6 | Weekly grocery cap across separate purchases | Cap applied per transaction only; the seller cannot see other stores' purchases |
| T-7 | VAT on a VAT-inclusive price: the difference, or vatable × rate (can differ by one centavo) | The difference, so the total equals the price |
| T-8 | Non-VAT seller: how sales are classed and printed | VATable items reported as VAT-exempt, no VAT |
| T-9 | Start dates of the seed rules | As in `packages/shared/src/tax.ts`; to be checked with T-3 |

Accounting's test cases live in `packages/tax-engine/cases/*.json` (inputs and expected outputs) and run on every change. Property tests (`fast-check`) check that totals always equal the sum of lines and are never negative.

## 7. Invoicing (modules 6, 7, 8)

### 7.1 Drafts and issuing

Drafts live in `invoice_drafts` (editable). Issuing **inserts** a new row in `invoices`; issued rows can never be edited (SEC-IN-4, DB-2).

**Issue transaction** (`InvoiceService.issue`, one MySQL transaction, READ COMMITTED):

```
1. Lock the draft row (FOR UPDATE), check status = draft, company and branch limit
2. Check company access_mode = active, branch active, BIR settings present
3. Compute with tax-engine using rules effective now (Asia/Manila date);
   refuse if the total differs from the one the user saw (expectedTotalDue)
4. SELECT … FROM document_series WHERE company_id=? AND branch_id=? AND doc_type=? AND status='active' FOR UPDATE
5. serial_number = next_number; serial_no = format(prefix, serial_number)
6. Snapshot seller (company + branch) and buyer (customer or walk-in) into the invoice row
7. content_hash = SHA-256(canonical JSON of the invoice, lines and claims)        (RFC 8785)
8. INSERT invoices, invoice_items, invoice_discount_claims
9. For each transaction class present (01 VATable, 02 zero-rated, 03 exempt; 04 RBE when supported):
      INSERT eis_documents (class totals, eis_unique_id = YYYYMMDD + EIS Cert Number (8) + 8 random [A-Z0-9])
10. UPDATE document_series SET next_number = next_number + 1
11. UPDATE invoice_drafts SET status='issued', invoice_id=?
12. (no job yet: the PDF is made on first request; the Step 6 dispatcher picks up
    eis_documents in status pending)
13. audit.append('invoice.issue', …)   (locks this company's chain head)
COMMIT
```

- **Lock order is always: draft, then invoice row, then memo or series row, then audit chain head.** Every write path follows it, so no deadlocks.
- A rollback leaves `next_number` untouched, so numbers have no gaps and no duplicates.
- The concurrency test issues 1,000 invoices in parallel on one series and checks the numbers are exactly 1..1000.

### 7.2 Cancellation, memos and corrections

- **BIR has no cancel or void service** (API guide v2.3). Issued e-invoices are never deleted or altered (RMC 98-2026).
- **Cancel** (permission `invoice.cancel`, reason required): inserts a `cancellations` row and sets the status to `cancelled`; the number is kept. Allowed only **before** any of its e-documents reached BIR (nothing sent, or every try failed before BIR took anything: no connection, a failed sign-in, or a whole request refused with an error code other than E14 or E99), and also when what was sent **can never be accepted**: its unique ID carries an EIS certificate number the company no longer has (BIR refuses it, ERR006), and BIR neither accepted it nor may still hold it. The same holds for a credit memo. To be confirmed by the accounting sign-off. After that, the correction is a credit memo. An invoice with a standing memo cannot be cancelled until the memo is.
- **Credit memo** (BIR document type 03): own series, linked to the invoice and its lines, carries the original's EIS unique ID. Each line returns a quantity or takes off an amount. The money is a **share of what the invoice line charged**, so it follows the rates and discount rules of the sale: `creditShare` in the tax engine works from what earlier memos left, so pieces add up exactly to the line and can never exceed it. The invoice row is locked while a memo is issued.
- **Increases** go on a **new invoice** that references the original (`references_invoice_id`, printed on it). **Debit memos** (type 02) are not built: JSON v2.1 removes type 02 although guide v2.3 still lists it, so this waits for BIR's answer.
- **Outage invoices** (RMC 98-2026): during downtime the taxpayer issues a BIR-authorized manual invoice. Afterwards EIRS issues a **replacement e-invoice** from the normal series, storing the manual invoice number and date; it is transmitted like any other. Rates and discount rules are those of the manual invoice's date, which is also its sale date. A manual number has one standing replacement; cancelling it allows entering it again. The replacements list is the reconciliation report.

### 7.3 Sales views

Sales lists and summaries read invoices and memos. An invoice counts on its sale date, a memo on the date it is issued (Manila dates). Cancelled documents are counted but carry no amounts. Lists use keyset pagination on `(date, id)` with filters for dates and branch.

### 7.4 Documents (PDF)

- The PDF is drawn with PDFKit from the **issued rows only**, after they are checked against the fingerprint. A record that no longer matches is logged as SEV1 and never printed.
- Required content (RR 7-2024 §6(B)):
  - **Seller:** registered name; "VAT Reg TIN" or "Non-VAT Reg TIN" with branch code; branch address.
  - **Document:** a title containing the word **"Invoice"**, printed prominently; serial number printed prominently; date and time of issue (Manila).
  - **Buyer:** name, address and TIN. Mandatory on VAT invoices for sales of ₱1,000 or more to a VAT-registered buyer; blank lines otherwise.
  - **Lines and VAT:** quantity, unit cost, description; VATable, VAT, zero-rated and exempt breakdown with the "VAT-Exempt Sale" and "Zero-rated Sale" labels.
  - **Special discount:** a block with the ID type and number, the discount and the VAT-exemption breakdown, and a signature line (none for online sales). Solo Parent invoices also show the child's name.
  - **Footer:** the Acknowledgement Certificate (or PTU) number, the approved series range and the date issued, plus the software name, version and release (module 16).
- A reprint is marked **"REPRINT"**.
- Supplementary documents print **"THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX"**.
- PDF metadata dates are set to the issue time, so re-rendering gives the same bytes. The PDF's SHA-256 is stored in `document_files`.
- The original is drawn on the first download or email and stored under `DOCUMENT_DIR`, outside any web folder. The first download serves it; later downloads are drawn again with "REPRINT", and cancelled invoices with "CANCELLED". Downloads and emails are audited. A record that no longer matches its fingerprint, or a stored file that cannot be drawn again byte for byte, is refused (`409 DOCUMENT_CHANGED`) and raises an alert.
- A stored file that is missing or altered is drawn again and accepted only if it is byte for byte the same. A later layout change cannot reproduce old files, so the document folder is part of the backups.
- The layout is in `packages/documents/src/invoice-pdf.ts`, kept apart because BIR's final field list is still to confirm (specifications 9.2).

## 8. BIR transmission (modules 12, 14)

### 8.1 Adapter interface (`packages/bir-adapter`)

```ts
interface BirAdapter {
  makeEisUniqueId(input): string;                         // 24 chars (as reported)
  buildPayload(doc: IssuedDocument): BirDocumentJson;     // BIR JSON format
  login(cred: BirCredential): Promise<BirSession>;        // session key + token (6 h, as reported)
  submitBatch(s: BirSession, docs: SignedDoc[]): Promise<BatchReceipt>;   // 1–100 docs
  inquire(s: BirSession, ref: string): Promise<DocResult[]>;
  health(cred: BirCredential): Promise<HealthResult>;
  classifyError(code: string): 'retry' | 'fix_and_retry' | 'permanent' | 'duplicate';
}
```

- Versioned by BIR guide version (`v2_3/`), so a new BIR guide is a new folder, not edits everywhere.
- **Login** (guide v2.3): the client makes a random 32-character key and sends it with the user ID and password, encrypted with BIR's RSA public key. BIR returns an **auth token (valid 6 hours) and its own session key**.
- **Headers** on every call: `accreditationId` (the EIS Cert Number), `applicationId`, `datetime`, and `authToken` after login, plus a signature keyed with the application key (login) or the session key (after).
- **Signing:** each document is signed RSA PKCS#1 v1.5 with SHA-256 (RS256) using the taxpayer's key.
- **Encryption:** each batch is encrypted AES-256-CBC with PKCS5 padding using the session key, with the IV taken as BIR's sample code takes it (first 16 characters of the key). This is BIR's prescribed scheme, kept inside the adapter as a recorded exception to SEC-CR-5.
- Built with `jose` and Node `crypto` only.
- **Limits:** 1–100 documents per batch; 1–1,000 lines per document; on the certification portal, **one call every 10 seconds** per application (error E19).
- **Results:** batch receipt gives a reference; final registration comes "within the next business day", by inquiry or by callback (an HTTP **PUT** to our endpoint).
- **Live sending:** accepted only from **up to 4 whitelisted IP addresses** per application; the production URL is sent by BIR after the Permit to Transmit, which applies only on the Commissioner's directive (RMC 98-2026).
- Credentials come from a `CredentialResolver`: in Mode A the client's own; in Mode B per company, or the ESP's if BIR says so (B7). Private keys are decrypted only inside the worker, in memory (SEC-KM-3).
- `environment`: `certification` (eis-cert.bir.gov.ph) or `live`. Switching a company to live needs a recorded Permit to Transmit, a step-up login by the client admin, and is audited.

**As built (Step 6).** The adapter is plain functions and one `BirClient` class (`login`, `submit`, `inquire`), not the single interface above; the rules about addresses live in `settings.ts` (one address per environment from `BIR_BASE_URL` for the fake, `BIR_CERT_URL`, `BIR_LIVE_URL`; https except to this machine; the fake BIR refused when `NODE_ENV=production`; a sandbox company refused for live) and are used by the worker and by the settings screen's connection test. The client never follows a redirect and never calls any other address (INF-6). Version folders (`v2_3/`) are not made yet: there is one version. The callback is optional and off by default (see below); results come by inquiry. The details of BIR's format that are not in the research (field names for buyer and items, the correction codes) are in [fake-bir-assumptions.md](fake-bir-assumptions.md) A-18 and A-19 and must be checked against BIR's files when they are saved to `docs/bir/`.

### 8.2 Sending pipeline (worker)

The unit of sending is an **e-document** (`eis_documents` row: one per invoice or credit memo per transaction class).

```
dispatcher (every 10 s per company and environment; certification portal: max one BIR call per 10 s)
  → claim up to 100 pending e-documents (SKIP LOCKED); clock check (stop if off by more than 10 minutes)
  → login or reuse token (renew before 6 h)
  → buildPayload → re-check content_hash against the stored invoice (stop if different: SEV-1)
  → sign each → encrypt batch → submitBatch
  → store transmission_batches (BIR reference) and one transmissions row per e-document (attempt_no)
  → status: received (BIR has it; this is what the 3-day rule needs); schedule inquiry (60 s, then backoff)
inquiry job (or callback PUT)
  → SUC001: registered; store BIR reference; webhook event
  → SYN003 (duplicate ID): treat as received, then confirm by inquiry
  → retry class (timeout, 5xx, E-codes for token/session): back to pending with next_attempt_at
  → fix_and_retry (ERR001 seller TIN, ERR006 cert number, credentials): failed_needs_action; alert client admin
  → permanent (SYN004 format, ERR002 date, ERR004 totals, ERR011–015): failed_needs_action; alert our on-call
```

- **As built:** two worker jobs. `bir-send` (every 10 s) takes, for each company with documents due, up to 100 e-documents with `SELECT … FOR UPDATE SKIP LOCKED`, locks their invoice or memo rows, skips cancelled ones, marks the rest `sending` with a 5-minute lease, re-checks each against its fingerprint, builds and signs the payloads, **stores the batch (submit ID) and one `transmissions` row per e-document, then calls BIR**, and marks the documents `received` when BIR acknowledges the batch. `bir-result` (every 15 s) asks BIR about each batch that is due and settles every document. A failed sign-in, or a connection that was never made, counts as not sent: the document waits on the retry schedule (and may be cancelled) instead of being treated as a lost reply. A run that died after claiming leaves documents `sending` with an expired lease; the next run puts them back unless a batch is waiting for its result.
- **Settling a batch:** `SUC001` → `registered`, with the `invoice.transmitted` or `memo.transmitted` webhook once all e-documents of that invoice or memo are registered. `SYN003` → `duplicate`: registered if an earlier try of ours was accepted, otherwise `received` plus a SEV-3 alert asking someone to confirm in BIR's portal. A result code that means "fix a setting or key" (`ERR001`, `ERR006`, `SYN002`) → `failed_needs_action`, SEV-3; any other refusal → `failed_needs_action`, SEV-2. Either way the audit trail gets `transmission.failed_needs_action` and the `…transmission_failed` webhook goes out. BIR saying it never got the batch (process status 03) → the documents go back to `retrying` at once, with the same unique IDs, in a new batch. A document missing from a finished result is treated the same way.
- **Inquiry waits** for a batch still processing: 15 s, 1 min, 5 min, 15 min, then every hour; after 72 hours a SEV-2 alert and a person may press "Send again".
- **Pacing:** the certification portal allows one call every 10 seconds per application (E19). `bir-send`, `bir-result` and `bir-health` reserve their turn through one shared gate per company, so they queue instead of colliding. Calls inside a login renewal are not gated; an E19 there is a "retry". The fake BIR and live are not gated.
- **Held, not failed:** no credential saved, no EIS certificate number, an expired credential, no address for the environment, the fake BIR on a production server, a sandbox company set to live, or a clock more than 8 minutes off network time: the documents stay `pending`, one alert is raised for the cause, and sending resumes by itself once it is fixed (the alert is then resolved). The clock check uses SNTP (`BIR_NTP_SERVER`, default `ph.pool.ntp.org`) and is cached for 5 minutes; an unreachable time server does not stop sending (BIR's own E05 check still applies).
- **Content check:** before sending, the invoice or memo must match its stored fingerprint and the e-document its own. A mismatch is a **SEV-1** alert, the document is **not** sent and goes to `failed_needs_action`. A debit memo has no place in BIR's JSON v2.1 and is refused the same way (SEV-2) [A-6].
- **Changing environment** (fake ↔ certification ↔ live) is refused while any e-document is still waiting, retrying or needing action, so a document made for one environment never leaves for another. This is stricter than the plan and is recorded as a deviation.
- **Retry waits:** 1, 5, 15, 60 minutes, then every 60 minutes until accepted. The EIS unique ID never changes, so a resend can never create a second BIR record.
- **Cancelled invoices:** the dispatcher locks the invoice row (the same lock cancelling takes) when it claims its e-documents, and skips cancelled ones, so an invoice cannot be cancelled and sent at the same moment.
- **Lost reply:** a timeout after sending counts as "unknown". The next step is always an inquiry, never a blind resend.
- **Age alerts:** `queue-age-alerts` runs every 15 minutes and alerts (SEV-3 after 24 hours, SEV-2 after 48) when an e-document has not reached **received** (BIR's limit is 3 calendar days, RR 8-2022 and RMC 110-2026). Waiting for final registration (up to the next business day) does not raise these alerts. Cancelled documents are not counted. Each alert is made once per oldest document and is resolved when the queue clears.
- **Callback** (optional, decision C15): **built, off by default** (`BIR_CALLBACK=on`). BIR's PUT to `/api/v1/receive_invoice_result` is checked with the session key of the company's current BIR login (the worker saves it, encrypted, in `bir_sessions` at each login; the API reads it). A good call does one thing: it sets the batch's next inquiry to now, so the worker asks BIR at once. It does **not** feed the result handler: BIR's signature does not cover the body (assumption A-8), so a result on a tax document must come from BIR's own answer to our own question (threat model S-6). Inquiry stays the primary path; a missed or forged callback costs at most one extra question. The format of BIR's real callback is unconfirmed, so this follows the fake BIR until the certification run.
- **Test data never goes live:** sandbox companies (section 10.3) are bound to the fake BIR or the certification portal only; the dispatcher refuses otherwise.

### 8.3 Transmission status (shown to users)

| `eis_documents.status` | Screen label (specifications 9.1) |
|---|---|
| `pending`, `sending` | Issued, waiting for BIR |
| `received` | Sent to BIR (batch reference), awaiting registration |
| `registered` | Transmitted (with BIR reference) |
| `retrying` | Transmission failed (retrying) |
| `failed_needs_action` | Transmission failed (needs action), with the reason |
| `cancelled` | Cancelled: not to be sent |

An invoice's transmission status shown on screen is the **least advanced** of its e-documents. Document status (`issued`, `cancelled`) is kept separate.

### 8.4 Online / Offline / Degraded indicator (item 11)

- The `bir-health` job runs every 60 seconds per active BIR credential and stores the result in `system_status`.
- **Online:** last BIR check succeeded within 60 seconds and the failed queue is below the threshold.
- **Degraded:** BIR reachable, but at least one document needs action, or the oldest waiting document is older than 30 minutes (constants in `apps/worker/src/bir/health.ts` for now; set them from real volumes).
- **Offline:** last successful check older than 120 seconds.
- A blip is not an outage: after one failed check the light keeps its old state until two minutes have passed without a good one. The two minutes count from the **last good check**, not from when BIR stopped, so Offline shows between about one and three minutes after BIR stops. Degraded shows at the next 60-second run, not at once. The probe signs in with its own client, never the sender's session.
- The header polls `GET /api/status` every 30 seconds and shows the badge with the count of documents waiting and the count needing action. If the worker has stopped (the stored light is more than 3 minutes old) the badge shows Offline. A company with no credential yet shows "BIR not set up". Issuing continues while offline.

## 9. Worker jobs

| Job | Trigger | What it does |
|---|---|---|
| `bir-send` | Every 10 s | Section 8.2 (the dispatcher) |
| `bir-result` | Every 15 s | Section 8.2 (asks BIR about each batch that is due) |
| `bir-health` | Every 60 s | Indicator |
| `queue-age-alerts` | Every 15 min | 24 h / 48 h alerts |
| `render-pdf` | On issue | Section 7.4 |
| `render-report` | Not built: reports are made on request, up to 100,000 rows (5,000 as PDF). Add it if real volumes need more | PDF/XLSX to `generated_files` |
| `webhook-deliver` | On BIR result, cancel | Signed POST; retries 1, 5, 15, 60 min, then hourly for 24 h |
| `import` | Not a worker job: the API process does it (section 10.4) | |
| `build-export` | Not a worker job: the API process builds the package in the background after the request (section 11.1) | |
| `audit-anchor` | Daily 00:30 PHT | Sign each company's chain head; write outside the database |
| `audit-verify` | Daily 01:30 PHT; on demand | Recompute chains; alert SEV-1 on mismatch |
| `field-key-rotate` | By hand after adding a key version ([key-rotation.md](key-rotation.md)) | Re-encrypt fields that may change to the newest key version |
| `license-check` | Daily (Mode A) | Section 11.2 |
| `key-age` | Daily 03:10 PHT | Note the day the active field-encryption key was first seen; SEV-3 alert (`key_age`) a year later, cleared by a newer key version |
| `cert-check` | Daily 03:00 PHT | Read the certificate files named in `CERT_CHECK_FILES` (`name=path,...`); SEV-3 alert 30 days before the end date, SEV-2 at 7 days or after; resolved when all are fine |
| `backup-check` | Hourly (Mode A, `BACKUP_CHECK=on`) | Read the backup report; raise a SEV-2 alert and log an error (`backup_problem`) if a change log is older than 15 minutes, or a dump or documents copy older than 26 hours, or a run failed |
| `cleanup` | Hourly | Expired sessions, tokens, generated files past expiry, old import files |

**Runner:** claims jobs with `SELECT … FOR UPDATE SKIP LOCKED`, marks them `running` with a lease (5 minutes), and retries with backoff up to `max_attempts`, then `dead` plus an alert. A crashed worker's lease expires and the job is picked up again; jobs are written to be safe to run twice.

## 10. Client integration (module 17)

### 10.1 Client API (`/v1`)

- **Auth:** `Authorization: Bearer eirs_live_<keyId>_<secret>` (SEC-API-1). The key fixes company, branch, allowed actions and environment.
- **Issue:** `POST /v1/invoices` with `posReference`, sale time, lines by product code, optional customer, optional discount claims, and the POS's own totals.
  - EIRS computes with the tax engine. If any POS total differs from EIRS's by more than 0.01, it returns `422 TOTALS_MISMATCH` with both values per field.
  - Unknown product codes are rejected, never created.
  - Walk-in sales need no customer TIN.
- **Same sale, one invoice:** `(company_id, pos_reference)` is unique. A repeat with the same body returns `200` with the original invoice. A repeat with a **different** body (hash differs) returns `409 DUPLICATE_REFERENCE_CONFLICT`.
- Full endpoint list: [api-and-screens.md §3](api-and-screens.md#3-client-api-v1).

### 10.2 Webhooks

Events: `invoice.transmitted`, `invoice.transmission_failed`, `invoice.cancelled`, `memo.transmitted`, `memo.transmission_failed`. Signed per SEC-API-6, address checks per SEC-API-7. Payload carries IDs and statuses only; the client fetches details with its key.

### 10.3 Test area

Each client company can have a **sandbox company** (`companies.sandbox_of`), created on demand, with copies of branches, series (separate numbers) and products. Test keys belong to the sandbox, so every existing company filter already keeps test data apart. Sandboxes are bound to the fake BIR (Mode B) or the certification portal, never live (section 8.2).

### 10.4 File upload

`POST /api/uploads` takes the file as the raw request body (up to 10 MB). The file is read in memory and **not kept**: its SHA-256 and its rows are saved, row values encrypted until processed. Rows are then issued in the background **inside the API process** (issuing is the same code the screens and `/v1` use), as the person who uploaded, with their permission re-checked for each invoice; unfinished uploads resume after a restart. Each row needs a `pos_reference`, so re-uploading the same file issues nothing twice. The result file (XLSX) lists each row as issued (with serial number) or rejected (with code and message). Limits and file checks per SEC-IN-2; columns in [client-api.md](client-api.md#6-uploading-a-file-instead).

## 11. Exit, license, configuration (modules 16, 18, 19)

### 11.1 Full export

The API process writes a ZIP in the background after the request (built in Step 8; the worker is not involved). The package:

- CSV and JSON per table, with a field dictionary.
- A PDF per issued document, named by serial number.
- Reports (XLSX, PDF).
- The audit trail with hash values, so the client can verify the chain itself.
- Transmission history with BIR references.
- `manifest.json` with each file's SHA-256 and record counts.

The package is stored encrypted at rest. It downloads over an authenticated link that expires after 7 days (specifications 12.2). Exports work when the company is `read_only`. After exit, the company is set to `read_only` for 90 days, then `closed`. Data is kept for the legal retention period, then deleted with a certificate of deletion (runbook).

### 11.2 License (Mode A)

- License file = JSON `{licenseId, customer, plan, maxBranches, issuedAt, expiresAt}` signed Ed25519 by our license server. The public key is built into the image.
- `license-check` (daily, 02:15 PHT) posts only `{licenseKey, version, installationId}` and receives a renewed signed file. If our server is unreachable, the current file is honoured for 30 days past its last successful check. Loading an old, expired file again gives no new grace, and neither does a refusal from our server. Our side is `apps/license-server` (issues and renews files; holds no invoice data).
- Lapsed or expired: the company becomes `read_only` (no new documents; viewing and export work). Never a remote kill switch.

### 11.3 Version and settings (module 16)

- Release CI writes `system_settings` keys `software.name`, `software.version`, `software.release_no`, `software.release_date` during deploy, using the migrator credentials. The app user cannot change them.
- Shown on the login footer, the About panel and every PDF footer (item 10). `GET /api/version` serves them.
- Other settings (thresholds, walk-in text, serial format) are changed by authorized users and audited.

## 12. Audit trail (module 11)

- `audit.append(tx, event)` is the only way to write audit rows. It runs inside the caller's transaction:
  1. `SELECT last_seq, last_hash FROM audit_chain_heads WHERE company_id=? FOR UPDATE`
  2. Build the row: `seq = last_seq + 1`, `prev_hash = last_hash`, `row_hash = SHA-256(prev_hash ‖ canonical JSON of the row fields)`
  3. Insert the row and update the chain head.
- Before and after values hide encrypted fields (`"tin": "[encrypted]"`) and secrets.
- Events covered: specifications 9.5 (logins, failed logins, every document action including print and download, master data changes, tax, users, roles, settings, exports, transmissions, backups, restores, version changes), plus API calls by API clients and support grants.
- Platform events (Mode B staff) use a platform chain (`company_id` null).
- Backups, restores and version changes go to the platform chain and every company's. The worker's `system-audit` job (at start and hourly) writes them: `backup.completed` / `backup.failed` from `backup_runs` (successful change-log copies, every 15 minutes, stay in `backup_runs` only), `backup.restored` from the notes the restore tool leaves in `system_settings` of both the restored database and the one that was backed up (so a practice restore is on record too), and `software.version_changed` when the running version or release differs from the last one recorded.
- Account events (sign-in, failed sign-in, lock, sign-out, password and two-step changes) belong to no company: they go to the platform chain and are copied into the chain of every company the account actively belongs to, so its administrator sees them.
- Anchoring and verification: SEC-AL-3; the auditor screen has "Verify chain" with the result.

## 13. Deployment

### 13.1 Staging and Mode B production (VPS)

- Ubuntu 24.04 LTS + CloudPanel, hardened per SEC-INF. Nginx serves `apps/web/dist` and proxies `/api`, `/v1` (and `/bir/callback` if used) to `127.0.0.1:3000`.
- PM2 runs `eirs-api` (1 process to start; cluster later after rate limits move to MySQL) and `eirs-worker` (1 process). Each runs as its own Unix user.
- **Release folders:** `/srv/eirs/releases/<version>`, with `current` as a symlink. Secrets in `/srv/eirs/shared/secrets/` (0600), decrypted from SOPS at deploy.
- **Deploy** (GitHub Actions, environment approval required):
  1. Build once in CI; `pnpm deploy --prod` per app; upload the tarball and its attestation.
  2. On the server: verify the checksum.
  3. Run a backup.
  4. Run migrations with `eirs_migrator`.
  5. Write the version settings.
  6. Switch the symlink and `pm2 reload`.
  7. Health check. If it fails, switch the symlink back. A migration that cannot be reversed must be declared in the pull request.

### 13.2 Mode A (client server)

- Files are in `deploy/mode-a/` (written in Step 8, **not yet run**: [README](../deploy/mode-a/README.md)). `docker-compose.yml`:
  - `web` (Nginx: TLS, the screens, sends `/api` and `/v1` to the API; the client's certificate or a generated one)
  - `api`, `worker`
  - `db` (MySQL 8.4 on a network with no route out; TLS required; not published)
  - `backup` (change logs every 5 minutes, daily encrypted dump and documents copy, written with age to the officers' public keys)
  - `tools` (by hand only: set-up, migrations, first company, restore)
- `install.sh`:
  1. Checks the server and the signatures on the images.
  2. Makes all secrets on that server, one file per program, mode 0600 (SEC-MA-2); never overwrites; refuses a half-made set.
  3. Pulls and starts the database, then runs set-up, migrations, grants and reference data.
  4. Starts the rest and waits for the API. There is no default administrator: the next step, `bootstrap`, prints a one-time invitation link.
- `update.sh`: verify the signed bundle and every image → full backup → pull → migrate → restart → health check; if the API is not healthy, put the previous images back. Database changes must only add.
- `.github/workflows/release.yml`: on a version tag, build the five images, Trivy scan (pinned image), SBOM, keyless cosign signatures, a signed `images.env` and install bundle, GitHub release. Not yet run.
- Remote support: [docs/support/remote-support.md](support/remote-support.md). Client onboarding: [docs/onboarding/](onboarding/client-onboarding-kit.md).
- Minimum server (to confirm by load test): 2 vCPU, 4 GB RAM, 40 GB SSD, fixed public IP (BIR approval of the server address, as reported).

### 13.3 CI/CD workflows (`.github/workflows`)

| Workflow | When | Does |
|---|---|---|
| `ci.yml` | Every PR and push to `main` | Install (frozen), lint, type-check, unit tests, integration tests (MySQL service container), route × role tests, separation tests, build, `pnpm audit`, OSV-Scanner, licence check |
| `security.yml` | Every PR; weekly | CodeQL, gitleaks |
| `e2e.yml` | Every PR touching web/api; nightly | Playwright against api + web + fake-bir + MySQL |
| `deploy-staging.yml` | Merge to `main` | Build artifact, deploy to staging, smoke test |
| `nightly.yml` | Nightly | ZAP baseline on staging, audit-chain verify on staging, dependency scan |
| `release.yml` | Tag `v*` | Build, SBOM, Docker images (Mode A), Trivy, cosign sign, attestations, GitHub release with notes |
| `deploy-production.yml` | Manual, approved (Mode B only, after accreditation) | Section 13.1 |

## 14. Testing

| Level | Tool | Covers | Where |
|---|---|---|---|
| Unit | Vitest, fast-check | Tax engine, money, serial format, EIS ID, crypto, hash chain, permission matrix, error classification | Every package |
| Accounting cases | Vitest over `cases/*.json` | Every tax and discount case Accounting signs | tax-engine |
| Integration | Vitest + supertest + real MySQL (`eirs_test`) | Every endpoint: happy path, validation, permission per role, company separation | api |
| Concurrency | Vitest, parallel requests | Numbering, POS reference, audit chain under load | api |
| Database rules | SQL as `eirs_app` | Forbidden UPDATE/DELETE fail; triggers fire | db |
| BIR scenarios | fake-bir scenarios | Accept, reject per code, timeout, lost reply, duplicate, token expiry, clock error, BIR down then back | worker + adapter |
| End to end | Playwright | Login with MFA → set-up → issue → PDF → Transmitted; cancel; memo; reports; indicator states | e2e.yml |
| Security | ZAP, CodeQL, audits, internal pen test, outside VAPT | SEC-xx | Per baseline §7 |
| Load | k6 | Issue rate and report speed at expected peak; worker throughput | Steps 8, 9 |
| Restore | Scripts | Restore backup, verify chain and serial continuity, measure RTO/RPO | Steps 8, 9 |

**Test data:** a seed script makes made-up companies, branches, customers (fake TINs in valid format), products and invoices. Real data is never used in tests.

**Performance targets (proposed, to confirm by load test):** issue an invoice p95 under 500 ms; lists p95 under 1 s; 10,000-row report under 30 s (async); dispatcher at least 100 documents per batch every 10 s per company.

## 15. Blocked until BIR answers

**Resolved on 16 December 2026** (BIR files and RMC 98-2026): EIS API guide v2.3 and JSON v2.1; EIS unique ID format; invoice title and fields (RR 7-2024); VAT-class split (per e-document); no BIR cancel service; offline issuing (replacement e-invoice). The fake BIR follows guide v2.3; real certification tests still run from staging.

| Still open | Blocks | Until then |
|---|---|---|
| Debit memo (type 02) in production | Debit memos | Off by default (§7.2) |
| Special-category sales book column layouts | Report layouts | Specifications 9.3 columns as templates |
| Deadline for replacement e-invoices after downtime | Alert timing | Setting, default 3 days |
| Mode B credentials (ESP or client) | CredentialResolver | Per-company credentials |
| Production URL and IP whitelist | Live sending | Certification environment only |
| JSON v2.1 is marked "proposed changes" | Payload | Follow v2.1; watch the portal |
