# EIRS API and Screens

Every permission, endpoint and screen. The permission matrix here is the one the code seeds and the one specifications section 6.1 must show (Annex A item 14.5). Design rules are in [system-design.md](system-design.md); tables in [data-model.md](data-model.md).

---

## 1. Permissions and roles

Roles from C3 and specifications 6.1. ✓ = allowed. **Own branch** = limited to the user's branch if their membership has one.

| Permission | Client admin | Encoder / cashier | Accountant | Auditor |
|---|---|---|---|---|
| `company.view` | ✓ | | ✓ | ✓ |
| `company.manage` (company, branches, number series) | ✓ | | | |
| `user.view` | ✓ | | | ✓ |
| `user.manage` (invite, change role, deactivate) | ✓ | | | |
| `customer.view`, `product.view` | ✓ | ✓ | ✓ | ✓ |
| `customer.manage`, `product.manage` | ✓ | ✓ | | |
| `tax.view` | ✓ | | ✓ | ✓ |
| `tax.manage` (VAT rate, discount rules) | ✓ | | ✓ | |
| `invoice.view` | ✓ | ✓ own branch | ✓ | ✓ |
| `invoice.create` (drafts), `invoice.issue` | ✓ | ✓ own branch | | |
| `invoice.cancel` | ✓ | | ✓ | |
| `invoice.replace_manual` (replacement e-invoice for a manual outage invoice) | ✓ | | ✓ | |
| `memo.issue` (credit memos; debit memos only if turned on) | ✓ | | ✓ | |
| `document.download` (PDF, print, email) | ✓ | ✓ own branch | ✓ | ✓ |
| `sales.view` | ✓ | | ✓ | ✓ |
| `report.view`, `report.export` | ✓ | | ✓ | ✓ |
| `audit.view`, `audit.verify` | ✓ | | ✓ | ✓ |
| `transmission.view` | ✓ | | ✓ | ✓ |
| `transmission.retry` | ✓ | | ✓ | |
| `alert.acknowledge` | ✓ | | ✓ | |
| `upload.create` (sales files) | ✓ | ✓ own branch | ✓ | |
| `bir.manage` (BIR keys, certification/live switch) | ✓ (step-up) | | | |
| `apikey.manage`, `webhook.manage` | ✓ (step-up) | | | |
| `export.full` (full data export) | ✓ (step-up) | | | |
| `settings.manage` | ✓ | | | |
| `license.manage` (Mode A) | ✓ | | | |

**Nobody** can edit or delete an issued document or an audit record: no such permission or endpoint exists.

**Platform roles (Mode B only):**

| Permission | ESP admin | ESP support |
|---|---|---|
| `platform.companies` (onboard, suspend, read-only, close) | ✓ | |
| `platform.status` (system health, queues, all alerts) | ✓ | ✓ |
| `platform.backups` (backup reports, restore requests) | ✓ | |
| `platform.support_grant.request` | ✓ | ✓ |
| `platform.support_grant.approve` (not their own) | ✓ | |
| `platform.version` (view release records) | ✓ | ✓ |

**API clients:** allowed actions per key, chosen by the client admin from `invoice.issue`, `invoice.read`, `invoice.pdf`, `invoice.cancel`, `memo.issue`, `product.read`.

---

## 2. Screens' API (`/api`)

Session cookie + CSRF header on changes. All responses `Cache-Control: no-store`. Lists use `?cursor=&limit=` (max 100).

