# Threat model: whole system (v1)

Task S0.13. Method: STRIDE per part and per trust boundary, using the boundaries **TB-1 to TB-8** in [architecture.md](../architecture.md). Controls are the SEC-xx codes in [security-baseline.md](../security-baseline.md) (prefix dropped). Status: **B** = built and tested, **W** = written but never run (it needs an environment the development PC lacks, such as Docker), **P** = planned (step given). A planned control is never described as done in the specifications (C14).

Version 1, 16 December 2026. Review at every step gate; each step adds a threat model for its new features in this folder.

---

## 1. Assets and what failure means

| Asset | Worst outcome |
|---|---|
| Issued invoices, memos, serial numbers | Changed or deleted legal records; number gaps; BIR penalties for the client |
| Audit trail | Changes cannot be proven or are hidden |
| BIR credentials and signing keys | Someone sends invoices to BIR in the taxpayer's name |
| Personal data (buyer TINs, SC/PWD/SP/NAC claim details) | Breach of sensitive personal information; NPC notification within 72 hours |
| Accounts, API keys, webhook secrets | Lead to all of the above |
| Backups and exports | Full copy of everything |
| Code, CI and release images | Malicious code reaches every Mode A client |

## 2. Threats and controls

### Spoofing

| # | Threat | Where | Controls | Status |
|---|---|---|---|---|
| S-1 | Credential stuffing or password guessing | TB-1, login | Argon2id (AU-1), breached-password list (AU-2), lockout and per-IP limits (AU-4), 2-step for all (AU-3) | B (Step 1; `api.db.test.ts`) |
| S-2 | Stolen session cookie | TB-1 | `__Host-` cookie, HttpOnly, Secure, SameSite=Strict; server-side sessions, 15 min idle / 8 h absolute; new ID at login (AU-5) | B (Step 1; idle time-out and rotation tested) |
| S-3 | Forged request from another site | TB-1 | SameSite=Strict + CSRF header + Origin check (AU-6) | B (Step 1; tested) |
| S-4 | Stolen or guessed API key | TB-1, /v1 | 32-byte secret, stored as HMAC with pepper, constant-time compare, IP allowlist, 90-day life (API-1, API-2) | B (Step 7; `client-api.db.test.ts`) |
| S-5 | Fake BIR server or man-in-the-middle on BIR traffic | TB-3 → TB-5 | TLS with certificate checks never off (CR-1, lint ban on `rejectUnauthorized: false` and `NODE_TLS_REJECT_UNAUTHORIZED`), the adapter calls only the one configured address and never follows a redirect (INF-6) | B (Step 6; `adapter.test.ts`, lint). Not run against the real BIR |
| S-6 | Forged BIR callback | TB-5 → TB-3 | Verify BIR's callback signature (scheme to confirm from BIR's guide, S0.10); treat the callback only as a hint and confirm by inquiry | Built 20 Dec 2026, off unless `BIR_CALLBACK=on`: the signature is checked with the BIR session key, every refusal is identical, and a good call only brings the next inquiry forward; no result is taken from it. Tested with the fake BIR calling the real API. The real scheme is unconfirmed (A-8) |
| S-7 | Staff account takeover (Mode B) | TB-6 | VPN only, named accounts, 2-step, quarterly review (AU-7, INF-2) | P (Step 9) |

### Tampering

| # | Threat | Where | Controls | Status |
|---|---|---|---|---|
| T-1 | Changing or deleting an issued invoice, memo or claim | TB-3 → TB-4 | Insert-only tables; `eirs_app` has no UPDATE except status columns and no DELETE; triggers stop even the schema owner; content hash re-checked before PDF, export and BIR (IN-4, DB-2, DB-3) | B (series, audit, invoice and memo tables; `invoicing.db.test.ts`, `memos.db.test.ts`) |
| T-2 | Skipping or reusing serial numbers | TB-3 → TB-4 | Series row locked `FOR UPDATE` inside the issue transaction; trigger refuses the counter going down or the format changing after first use; one active series per branch and type (unique key) | B (database rules; issue transaction with a 1,000-parallel test, Step 3) |
| T-3 | Editing or deleting audit records | TB-4 | Insert-only grants and triggers; per-company hash chain; daily signed anchors stored off-server (AL-2, AL-3) | B (grants, triggers, chain, `audit-anchor` and `audit-verify` jobs; tested). P: copy of anchors to write-once storage (Step 9) and the client's backup location (Step 8) |
| T-4 | Changing totals in transit from POS | TB-1, /v1 | Server recomputes totals with the tax engine; sent totals must match (`TOTALS_MISMATCH`) | B (screen sales Step 3; POS requests Step 7) |
| T-5 | Replayed POS request issuing twice | TB-1, /v1 | `pos_reference` unique per company; same body returns the same invoice, a different body gets 409 (API-3) | B (Step 7; concurrent copies tested) |
| T-6 | Discount abuse by a cashier | App | Discount rules from approved tables; claim details required; special-category reports for review; audit of every claim | B for the rules (Step 2) and for required, encrypted claim details (Step 3). B: SC, PWD, NAC and SP reports, each audited (Step 5) |
| T-7 | Encrypted value copied to another row to reveal or swap data | TB-4 | AES-256-GCM with company, table, column and row ID as authenticated data (CR-2) | B (`packages/crypto`, tests) |
| T-8 | Malicious dependency or CI change | TB-7 | Approved packages, 7-day release age, build-script allowlist, trust policy, frozen lockfile, pinned actions, CODEOWNERS, gitleaks, OSV, CodeQL (SC-1 to SC-5) | B (settings and workflows); P (repository rules, S0.3) |
| T-9 | Tampered Mode A update | TB-7 → client | Signed images, verified by `update.sh` (MA-4, SC-6) | W (Step 8: written in `deploy/mode-a/` and `release.yml`, never run; no Docker or cosign on the development PC) |

