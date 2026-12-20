# EIRS Execution Plan

How we build EIRS from today's empty skeleton to a Mode A release and Mode B readiness, with security built into every step.

| Item | Detail |
|---|---|
| Based on | EIRS Full Plan (Parts A, B), System Proposal (Parts C, D), EIRS Checklist.xlsx, RMC No. 110-2026 Annex A |
| Security rules | [security-baseline.md](security-baseline.md): every control named here (SEC-xx) is defined there |
| System design | [system-design.md](system-design.md) (how it is built), [data-model.md](data-model.md) (tables, grants, triggers), [api-and-screens.md](api-and-screens.md) (permissions, endpoints, screens) |
| Repository | https://github.com/onesys-prime-dev/EIRS (public during CI/CD set-up; private before BIR-specific code, see 1.1) |
| Status on 16 December 2026 | Step 0 in progress: repository skeleton and developer PC set-up done |
| Tracking | Sheet 3 of EIRS Checklist.xlsx, mirrored as GitHub issues with one milestone per step |

Section references such as C9 or D6 point to the System Proposal; A4 or B7 point to the Full Plan.

---

## 1. Do first (this week)

These block everything else. Most of them close security gaps found in the current setup.

### 1.1 Gaps found in the current setup

| # | Finding | Risk | Fix | Owner |
|---|---|---|---|---|
| F1 | The GitHub repository is **public** (checked 16 December 2026). Decision: it stays public while CI/CD is set up. | Source code, BIR integration details and security design are public; the C8 rule is not yet met. Anything pushed while public may already be copied, even after the switch. | Make it private (Settings > General > Danger Zone > Change visibility) once CI/CD is set up, and **before** any BIR adapter code, BIR files from the EIS portal (S0.10) or client-specific code is pushed. Never push secrets, either way. | Repo owner |
| F2 | The README gives `eirs_app` **ALL PRIVILEGES** on the database. | The application could alter or delete audit rows and issued invoices, so the "insert-only" and "locked invoice" rules (D7) would rest on code alone. | Two database users: `eirs_migrator` (schema changes, used only by migrations) and `eirs_app` (data only, with no UPDATE or DELETE on `audit_logs` and column-limited UPDATE on `invoices`). See SEC-DB-2. | Dev lead |
| F3 | No automatic checks yet. | Changes merge with no tests, audit or secret scan. SOC 2 change-control evidence starts too late. | Step 0 tasks S0.6 to S0.8. | Dev lead |
| F4 | pnpm supply-chain settings are not set. | A newly published bad package version, or an unapproved install script, can run on developer PCs and CI. | Settings in `pnpm-workspace.yaml` (SEC-SC-2). | Dev lead |
| F5 | Two time rules disagree: D7 says "store Philippine time"; `.env.example` sets `TZ=UTC`. | Wrong invoice dates or a 10-minute clock error with BIR. | Decision D-10 below: store UTC and show Asia/Manila (UTC+8, no daylight saving). Update D7. | Dev lead |
| F6 | The Apache block relies on `.htaccess`, which works only if Laragon allows overrides. | `.env` and `keys/` served over http://eirs.test. | Confirm http://eirs.test/.env returns 403 on every developer PC (README rule). Add it to the onboarding checklist. | Each developer |

### 1.2 Decisions to lock (Step 0, section D3 and C15)

Each decision is written up as a short decision record in `docs/decisions/` and approved by the dev lead and the Technical Officer.