### Authentication and profile
| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/api/auth/login` | public | Throttled |
| POST | `/api/auth/mfa` | partial session | TOTP or recovery code |
| POST | `/api/auth/mfa/enrol`, `/api/auth/mfa/confirm` | partial session (first login) | Returns QR data once; recovery codes once |
| POST | `/api/auth/logout` | session | |
| POST | `/api/auth/password/forgot`, `/api/auth/password/reset` | public | Same response whether the email exists or not |
| POST | `/api/auth/invite/accept` | public (token) | |
| POST | `/api/auth/passkey/options`, `/api/auth/passkey` | partial session | A passkey instead of the code |
| POST | `/api/auth/step-up` | session | Password + TOTP |
| POST | `/api/auth/step-up/passkey/options`, `/api/auth/step-up/passkey` | session | Password + passkey |
| GET | `/api/me/passkeys` | session | |
| POST, DELETE | `/api/me/passkeys/options`, `/api/me/passkeys[/:id]` | session (step-up) | Add or remove your own; emails you |
| GET | `/api/me` | session | User, memberships, permissions, active company. For our staff also `platform` (role and permissions) and, inside a client's company under a support grant, `support` (company, its access mode, ticket, end time) |
| POST | `/api/me/company` | session | Switch active company (rotates session) |
| POST | `/api/me/password` | session | Ends other sessions |
| POST | `/api/me/mfa/change`, `/api/me/mfa/change/confirm` | session (step-up) | Replace your authenticator: start returns a QR and a sealed 10-minute token; the secret changes only when a code from the new app is confirmed. New recovery codes shown once; other sessions ended; emails you |
| GET, DELETE | `/api/me/sessions[/:id]` | session | |

### Company set-up
| Method | Path | Permission |
|---|---|---|
| GET, PATCH | `/api/company` | `company.view` / `company.manage` |
| GET, POST, PATCH | `/api/branches[/:id]` | `company.view` / `company.manage` |
| GET, POST, PATCH | `/api/series[/:id]` | `company.view` / `company.manage` (locked fields refused after first use) |
| GET | `/api/users` | `user.view` | |
| POST, PATCH | `/api/users/invite`, `/api/users/:id` | `user.manage` | Invite a user; change a role or branch |
| POST | `/api/users/:id/deactivate`, `/reactivate`, `/reset-mfa` | `user.manage` |
| GET | `/api/roles` | `user.view` | The matrix, read-only |
| GET | `/api/users/access-review` | `user.view` | Quarterly review export |

### Master data and tax
| Method | Path | Permission |
|---|---|---|
| GET, POST, PATCH | `/api/customers[/:id]` | `customer.view` / `customer.manage` |
| POST | `/api/customers/search` | `customer.view` (by TIN through the blind index, or by name; POST keeps both out of URLs and logs) |
| GET, POST, PATCH | `/api/products[/:id]` | `product.view` / `product.manage` |
| GET, POST | `/api/tax/rates` | `tax.view` / `tax.manage` |
| GET, POST | `/api/tax/discount-rules`, POST `/:id/approve` | `tax.view` / `tax.manage` |
| POST | `/api/tax/preview` | `invoice.create` | Runs the tax engine on a draft without saving |

### Invoices, memos, sales
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET, POST, PATCH, DELETE | `/api/drafts[/:id]` | `invoice.create` | Only drafts can be changed or discarded |
| GET | `/api/drafts/options` | `invoice.create` | Branches the user may issue from (cashiers have no `company.view`) |
| POST | `/api/drafts/:id/issue` | `invoice.issue` | Issue transaction (system-design 7.1). Optional `expectedTotalDue`: refused if the server computes another total |
| GET | `/api/invoices` | `invoice.view` | Filters: dates, branch, customer, status, serial. Transmission status and source filters arrive with Steps 6 and 7 |
| GET | `/api/invoices/:id` | `invoice.view` | Lines, claims (ID number masked), e-documents, cancellation, and whether the record still matches its fingerprint. Transmissions and memos arrive with Steps 4 and 6 |
| GET | `/api/invoices/:id/pdf` | `document.download` | First download is the original, later ones are marked REPRINT. Audited |
| POST | `/api/invoices/:id/email` | `document.download` | `{ to }`; sends the original PDF. Not for cancelled invoices. Audited |
| POST | `/api/invoices/:id/cancel` | `invoice.cancel` | Reason required; only while BIR does not have it and cannot get it (nothing sent, every try failed before BIR took anything, or sent with a certificate number that is no longer the company's: system-design §7.2) |
| GET, POST | `/api/replacements` | `invoice.replace_manual` | List for reconciliation; POST enters a manual invoice and issues its e-invoice in one step (`manualInvoiceNo`, `manualInvoiceDate` and the draft fields) |
| GET, POST | `/api/replacements/options`, `/api/replacements/preview` | `invoice.replace_manual` | The editor's branch list and live totals, at the rates of the sale date |
| POST | `/api/invoices/:id/memos/preview` | `memo.issue` | What the lines would credit; saves nothing |
| POST | `/api/invoices/:id/memos` | `memo.issue` | Credit memo: each line a quantity or an amount; optional `expectedTotal`. Increases use a new invoice (`referencesInvoiceId` on the draft) |
| GET | `/api/memos[/:id]`, `/api/memos/:id/pdf` | `invoice.view` / `document.download` | |
| POST | `/api/memos/:id/cancel` | `invoice.cancel` | Reason required; same rule as cancelling an invoice |
| GET | `/api/sales`, `/api/sales/summary?from=&to=&period=day|month&branchId=` | `sales.view` | Invoices and memos together; memos are negative |

### Reports, audit, transmissions, status
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/reports` | `report.view` | The reports this user may run |
| GET | `/api/reports/:report?from=&to=&branchId=&period=` | `report.view` | Columns, rows (first 500) and totals. Reports listed in section 4, some need a further permission |
| GET | `/api/reports/:report/file?…&format=pdf|xlsx` | `report.export` | The file; its SHA-256 is written to the audit trail |
| GET | `/api/files/:id` | owner's permission | **Not built, and not needed so far:** the full export is downloaded through `/api/exports/:id/file` and report files through `/api/reports/:report/file`. Kept as the place for any later stored file |
| GET | `/api/dashboard` | `invoice.view` (every company role) | Sales only with `sales.view`, BIR counts only with `transmission.view`; a cashier's branch limit applies |
| GET | `/api/audit?from=&to=&actor=&action=&entity=&entityId=` | `audit.view` | Dates are Manila days, both included; `actor` is a user id or part of a name or email; `entity` is the kind of record (`entityType` also works) |
| POST | `/api/audit/verify` | `audit.verify` | Starts a chain check; result shown on screen |
| GET | `/api/transmissions` | `transmission.view` | E-documents, newest first; filter `status`, cursor paging (100). Default: everything not yet registered. Shows the last BIR answer |
| POST | `/api/transmissions/:id/retry` | `transmission.retry` | `:id` is the e-document. Only `failed_needs_action`; not a cancelled document; audited; same unique ID |
| GET | `/api/status` | `invoice.view` (every company role) | Indicator: online/offline/degraded/not set up, waiting count, failed count, open alerts. Shown offline when the worker's last write is more than 3 minutes old |
| GET | `/api/approvals` | `invoice.view` | Held changes (last 50), whether second approval is on, and whether you may approve each |
| POST | `/api/approvals/setting` | `bir.manage` (step-up) | `{required}`. On: immediate, needs two people with `bir.manage`. Off: held for approval |
| POST | `/api/approvals/:id/approve` | step-up; `bir.manage` (BIR kinds, turning off) or `memo.issue` (memo) | Not the requester; runs the held action; a failure marks it `failed` |
| POST | `/api/approvals/:id/reject` | the requester (withdraw) or an approver | Optional `note` |
| GET | `/api/alerts` | `transmission.view` | Open alerts (`?open=false` for all) |
| POST | `/api/alerts/:id/acknowledge` | `alert.acknowledge` | Audited |