### Repudiation

| # | Threat | Controls | Status |
|---|---|---|---|
| R-1 | A user denies issuing, cancelling or changing something | Audit row in the same transaction as the change, with actor, role, IP, request ID, before/after (AL-1) | B for sign-in, company, branches, series, users (Step 1); each later step adds its actions |
| R-2 | Staff deny looking at client data | Support grants with ticket, reason, second approver, 4-hour limit; every action audited with the grant ID (AZ-4) | P (Step 9) |
| R-3 | Dispute over what was sent to BIR | `transmissions` keeps payload hash, result code, BIR reference per attempt; insert-only apart from one result per row | B (Step 6; `bir.db.test.ts`) |

### Information disclosure

| # | Threat | Where | Controls | Status |
|---|---|---|---|---|
| I-1 | One client reads another's data by changing IDs | App, TB-3 → TB-4 | Company resolved from the session or API key only; Prisma extension adds `company_id` to every query and throws without it; composite foreign keys stop cross-company branch references; tests with two companies on every endpoint (AZ-3) | B (composite keys, extension, two-company tests on every Step 1 endpoint); each later step adds its endpoints to the tests |
| I-2 | Database dump or backup leak exposes personal data | TB-4, TB-8 | Field encryption for TINs and claim details (CR-2); encrypted backups (BK-2); keys outside the database (KM-1) | B (TINs and claim details, Steps 2–3; backups encrypted with age, restore tested, Step 8). P: the off-server undeletable copy is the client's duty (checked at onboarding) |
| I-3 | Secrets in Git, logs or error messages | All | `.env` and `keys/` ignored, gitleaks and push protection (KM-1); log redaction (LG-1); generic errors with a request ID (WEB-3) | B (ignore rules, gitleaks in CI, log redaction, generic errors) |
| I-4 | Server-side request forgery through webhooks | TB-3 → TB-5 | Address checks against private ranges at send time, no redirects (API-7) | B (Step 7; `outbound.test.ts`) |
| I-5 | Spreadsheet formula injection in exports | Client PC | Cells starting with `= + - @`, tab or return are prefixed, and no cell is ever a formula (IN-3) | B (`report.test.ts`, `reports.db.test.ts`) |
| I-6 | BIR keys leaked from a developer PC | Developer PC | Real BIR and client keys never on developer PCs; `.env` points at the fake BIR (README rules, KM-3) | B (rule, fake BIR) |
| I-7 | Over-collection of discount data | App | Only name, ID type and ID number (child's name for SP); no ID images, no holder TIN (PR-2, NPC 2026-02) | B (data model); P (screens) |

### Denial of service

| # | Threat | Controls | Status |
|---|---|---|---|
| D-1 | Request floods | WAF and anti-DDoS (Mode B), Nginx and app rate limits, body size limits (INF-4, WEB-2, API-5) | B (app limits and body sizes, Step 7); P (WAF, Nginx, Step 9) |
| D-2 | Huge uploads or imports | Size and row limits, background processing (IN-2) | B (Step 7; residual risk in step-7.md) |
| D-3 | BIR outage stops sales | Invoices are issued locally first; queue with retries; outage alerts; manual-invoice replacement flow (system-design §7.2, §8) | B (Step 6: queue, retries, lost reply, indicator and alerts tested against the fake BIR) |
| D-4 | Number series lock held too long | Short issue transaction, explicit 10 s timeout, load test (S3) | B (timeout; 1,000 parallel issues tested, Step 3). P: load test on the server (Step 9) |

### Elevation of privilege

| # | Threat | Controls | Status |
|---|---|---|---|
| E-1 | A route without a permission check | Deny-by-default guard; test fails on any route without a permission or public marker (AZ-1) | B (Step 1; `routes.test.ts`, route × role test) |
| E-2 | Cashier acts outside their branch | Branch-scoped permissions from the matrix (AZ-2) | B (matrix; applied to drafts and invoices, tested, Step 3) |
| E-3 | App user changes the schema or grants | `eirs_app` has no DDL and cannot grant; migrator cannot grant; tested (DB-2) | B |
| E-4 | Sensitive action with a stolen but idle session | Step-up (password + code) for BIR keys, API keys, webhooks, full export, role changes (AU-3) | B for role changes (Step 1), API keys and webhooks (Step 7), BIR keys (Step 6); export (Step 8) |

## 3. Residual risks and open items

| Item | Why it remains | Owner |
|---|---|---|
| BIR's real protocol may differ from the fake server's 17 assumptions | BIR's files are not yet in the repository | Dev lead, S0.10 |
| Repository is public while CI/CD is set up | User decision; BIR-specific code is held back until it is private (finding F1) | Repo owner |
| `log_bin_trust_function_creators = ON` lets any user with TRIGGER rights create triggers without SUPER | Needed for the migrator; safe with row-based binary logs; only `eirs_migrator` has TRIGGER | Dev lead |
| `prisma` 7.10.1 CLI without provenance (dependencies.md E-1) | Alternative brings a vulnerable driver | Dev lead, until a signed release |
| 2-step on shared POS terminals | Workable cashier flow not yet chosen | Product owner |