| # | Decision | Recommended | Why | Security effect |
|---|---|---|---|---|
| D-1 | API framework | **NestJS** | Guards, pipes and modules give one place to enforce login, permission and company checks on every route. | Deny-by-default guard (SEC-AZ-1) |
| D-2 | Database access | **Prisma** (MySQL), with `$queryRaw` tagged templates for `SELECT … FOR UPDATE` | Migrations, typed parameterized queries; a client extension can add the company filter. | SQL injection prevented by design; company filter (SEC-AZ-3) |
| D-3 | Input checks | **zod** in `packages/shared` | Same rules on screens and API. | Strict schemas, unknown fields rejected (SEC-IN-1) |
| D-4 | PDF | **PDFKit** | No headless browser on the server. | Removes HTML-injection and server-side request risks of Puppeteer; less memory |
| D-5 | Charts | **Recharts** | Fits React. | None |
| D-6 | Sessions | **Server-side sessions** in MySQL, cookie only holds a random ID | Instant logout and revocation; no tokens in browser storage. | SEC-AU-5 |
| D-7 | Client API sign-in | **API keys** (one per company and branch), optional IP allowlist | Simple for POS vendors; OAuth can be added in /v2. | SEC-API-1 |
| D-8 | Automatic checks | **GitHub Actions** | Code is on GitHub. | SEC-SC-4 |
| D-9 | Two-step verification | **Every human user** (authenticator app, recovery codes); passkeys later | The plan requires it for admins only; anyone who can issue invoices is worth protecting, and ASVS Level 2 expects it. | SEC-AU-3 |
| D-10 | Time | Store UTC (`DATETIME(3)`), show and send Asia/Manila | One rule everywhere; clocks synced by NTP. | Prevents BIR clock errors |
| D-11 | Secrets store (staging, production) | **SOPS + age** encrypted files in a separate private ops repository; decrypted only on the server | Works on one VPS without a paid service; every change is reviewed and logged. | SEC-KM-1 |
| D-12 | Hosting for Mode B | **Philippine provider** (short list: ePLDT/VITRO, Converge Cloud; others in the research report). Hostinger is ruled out: no Philippine location, and a VPS location cannot change after set-up. WAF run on our own servers (SEC-INF-4) | Accreditation covers the hosting; moving later needs BIR approval (A4). | Item 15.1 |
| D-13 | Mode A packaging | Docker images, signed, with an installer that creates all secrets on the client's server | No shared default secrets between clients. | SEC-MA-1 to MA-4 |

### 1.3 Questions to send to BIR now (B7)

Send in writing to the ESP Accreditation Board Secretariat this week. Answers change the build:

Research on 16 December 2026 ([research/compliance-verification-2026-12-16.md](research/compliance-verification-2026-12-16.md)) answered the EIS versions, invoice fields and title, VAT-class split, cancellation method (none: credit memo or new invoice) and retention (5 years). Still to ask:

- Mode A: RMC 110-2026 excludes only systems used exclusively by one taxpayer. Does licensed software run on each client's own servers need ESP accreditation? **Blocks the first Mode A sale.**
- EO 119: who issues the certificate for item 15.1, and how is e-invoice data classified? **Blocks D-12 sign-off.**
- Must the ISO and SOC certificates be issued at filing, and what is an "equivalent"?
- Is debit memo (type 02) supported, given JSON v2.1 removes it?
- What a PTI Electronic Invoice application requires; the deadline for replacement e-invoices after downtime; special sales book layouts; any ESP retention duty beyond 5 years; the next application window.

---

## 2. How the work runs

### 2.1 Workstreams (run in parallel)

| Workstream | Lead | Runs during | Output |
|---|---|---|---|
| Build | Dev lead | Steps 0 to 9 | The system; dev-produced Annex A evidence (D11) |
| Security engineering | Security lead | All steps | Threat models, security tests, hardening, VAPT liaison |
| Operations | IT / Operations | From Step 0 (staging), full from Step 8 | Servers, backups, monitoring, DR |
| ISMS and audits (ISO 27001/27017/27018, SOC 1/SOC 2) | Compliance Officer | **Starts with Step 1** | Policies, risk register, Statement of Applicability, evidence; items 15.4, 15.5 |
| Privacy | Data protection officer | From Step 0 | Privacy impact assessment, NPC registration check, data processing agreement, breach procedure |
| BIR liaison | Authorized Representative / Technical Officer | Continuous | Answers to B7, EIS portal access, accreditation window watch |
| Company documents | Corporate Secretary, Finance, Lawyer | Part B order of work | Items 1 to 9 |

### 2.2 Rules for every change