### Integration, exit, settings
| Method | Path | Permission |
|---|---|---|
| GET, POST | `/api/api-clients`, POST `/:id/rotate`, `/:id/revoke` | `apikey.manage` (secret shown once) |
| GET, POST | `/api/sandbox` | `apikey.manage` (the test company) |
| GET, POST, PATCH | `/api/webhooks[/:id]`, POST `/:id/secret`, `/:id/test` | `webhook.manage` (secret shown once) |
| GET | `/api/webhooks/:id/deliveries` | `webhook.manage` |
| POST, GET | `/api/uploads`, `/api/uploads/:id`, GET `/api/uploads/options`, `/:id/result` | `upload.create` |
| GET, POST | `/api/exports` (list, start one) | `export.full` (step-up) |
| GET | `/api/exports/:id/file` | `export.full` | The package. The stored file's checksum is checked first; the link ends 7 days after the export is ready |
| GET, PUT | `/api/bir/credentials` | `bir.manage` (step-up; GET too). Secrets are write-only and never returned; GET shows metadata and which environments are allowed. PUT saves a new version (RSA key of 2,048 bits or more required) and revokes the old |
| POST | `/api/bir/environment` | `bir.manage`. With second approval on, this and the credential PUT answer `{pending:true, approvalId}` and wait for approval. Needs the EIS certificate number and a saved credential for the target; refused while any e-document is waiting or needs action; a sandbox company can never choose live; the fake BIR is refused on a production server. The Permit to Transmit is **not** required (RMC 98-2026: only on the Commissioner's directive) |
| POST | `/api/bir/test-connection` | `bir.manage`. Signs in with the saved credentials; says what failed, never the values; one test every 10 seconds per company |
| GET, PATCH | `/api/settings` | `company.view` / `settings.manage` | **Not built.** No company setting needs it yet (the company, branch, series, tax and BIR screens each have their own endpoints). The `settings.manage` permission exists and is held by `client_admin` for when one is added |
| GET, POST | `/api/license` | `license.manage` (Mode A); works while the company is read-only, so a lapsed licence can be replaced. GET shows the status, POST loads a licence file |
| GET | `/api/version` | public | Name, version, release (item 10). (Earlier drafts called it `/api/system/version`) |
| GET | `/api/health` | public | No details. Used by the container health checks and the installer. There is no separate `/ready` |

### Platform (Mode B, `/api/platform`) — API and screens built
For our own staff (`esp_admin`, `esp_support`). Every route answers **404 unless `EIRS_MODE=B`**, needs a signed-in staff member with two-step done, and checks one `platform.*` permission (no company is needed). Staff accounts are made with `pnpm --filter @eirs/api staff` (invite link; no company membership).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/platform/companies?q=` | `platform.companies` | `{items, total}`; at most 200 shown, search by name or the start of a TIN. Sandboxes are left out |
| POST | `/api/platform/companies` | `platform.companies` (step-up) | Company, head office and first administrator (invited by email); written to both audit chains |
| POST | `/api/platform/companies/:id/access` | `platform.companies` (step-up) | `accessMode` `active`, `read_only` (suspend) or `closed`, with a written reason; the client sees it on their audit screen |
| GET | `/api/platform/status` | `platform.status` | Database, queues (batches, transmissions by status), open alerts of every company |
| GET | `/api/platform/backups` | `platform.backups` | Backup runs and the last good one per kind; checksums only, never a storage path. **Restore requests are not built**: restores are run on the server (Step 8) |
| GET | `/api/platform/version` | `platform.version` | The running name, version, release and mode. There is no release history table yet |
| GET | `/api/platform/support/companies?q=` | `platform.support_grant.request` | Names to pick from |
| GET, POST | `/api/platform/support/grants` | `platform.support_grant.request` | List; ask for access (ticket, reason, 15–240 minutes) |
| POST | `/api/platform/support/grants/:id/approve` | `platform.support_grant.approve` (step-up) | A second person; never the requester. Access starts now and lasts the minutes asked. A request nobody approves within 24 hours is dead |
| POST | `/api/platform/support/grants/:id/revoke` | `platform.support_grant.request` | An approver ends or declines any grant; the requester can withdraw their own |
| POST | `/api/platform/support/grants/:id/open` | `platform.support_grant.request` | The grantee goes into the company: new session ID, written to the client's audit trail |
| POST | `/api/platform/support/leave` | session (staff) | Back to the console; always allowed |

While a grant is open the staff member has the **auditor** permissions in that company **minus the full data export**: they can look and verify, not change. Every audit row they cause carries the grant ID and is marked as staff; the client administrator sees the approval, entry, actions and end on the audit screen. A revoked, ended or expired grant stops working on the very next request (checked each time, not at sign-in). `GET /api/me` returns `platform` (role and permissions) and `support` (the open grant) for staff.

### BIR callback (optional, decision C15; built, off by default)
`PUT /api/v1/receive_invoice_result` and `PUT /api/receive_invoice_result` (BIR's confirmed path, with and without the version). Public in the sense that no one is signed in; **answers 404 unless `BIR_CALLBACK=on`**. BIR's signature (an HMAC with the session key of the company's current BIR login) is checked against the key the sender saved at login; a refusal is always the same `401 CALLBACK_REFUSED`, whichever part was wrong. A good call only brings forward the next inquiry of that batch to "now"; **it never settles a document** (the worker still asks BIR). The BIR settings screen (`GET /api/bir/credentials`) shows `callback: { enabled, url }` so staff know what address to give BIR. Source addresses are not allowlisted: BIR publishes none that we know of, and the signature is the check.

---

## 3. Client API (`/v1`)

For client POS and accounting systems. `Authorization: Bearer <key>`. JSON only. Published as an OpenAPI 3.1 document (`/v1/openapi.json`) with a written guide (task S7.8).

| Method | Path | Key action | Notes |
|---|---|---|---|
| POST | `/v1/invoices` | `invoice.issue` | Issue from a POS sale (idempotent by `posReference`) |
| GET | `/v1/invoices/:id` | `invoice.read` | Status, serial, EIS unique ID, totals, BIR reference |
| GET | `/v1/invoices?posReference=` | `invoice.read` | Find by the POS's own reference |
| GET | `/v1/invoices/:id/pdf` | `invoice.pdf` | |
| POST | `/v1/invoices/:id/cancel` | `invoice.cancel` | If allowed for the key |
| POST | `/v1/invoices/:id/memos` | `memo.issue` | If allowed for the key |
| GET | `/v1/products?code=` | `product.read` | So the POS can check codes |
| GET | `/v1/status` | any key | EIRS and BIR connection status, key expiry date |
| GET | `/v1/openapi.json` | none | The description of this API |

How to use it, with examples: [client-api.md](client-api.md).

**Issue request (example; amounts are strings):**

```json
{
  "posReference": "POS1-20261216-000123",
  "soldAt": "2026-12-16T14:03:11+08:00",
  "customer": { "name": "Walk-in" },
  "lines": [
    { "productCode": "COF-12", "qty": "2", "unitPrice": "120.00" },
    { "productCode": "CAKE-01", "qty": "1", "unitPrice": "95.00" }
  ],
  "discountClaims": [
    { "category": "SC", "idType": "OSCA", "idNumber": "…", "holderName": "…", "lineNos": [1], "diners": 2 }
  ],
  "expectedTotals": { "totalAmountDue": "300.71", "vatAmount": "23.04" }
}
```

Worked out with the design's default rules (system-design 6.3; prices include 12% VAT; Accounting decisions T-1 to T-4 still open):
- **Line 1:** ₱240.00 ÷ 1.12 = ₱214.29 before VAT. The Senior Citizen's half is ₱107.14, less the 20% discount (₱21.43), so ₱85.71 is VAT-exempt. The other half is ₱107.14 VATable plus ₱12.86 VAT.
- **Line 2:** ₱95.00 is ₱84.82 VATable plus ₱10.18 VAT.
- **Totals:** ₱300.71 due, of which ₱23.04 is VAT.

**Responses:** `201` new invoice; `200` same `posReference` and same body (the original invoice); `409 DUPLICATE_REFERENCE_CONFLICT` same reference, different body; `422 TOTALS_MISMATCH` (both values per field), `422 UNKNOWN_PRODUCT`, `422 VALIDATION_FAILED` (field and message); `403 ACTION_NOT_ALLOWED`; `409 COMPANY_READ_ONLY`; `429` with `Retry-After`.

**Versioning:** breaking changes go to `/v2`; `/v1` keeps working for at least 6 months after notice (planned).

---

## 4. Reports (module 10, item 13)

All reports: screen + PDF + XLSX, software name and version in the footer, generation audited. Most take a period (at most 366 days; 5 years for monthly totals) and a branch filter; the audit trail has no branch and user access has no period. A file holds at most 100,000 rows as XLSX and 5,000 as PDF. Text a spreadsheet could read as a formula is prefixed with `'` (SEC-IN-3). Column layouts are templates until BIR's prescribed formats are confirmed.

| Report | Permission | Source |
|---|---|---|
| Sales Summary (daily, monthly, per branch) | `report.view` | invoices, memos, cancellations |
| Sales Book / Invoice Register (serial order, with status) | `report.view` | invoices |
| Senior Citizen Sales | `report.view` | invoice_discount_claims (SC and SC grocery), decrypted for the report |
| PWD Sales | `report.view` | claims (PWD and PWD grocery) |
| National Athletes and Coaches Sales | `report.view` | claims (NAC) |
| Solo Parent Sales | `report.view` | claims (SP) |
| Cancelled / Voided Invoices | `report.view` | cancellations |
| Credit / Debit Memos | `report.view` | memos |
| Audit Trail | `audit.view` | audit_logs |
| Transmission Status | `transmission.view` | invoices, memos, transmissions |
| User Access | `user.view` | users, memberships, sessions |

---

## 5. Screens (`apps/web`)

**Layout on every screen:**
- **Header:** company and branch switcher, Online/Offline/Degraded badge with the count waiting for BIR, alerts bell, user menu.
- **Footer:** software name, version and release.
- **Sandbox:** a red "TEST AREA" bar when the active company is a sandbox.
- **Before accreditation (Mode B demos):** a "Not yet authorized for production" banner (A1).

| Area | Screen | Route | Who sees it | Step |
|---|---|---|---|---|
| Access | Login (footer shows name and version) | `/login` | Everyone | 1 |
| | Two-step code; first-login set-up (password, authenticator, recovery codes) | `/login/mfa`, `/welcome` | Everyone | 1 |
| | Forgot and reset password; accept invitation | `/password/forgot`, `/password/reset#<token>`, `/invite#<token>` (the token is in the URL fragment, so it never reaches server logs) | Everyone | 1 |
| | About panel (name, version, release, licence status) | dialog | Everyone | 1 |
| | My profile: password, sessions; passkeys (Step 7). Changing one's own authenticator (step-up first), which also gives new recovery codes. New recovery codes on their own are **not built**: an administrator resets two-step instead | `/me` | Everyone | 1, 7 |
| Home | Dashboard: sales today and month by branch, last 14 days, waiting for BIR, failed sends, latest invoices; alerts from Step 6 | `/` | All company roles (content by permission) | 5 |
| Invoices | Invoice list and search | `/invoices` | `invoice.view` | 3 |
| | New / edit draft: customer picker or walk-in, lines by product, discount claim panel, live tax preview, Issue button | `/invoices/new`, `/drafts/:id` | `invoice.create` | 3 |
| | Invoice view: PDF download (printed from the viewer), email, e-documents and their state, cancel (Step 3); status timeline, BIR reference, memos (Steps 4, 6) | `/invoices/:id` | `invoice.view` | 3, 6 |
| | Replacement e-invoice for a manual outage invoice; reconciliation list | `/replacements`, `/replacements/new` | `invoice.replace_manual` | 4 |
| Memos | Memo list; new memo from an invoice; memo view | `/memos`, `/invoices/:id/memo`, `/memos/:id` | `invoice.view` / `memo.issue` | 4 |
| Sales | Sales list; daily and monthly summary | `/sales` | `sales.view` | 4 |
| Master data | Customers list and form | `/customers` | `customer.view` | 2 |
| | Products list and form | `/products` | `product.view` | 2 |
| Reports | Report picker; each report with filters and download | `/reports`, `/reports/:report` | `report.view` | 5 |
| Approvals | Held BIR keys, environment switches, credit memos; approve, reject, withdraw; turn the setting on or off | `/approvals` | `invoice.view` (acting needs the matching permission) | 6 |
| BIR | Transmissions: waiting, failed (with reason), accepted; retry; alerts with "Mark as seen" | `/transmissions` | `transmission.view` | 6 |
| Audit | Audit trail search; verify chain | `/audit` | `audit.view` | 1 |
| Upload | Upload sales file; results with download | `/uploads` | `upload.create` | 7 |
| Settings | Company details and BIR permits | `/settings/company` | `company.view` | 1 |
| | Branches; number series | `/settings/branches`, `/settings/series` | `company.manage` | 1 |
| | Users and roles (matrix read-only) | `/settings/users` | `user.view` | 1 |
| | Tax: VAT rate, discount rules (approval) | `/settings/tax` | `tax.view` | 2 |
| | BIR connection: keys, test connection, certification/live | `/settings/bir` | `bir.manage` | 6 |
| | API keys and sandbox; webhooks and deliveries | `/settings/api`, `/settings/webhooks` | `apikey.manage`, `webhook.manage` | 7 |
| | Data export | `/settings/export` | `export.full` | 8 |
| | Licence (Mode A) | `/settings/license` | `license.manage` | 8 |
| | General settings (thresholds, walk-in text, serial format) | `/settings/general` | `settings.manage` | 1 |
| Platform (Mode B) | Companies (set up, change access); support access (ask, approve, go in, end); system status; backups; release. Staff land here after signing in. While inside a client's company by a grant, an amber bar names the company, the ticket and the end time, with a Leave button | `/platform/companies`, `/platform/status`, `/platform/support`, `/platform/backups`, `/platform/release` | Platform roles (each page its own `platform.*` permission) | 9 |

**Screen rules:**
- Actions the user lacks permission for are hidden, but the server still checks every one.
- Money is shown with `₱` and 2 decimals. Dates and times are shown in Asia/Manila.
- Every destructive or legal action (issue, cancel, memo, switch to live, rotate key) has a confirmation dialog that names what happens.
- Forms use the same zod schemas as the API, so errors match.
- Keyboard-friendly issuing for cashiers; WCAG 2.2 AA as the accessibility target.