- One task, one branch, one pull request. A second developer approves (two-person rule, enforced by branch rules).
- The definition of done in D1, **plus** the security checklist in [security-baseline.md §9](security-baseline.md#9-security-definition-of-done).
- Changes to `packages/bir-adapter`, `packages/db/migrations`, authentication, permissions, crypto, `.github/` and `deploy/` also need the dev lead's approval (CODEOWNERS).
- Every step starts with a one-page threat model of what the step adds (assets, entry points, what can go wrong, controls). Stored in `docs/threat-models/step-N.md`.
- Every step ends with a gate review: the "done when" is demonstrated on staging, and the step's security gate passes. No step starts until the one before it has passed its gate, except where noted.

### 2.3 Environments

| Environment | Data | Access | Security level |
|---|---|---|---|
| Developer PC (Laragon) | Made-up only | The developer | Dev keys only; fake BIR only; `.htaccess` block checked |
| CI (GitHub Actions) | Made-up only | Automatic | Read-only token by default; no production secrets ever |
| Staging | Masked or made-up | Dev team via VPN | Same hardening as production; BIR **certification** portal only |
| Production (Mode B) | Real client data | Named ops staff via VPN + two-step, under ticket | Full baseline; starts only after accreditation |
| Mode A client server | The client's own | The client; us only with the client's consent, logged | Mode A baseline (SEC-MA) |

---

## 3. Build steps

Each step lists build tasks, security tasks, tests, the gate and the Annex A evidence it produces. Task IDs (S1.4 and so on) match GitHub issues.

### Step 0. Set-up (Phase 0)

**Goal:** a new developer can install, run and pass the automatic checks; the design is approved.

| ID | Task | Notes |
|---|---|---|
| S0.1 | Add the `origin` remote; push `main`; make the repo private once CI/CD is set up | F1 |
| S0.2 | Lock decisions D-1 to D-13; write `docs/decisions/` | 1.2 |
| S0.3 | GitHub organization and repo security settings | Two-step verification required for all org members; secret scanning with push protection; Dependabot alerts and security updates; private vulnerability reporting; ruleset on `main` (PR required, 1 approval, dismiss stale approvals, required checks, no force push, no deletion, linear history); CODEOWNERS (SEC-SC-5) |
| S0.4 | pnpm supply-chain settings, `.npmrc` and `pnpm-workspace.yaml` | Frozen lockfile in CI; install scripts blocked except an approved list; minimum release age for new versions; every package listed in `docs/dependencies.md` (SEC-SC-1, SC-2) |
| S0.5 | TypeScript, ESLint (with security rules), Prettier, Vitest base config shared by all workspaces; add the workspaces `packages/tax-engine`, `packages/documents`, `packages/crypto` (system-design §2) | `strict: true`; lint rule bans `Number` arithmetic on money types, `eval`, `dangerouslySetInnerHTML`, `$queryRawUnsafe`; import boundaries between packages |
| S0.6 | CI workflow `ci.yml` on every pull request | Install (frozen), lint, type-check, unit tests, `pnpm audit --audit-level high`, licence check; actions pinned to commit SHA; `permissions: contents: read` |
| S0.7 | Security workflows | CodeQL (JavaScript/TypeScript); secret scan (gitleaks) as a second layer to GitHub's; OSV-Scanner on the lockfile; weekly scheduled run |
| S0.8 | Database users and first migration | `eirs_migrator` and `eirs_app` with grants from SEC-DB-2; first migration from [data-model.md](data-model.md) sections 1, 2, 9 and 10 (companies, branches, document_series, users, roles, permissions, role_permissions, user_memberships, sessions, mfa_recovery_codes, user_tokens, audit_logs, audit_chain_heads, system_settings, key_versions); `grants.sql` (data-model §11); audit triggers (§12); seed of roles and permissions (api-and-screens §1) |
| S0.9 | Fake BIR server (`apps/fake-bir`) | Login with session key and token, batch upload, inquiry, callback, error codes from D10; modes that accept, reject, time out, and **receive but lose the reply**; `docs/fake-bir-assumptions.md` lists every assumption to check against BIR's files |
| S0.10 | Register on BIR's EIS certification portal; save API guide v2.3, JSON format v2.1, Certification User Guide v1.2 and API Error Solution Table v1.1 (portal Downloads 1331, 19, 1074) into `docs/bir/` **after the repo is private** | Store the portal login in the password manager, not in the repo |
| S0.11 | Staging server | Hardened per SEC-INF (VPN-only admin, firewall, TLS); separate database; deploy by CI over SSH with a deploy-only key; no client data |
| S0.12 | Architecture, data-flow and data-lineage diagrams v1 | Items 14.1, 14.2 (draft); include trust boundaries for the threat models |
| S0.13 | Threat model for the whole system | `docs/threat-models/system.md`, from [security-baseline.md §2](security-baseline.md#2-threat-model-summary) |
| S0.14 | Update the README set-up steps for the two database users and the new checks | F2 |

**Security gate 0:** the repo is private (CI/CD set up first, see F1); branch rules are on; CI is green with audit, CodeQL and secret scan; `eirs_app` cannot `UPDATE`/`DELETE` `audit_logs` (proved by a test); http://eirs.test/.env shows 403.
**Evidence:** `dependencies.md`, first audit logs (15.3), diagrams v1 (14.1, 14.2).

### Step 1. Foundation (Phase 1; modules 3, 11, 13, 2, 16)

**Goal:** an admin logs in with two-step verification, sets up a company and branch, adds users, and every action shows in the audit trail.

| ID | Task | Security controls |
|---|---|---|
| S1.1 | Login: password hashing, rules, lockout, breached-password check | SEC-AU-1, AU-2, AU-4 |
| S1.2 | Two-step verification (TOTP) with recovery codes; set up on first login | SEC-AU-3 |
| S1.3 | Sessions: cookie, idle and absolute time-outs, rotation, logout everywhere, CSRF | SEC-AU-5, AU-6 |
| S1.4 | Roles and permission matrix (C3) in `packages/shared`; global NestJS guard, deny by default | SEC-AZ-1, AZ-2 |
| S1.5 | Company separation: `company_id` from the session only; Prisma extension that adds and checks it | SEC-AZ-3 |
| S1.6 | Audit trail: insert-only, per-company hash chain, shared helper, daily anchor of the chain head | SEC-AL-1 to AL-4 |
| S1.7 | Company and branch set-up; document number series | Series locked once used |
| S1.8 | Name, version and release on the login screen and About panel, set by the release process | Module 16 |
| S1.9 | Security headers, HTTPS-only cookies, request size limits, rate limits on login | SEC-WEB-1 to WEB-3 |
| S1.10 | Structured application logs with redaction | SEC-LG-1 |
| S1.11 | User deactivation (never delete); quarterly access review report | SEC-AZ-5 |

**Tests:** a permission test for every route × role, generated from the matrix, including "route has no permission declared" (fails the build); company separation tests; lockout and session time-out tests; a hash-chain verify test that detects an edited row.
**Security gate 1:** the tests above pass; an internal review against ASVS chapters on authentication, sessions and access control is recorded; no route without a permission.
**Evidence:** item 10 screenshots (draft), item 14.5 permission screenshots.
**Starts alongside:** ISMS scope, information security policy, risk register, asset inventory (15.4); SOC 2 control list and evidence folders (15.5). Change-control evidence (PRs, reviews, CI runs) already exists from Step 0.

### Step 2. Master data and tax (Phase 1; modules 4, 5, 9)

**Goal:** Accounting signs off the tax test cases.

| ID | Task | Security controls |
|---|---|---|
| S2.1 | Customers with TIN encrypted, plus a blind index for search and uniqueness | SEC-CR-2, CR-3 |
| S2.2 | Products with tax type; tax settings with start dates | Changes audited |
| S2.3 | Tax engine with exact decimal arithmetic; rounding per specifications 3.1 | D7 money rule; property-based tests |
| S2.4 | Senior Citizen, PWD, Athletes and Coaches, Solo Parent rules | PWD and similar ID details are **sensitive personal information** (health); encrypted, shown only to roles that need them (SEC-PR-2) |
| S2.5 | Accounting test cases as data files run on every change | |

**Security gate 2:** encrypted columns are unreadable in a raw database dump; search works through the blind index; no float arithmetic on money (lint rule + tests).

### Step 3. Invoicing (Phase 1; module 6)

**Goal:** two users issuing at the same moment never get the same or a skipped number; an issued invoice cannot be changed.

| ID | Task | Security controls |
|---|---|---|
| S3.1 | Draft → Issue with server-side checks. Drafts live in their own tables (`invoice_drafts`, `invoice_draft_items`); issuing **inserts** the final invoice into `invoices` (add these tables to D4 and specifications section 10) | Totals always recomputed on the server; client totals never trusted (SEC-IN-1, IN-4) |
| S3.2 | Serial numbers in one transaction with `SELECT … FOR UPDATE` on the series row | Concurrency test with many parallel issues |
| S3.3 | Lock on issue: content hash (SHA-256 over canonical JSON), database trigger blocks changes to locked fields, column-limited grant | SEC-DB-2, SEC-IN-4 |
| S3.4 | Cancellation with reason; number kept | Audited |
| S3.5 | EIS unique ID (24 characters) at issue; never changes | |
| S3.6 | Invoice PDF (PDFKit) with name, version and required fields | PDFs stored outside any web root; served only through an authorized endpoint |
| S3.7 | Discount claims saved with the invoice | Encrypted per S2.4 |

**Security gate 3:** concurrency test passes 1,000 parallel issues with no gap or duplicate; direct SQL update of a locked field by `eirs_app` fails; the content-hash check detects a changed invoice.
**Evidence:** item 12 sample PDFs (masked data).

### Step 4. Supplementary documents and sales (Phase 2; modules 7, 8)

| ID | Task | Security controls |
|---|---|---|
| S4.1 | Credit and debit memos linked to the invoice, own series | Same numbering and lock rules as invoices |
| S4.2 | Sales lists, returns, adjustments, daily and monthly summaries | Company filter; pagination limits |
| S4.3 | Replacement e-invoices for manual outage invoices (RMC 98-2026), with a reconciliation list | Separate permission; audited; a manual invoice number can be replaced only once |

**Gate 4:** a memo adjusts totals correctly in the summary; tests for every new route × role.

### Step 5. Reports and dashboard (Phase 2; modules 10, 1)

| ID | Task | Security controls |
|---|---|---|
| S5.1 | SC, PWD, Athletes and Coaches, Solo Parent reports | Access limited to roles in C3; every export audited |
| S5.2 | Sales summary, sales book, cancelled invoices, memos, audit trail, transmission status, user access reports | |
| S5.3 | PDF and Excel output with name and version in the footer | Spreadsheet formula injection blocked (SEC-IN-3) |
| S5.4 | Dashboard | |

**Gate 5:** Accounting signs off every report; formula-injection test passes.
**Evidence:** item 13 sample reports.

### Step 6. BIR transmission (Phase 3; modules 12, 14)

**Goal:** passes every EIS certification test; a lost BIR reply never creates a second record; Offline shows and recovers.

| ID | Task | Security controls |
|---|---|---|
| S6.1 | Check every "as reported" detail against BIR's official files; update the fake BIR server and `fake-bir-assumptions.md` | |
| S6.2 | BIR adapter: login with session key, token renewal, JSON per BIR's format, JWS (RS256) per invoice, encrypted batches | SEC-KM-3 (BIR keys); TLS verification always on (SEC-CR-1) |
| S6.3 | Job queue and worker: retries 1, 5, 15, 60 minutes, same EIS unique ID; SYN003 treated as received and confirmed by inquiry | One job per invoice (unique key) |
| S6.4 | Store BIR reference or error per attempt; manual retry (permission) | Audited |
| S6.5 | Alerts at 24 and 48 hours | |
| S6.6 | Online / Offline / Degraded indicator | |
| S6.7 | Outbound allowlist: the worker may call only BIR, our license server, SMTP, backup storage and NTP | SEC-INF-6 |
| S6.8 | NTP checks; refuse to send if the clock is off by more than a safe margin | |
| S6.9 | Run BIR's certification tests on the portal from staging | Test credentials only |

**Status (17 December 2026, branch `build/step-6`, local only until the repository is private):** S6.2 to S6.8 built and tested against the fake BIR (`packages/bir-adapter`, `apps/worker/src/bir/`, `apps/api/src/modules/bir/`, the BIR screens). **S6.1 and S6.9 are not done:** BIR's official files are not in the repository and the portal and staging are not available. The outbound allowlist (S6.7) is the adapter's single configured address per environment plus SNTP to one named server; the licence server, SMTP and backup storage calls are made by their own code paths. Threat model: [threat-models/step-6.md](threat-models/step-6.md).

**Callback (decision C15), built 20 December 2026, off by default:** `PUT /api/v1/receive_invoice_result` checks BIR's signature with the saved session key and only brings the batch's next inquiry forward (`apps/api/src/modules/bir/bir-callback.*`, `packages/bir-adapter/src/callback.ts`, table `bir_sessions`). Tested with the fake BIR calling the real API. Its real format is part of S6.1/S6.9.

**Security gate 6:** BIR private keys never appear in logs, errors or the database in plain form (test); the lost-reply scenario on the fake server produces one record; certification tests pass.
**Evidence:** item 11 screenshots (Online, Offline, Degraded); item 14.1 certification results.

### Step 7. Client API, file upload, security hardening (Phase 3; modules 17, 13)

**Goal:** a test POS issues invoices through the API; repeats give one invoice; test keys never reach BIR; no key can reach another client's data; uploads issue valid rows and list rejected ones.

| ID | Task | Security controls |
|---|---|---|
| S7.1 | Client API /v1: issue, status, PDF; cancel and memos only if allowed for the key | SEC-API-1 to API-5 |
| S7.2 | POS reference unique per company in the database | Idempotency (SEC-API-3) |
| S7.3 | Totals check against EIRS's computation | |
| S7.4 | API keys: shown once, stored as keyed hash, 90-day rotation with overlap, test vs live | SEC-API-1, API-2 |
| S7.5 | Signed webhooks with resends; address checks against private networks (Mode B) | SEC-API-6, API-7 |
| S7.6 | File upload (Excel, CSV) with limits and a result file | SEC-IN-2 |
| S7.7 | Field-encryption key rotation procedure; secrets store in staging | SEC-KM-1, KM-2, CR-2 |
| S7.7a | Master key that wraps the data keys (opt-in, `field-keys` script), key-age reminder, BIR keys counted by the rotation job (built; installer does not turn it on) | SEC-KM-2 |
| S7.8 | OpenAPI guide with examples | No real keys in examples |
| S7.9 | Hardening pass: headers, rate limits on every endpoint, error messages without internal detail | SEC-WEB |
| S7.10 | **Internal penetration test** of the web app and API on staging (OWASP Testing Guide; OWASP API Top 10) | Fix all high and critical before Step 8 |
| S7.11 | DAST: OWASP ZAP baseline scan against staging, nightly | Fails on high alerts |

**Security gate 7:** the four "done when" tests pass in CI; the internal pen test has no open high or critical finding; TLS scan of staging rates A or better.
**Evidence:** 14.4 TLS scan, 14.5 key procedure.

### Step 8. Subscription release, Mode A (Phase 4; modules 15, 18, 19)

**Goal:** a clean server installs EIRS from the installer, restores a backup, and exports all data.
**Blocked by:** BIR's written answer that Mode A needs no ESP accreditation (1.3), before any sale.

| ID | Task | Security controls |
|---|---|---|
| S8.1 | Backups: change logs every 5 minutes, daily encrypted backup, restore script | SEC-BK-1 to BK-4 |
| S8.2 | Full export with checksums; read-only mode (system-design 11.1) | Export audited; package encrypted at rest; download only through an authenticated link that expires after 7 days |
| S8.3 | License check: signed license file verified offline; online check sends key, version and installation ID only; 30-day grace. Build `apps/license-server` (our side: issues and renews signed licence files; no invoice data) | SEC-MA-3 |
| S8.4 | Docker images: minimal base, non-root, read-only file system, no extra privileges; image scan; SBOM; signed | SEC-MA-1, SC-6 |
| S8.5 | Installer: creates every secret on the client's server; database not exposed; TLS set-up; firewall guidance | SEC-MA-2 |
| S8.6 | Update procedure that checks the image signature before running it | SEC-MA-4 |
| S8.7 | Client onboarding kit: **Permit to Issue (PTI) Electronic Invoice** application at the client's RDO (BIR acts in 20 working days; needed before the first e-invoice), then EIS certification within 6 months of the PTI (RMC 98-2026); EIS portal sign-up, entering BIR keys (stored encrypted), fixed server address, certification run; client security guide. **Written:** [onboarding kit](onboarding/client-onboarding-kit.md), [client security guide](onboarding/client-security-guide.md). Permit to Transmit is left out: RMC 98-2026 applies it only on the Commissioner's notice (research 2.3) | Kit reviewed by operations |
| S8.8 | Remote support procedure: only with the client's written consent, time-limited, logged. **Written:** [remote-support.md](support/remote-support.md); the session is recorded in the client's audit trail by `pnpm --filter @eirs/api support-session` | SEC-MA-5 |
| S8.9 | Release process: version tag, release notes, SBOM, signed images, record of the exact version (D9) | |

**Security gate 8:** installer test on a clean server creates unique secrets (two installs share none); image scan has no high or critical issue that has a fix; restore test meets RTO 4 h and RPO 15 min; license server outage test passes.
**Evidence:** item 16 backup logs and restore report; item 17 sample export package.

### Step 9. Hosted readiness, Mode B (Phase 5; module 14 and all)

**Goal:** every row of sheet 2 of EIRS Checklist.xlsx is Yes.
**Blocked by:** D-12 hosting decision; gates G1 to G5 (A2).

| ID | Task | Security controls |
|---|---|---|
| S9.1 | Production in the chosen Philippine location: hardened per SEC-INF; WAF and anti-DDoS; anti-malware; origin reachable only through the WAF | Item 15.2 |
| S9.2 | Full monitoring and alerting; on-call roster; incident runbooks; 24-hour BIR and 72-hour NPC notice templates | SEC-IR |
| S9.3 | Load test at expected peak (BIR stage 7); failover test; full recovery test with measured RTO and RPO | |
| S9.4 | Outside source code review and VAPT; fix; retest; pass letter | Item 15.3 |
| S9.5 | Incident tabletop exercise with the Technical and Compliance Officers | |
| S9.6 | Replace every [placeholder] in the specifications with the tested value | C14 |
| S9.7 | Collect all Annex A evidence from the exact submitted version (D11) | |

**Security gate 9:** outside VAPT pass letter; ISO and SOC reports in hand or on the schedule BIR accepts (B7); EO 119 certificate (15.1); security layers certificate (15.2).

---

## 4. Order and dependencies

```
Step 0 ─► Step 1 ─► Step 2 ─► Step 3 ─► Step 4 ─► Step 5
                                  └──────────────► Step 6 ─► Step 7 ─► Step 8 (Mode A release)
                                                                         └─► Step 9 (Mode B readiness)
ISMS / SOC evidence:  ════════ from Step 1 onward, continuously ═══════════════════════════════►
Outside parties:      quotes in Step 1 ─► ISO audit and SOC observation period ─► VAPT in Step 9
BIR liaison:          questions now ─► EIS files (Step 0) ─► certification tests (Step 6) ─► next window
```

- Steps 4 and 5 may run alongside Step 6 if there are enough developers; Step 6 needs only Step 3.
- Mode A can ship after Step 8 without waiting for Step 9.
- Mode B needs Step 9, the hosting decision, gates G1 to G5 and BIR accreditation. Until accreditation, any demo is marked "not yet authorized for production".

## 5. Release gates (every release, all modes)

A release is tagged only when all of these hold:

1. All CI checks green on the tagged commit, including audit, CodeQL, secret scan and container scan.
2. No open high or critical security finding, or a written risk acceptance signed by the Technical Officer.
3. Migrations backed up before running and reversible (D9).
4. Changes touching BIR fields, numbering or sending are checked against BIR rules; major changes (A4) are flagged for BIR notice.
5. Release notes, SBOM and signed images published; the version shown in the app matches the tag.

## 6. Execution risks

| Risk | Response |
|---|---|
| BIR's official files differ from the summaries the plan relies on | Step 0 task S0.10; all BIR code in one adapter; fake server assumptions list |
| Team too small for the two-person rule | Dev lead plus at least one other developer from Step 0; no self-approval allowed by branch rules |
| Security pushed to "later" | Security gates block the next step; internal pen test in Step 7, before outside VAPT |
| Client deadline (e-invoicing due 31 December 2026 for e-commerce sellers, large taxpayers and CAS/CBA users; POS users deferred; EIS certification within 6 months of PTI) arrives before Mode A is ready | Tell prospects the real date; do not sell before Step 8 gate and BIR's Mode A answer |
| ISO and SOC take longer than the build | Start in Step 1; SOC 2 observation period starts as soon as controls run |
| Key person leaves | Runbooks and decision records in `docs/`; secrets recoverable by two officers (SEC-KM-1) |
