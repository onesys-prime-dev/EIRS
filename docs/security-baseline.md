# EIRS Security Baseline

The security rules EIRS must meet, the values to use, and how each rule is checked. The execution plan ([execution-plan.md](execution-plan.md)) refers to these controls as SEC-AU-1, SEC-DB-2 and so on; the tables below drop the `SEC-` prefix. A control is "done" only when its check passes; a planned control is never described as done in the specifications (C14).

Owner: Security lead. Approver: Technical Officer. Review: every step gate and at least once a year.

---

## 1. Standards we follow

| Standard | How we use it | Annex A item |
|---|---|---|
| OWASP ASVS 5.0, **Level 2** for the whole system; Level 3 items for cryptography, key management and audit logging | Requirement source and internal review checklist at each step gate | 14.4, 15.3 |
| OWASP Top 10 (current edition) and OWASP API Security Top 10 (2023) | Threat models; internal pen test in Step 7; scope for the outside VAPT | 15.3 |
| NIST SP 800-218 (Secure Software Development Framework) | Shape of our development process: reviews, CI checks, supply chain, releases | 15.3 |
| NIST SP 800-63B (current revision) | Passwords and two-step verification | 14.4, 14.5 |
| ISO/IEC 27001:2022 with 27002:2022 controls; 27017 (cloud); 27018 (personal data in the cloud) | Policies, risk register, Statement of Applicability; control references below | 15.4 |
| SOC 2 Trust Services Criteria (security, availability, processing integrity, confidentiality); SOC 1 for invoice processing | Evidence comes from the controls below running every day | 15.5 |
| Data Privacy Act (RA 10173), its IRR, NPC Circulars 2023-06 (security), 16-03 (breaches), 2022-04 (registration) | Privacy controls, breach handling | 14.4, 14.6 |
| EO No. 119, s. 2026 | Data location | 15.1 |
| CIS Benchmarks: Ubuntu 24.04 LTS (Level 1 Server), MySQL, NGINX, Docker | Server, database and container hardening | 15.2 |
| Mozilla TLS guidelines ("intermediate") | TLS settings | 14.4 |

Codes below: **ASVS Vn** = ASVS 5.0 chapter; **ISO x.y** = ISO/IEC 27002:2022 control; **CC/A/PI/C** = SOC 2 criteria.

---

## 2. Threat model summary

### What we protect

| Asset | Why it matters |
|---|---|
| Issued invoices, memos, serial numbers | Legal records; any change or gap is a tax compliance failure |
| Audit trail | Proves what happened; BIR and auditors rely on it |
| BIR signing keys and EIS credentials (ours or each client's) | Anyone holding them can send invoices to BIR in the taxpayer's name |
| Customer TINs; Senior Citizen, PWD, Solo Parent, Athlete/Coach ID details | Personal data; PWD status is **sensitive personal information** (health) under RA 10173 |
| User accounts, API keys, webhook secrets | Lead to all of the above |
| Backups and exports | Full copies of everything |
| Source code, build pipeline, release images | A compromised build reaches every Mode A client |

### Who might attack, and how

| Actor | Main threats | Main controls |
|---|---|---|
| Outside attacker | Credential stuffing, injection, stolen session, exposed admin panels, DDoS | AU, WEB, IN, INF |
| One client against another (Mode B) | Reading or changing another company's data by changing IDs | AZ-3, API-1 |
| Insider at a client (cashier, accountant) | Deleting or changing issued invoices; skipping numbers; abusing discounts | IN-4, DB-2, AL, AZ-2 |
| Our own staff (Mode B) | Browsing client data; changing records directly in the database | AZ-4, DB-2, AL-3, INF-2 |
| Compromised package or CI | Malicious code shipped to every client | SC-1 to SC-6, MA-4 |
| Compromised client POS | Flooding or forged sales through the API | API-1 to API-5 |
| Lost or replayed BIR messages | Duplicate or missing BIR records | Send-once rule (D7), IN-4 |

The full model is in `docs/threat-models/system.md` (task S0.13), updated each step.

---

## 3. Controls

### 3.1 Authentication (AU)

| ID | Requirement | How (values) | Checked by | Maps to |
|---|---|---|---|---|
| AU-1 | Passwords stored only as slow hashes | Argon2id via a prebuilt package with no install script (for example `@node-rs/argon2`); at least m = 19 MiB, t = 2, p = 1, raised until one hash takes about 0.25–0.5 s on the production server; parameters stored with each hash so they can be raised later | Unit test; code review | ASVS V6, V11; ISO 8.5 |
| AU-2 | Password rules per NIST SP 800-63B-4 (final, 31 July 2025) | Minimum 12 characters (NIST: 8 when used with MFA, 15 when the only factor; two-step verification is required for all users), maximum at least 64; no forced character mixes; no forced periodic change; rejected if in a list of common or breached passwords stored on the server (no outside call, so Mode A works offline), or if it holds the user's email name, full name or any part of the name of four characters or more | Unit tests | ASVS V6; ISO 5.17 |
| AU-3 | Two-step verification for every human user (decision D-9; ASVS 6.3.3, Level 2) | TOTP (RFC 6238), set up at first login; passkeys (WebAuthn) offered as well from Step 7, because NIST AAL2 requires offering a phishing-resistant option; 10 single-use recovery codes stored hashed; a used code cannot be reused; TOTP secret encrypted (CR-2); re-check password + code (or passkey) before sensitive actions: change two-step settings, create or show API keys, enter or change BIR keys, full data export, change roles | Integration tests | ASVS V6; ISO 8.5; CC6.1 |
| AU-4 | Stop guessing | 5 failed tries lock the account for 15 minutes; login also limited per IP address (20 per minute); same error message whether the user exists or not; the user is emailed on lockout, password change and two-step change | Integration tests | ASVS V6 |
| AU-5 | Sessions kept on the server | 256-bit random session ID; only its hash stored in the `sessions` table; cookie `__Host-eirs_session` with `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`; idle time-out 15 minutes; absolute limit 8 hours (specifications 5.4). These are stricter than NIST AAL2 (24 hours overall, 1 hour idle, both "should") on purpose: shared cashier terminals and legal documents; the reason is recorded as ASVS 7.1.1 requires. New ID at login and after two-step; logout and password change end the session(s) on the server; users can see and end their other sessions | Integration tests | ASVS V7; ISO 8.5 |
| AU-6 | Cross-site request forgery blocked | `SameSite=Strict`, plus a per-session token sent in an `X-CSRF-Token` header on every change request, plus an `Origin` header check | Integration tests; ZAP | ASVS V3, V7 |
| AU-7 | Staff accounts (ESP system administrator, Mode B) | Named accounts only, no shared logins; two-step required; reach the admin side only through the VPN | Quarterly access review | ISO 8.2; CC6.2 |

### 3.2 Authorization and company separation (AZ)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| AZ-1 | Deny by default | Global NestJS guard: a route without a declared permission returns 403 and fails the build test | Generated test over every route | ASVS V8; ISO 8.3 |
| AZ-2 | Permission matrix from C3 | One matrix in `packages/shared`, used by the API guard and to hide screen actions; the screen never decides access | Test of every route × role, generated from the matrix | ASVS V8; ISO 5.15 |
| AZ-3 | One company never sees another | `company_id` comes only from the session or API key, never from the request; a Prisma client extension adds it to every query on company tables and throws if it is missing; record IDs in URLs are random (UUIDv7), not counters, and still checked | Separation tests on every change (D8) | ASVS V8; OWASP API1; ISO 8.3; 27017 CLD.9.5.1 |
| AZ-4 | Our staff and client data (Mode B) | No access to client business data except under a logged support ticket; break-glass access is time-limited, recorded in the audit trail and reviewed | Monthly review of support access | ISO 8.2; 27018 |
| AZ-5 | Leavers and reviews | Users deactivated, never deleted; leavers removed within 24 hours; quarterly access review report from the system | Report exists; review records kept | ISO 5.18; CC6.2 |

### 3.3 Input and data integrity (IN)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| IN-1 | Every input checked on the server | zod schemas in `packages/shared`, strict (unknown fields rejected), with length and range limits; money as decimal strings, never JS numbers; the server recomputes all totals | Unit tests; lint rule | ASVS V2; ISO 8.28 |
| IN-2 | File uploads (Excel, CSV) | Up to 10 MB and 5,000 rows (to confirm); `.xlsx` and `.csv` only, checked by content, not name; `.xlsm` and `.xls` refused; xlsx limits on unzipped size and file count (stops zip bombs); cells read as values, formulas refused; parsed in the worker with a time limit; stored outside any web folder and deleted after 30 days. **Built differently in Step 7, for the dev lead to accept:** read in memory in the API process under the same size and row limits (no separate time limit), and the file is not kept; row values are stored encrypted until processed | Tests with bad files | ASVS V5 |
| IN-3 | Spreadsheet formula injection blocked in exports | Text cells starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with `'` in CSV and Excel output | Unit test | ASVS V1 |
| IN-4 | Issued records cannot change | Drafts live in their own tables; issuing **inserts** the invoice into `invoices`. The app's database user can only insert there and update status columns (DB-2). A trigger blocks changes to locked fields. A SHA-256 fingerprint over the invoice's canonical JSON (RFC 8785) is stored at issue and re-checked when the invoice is read for PDF, export or BIR | Tests: direct SQL update fails; changed row detected | ASVS V2; PI1; SOC 1 |
| IN-5 | No SQL or command injection | Only Prisma queries or `$queryRaw` tagged templates; `$queryRawUnsafe` and `$executeRawUnsafe` banned by lint; no shell commands built from input | Lint; CodeQL | ASVS V1 |

### 3.4 Web layer (WEB)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| WEB-1 | Security headers | `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` (relax only `style-src-attr` if a library proves it needs it, never `script-src`); `Strict-Transport-Security: max-age=31536000; includeSubDomains`; `X-Content-Type-Options: nosniff`; `Referrer-Policy: no-referrer`; `Permissions-Policy` denying camera, microphone and location; `Cross-Origin-Opener-Policy: same-origin`; `Cache-Control: no-store` on all API responses | ZAP baseline; header test | ASVS V3 |
| WEB-2 | Limits | JSON body 256 KB on the screens' API and 1 MB on `/v1` (uploaded sales files 10 MB); request time-outs; rate limits on every endpoint; paginated lists with a maximum page size | Tests | ASVS V2; OWASP API4 |
| WEB-3 | Errors reveal nothing inside | Users see a message and a request ID; stack traces and SQL only in server logs | ZAP; review | ASVS V16 |
| WEB-4 | Screens | No `dangerouslySetInnerHTML`; no tokens or personal data in `localStorage`; one origin for screens and API (no CORS opened) | Lint; review | ASVS V3 |

### 3.5 Client API and webhooks (API)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| API-1 | Keys belong to one company and branch | Format `eirs_live_<keyId>_<secret>` or `eirs_test_…`; secret 32 random bytes; stored as HMAC-SHA256 with a server-side pepper (KM-1); looked up by key ID, compared in constant time; shown once; allowed actions and optional IP allowlist per key | Tests | ASVS V4; OWASP API2 |
| API-2 | Key life | Expires after 90 days, with a 14-day overlap for the new key; revoke takes effect at once; the client admin is emailed before expiry | Tests | ISO 5.17 |
| API-3 | Issue once | POS reference unique per company in the database; a repeat returns the first invoice | Concurrency test | PI1 |
| API-4 | Test keys never reach BIR | Test keys use a separate test data area and the fake BIR server; the worker refuses to send anything marked test | Test | PI1 |
| API-5 | Rate limits and logging | Per-key limits set above each client's peak; every call logged with key ID and outcome; the API client is the actor in the audit trail | Tests | OWASP API4; CC7.2 |
| API-6 | Signed webhooks | Header `EIRS-Signature: t=<unix time>,v1=<HMAC-SHA256(secret, t + "." + body)>`; per-endpoint secret; event ID for de-duplication; receivers told to reject messages older than 5 minutes; resends with growing waits | Tests; API guide | ASVS V4 |
| API-7 | Webhook address checks (no server-side request forgery) | Mode B: HTTPS only; address resolved once, refused if private, loopback, link-local (including 169.254.169.254), carrier-grade NAT or IPv6 local; connection made to that resolved IP; no redirects; 5-second time-out. Mode A: private LAN addresses allowed only if the client admin turns it on | Tests | OWASP API7; ASVS V4 |

### 3.6 Cryptography (CR)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| CR-1 | Encryption in transit | TLS 1.2 and 1.3 only, Mozilla "intermediate"; HTTP redirects to HTTPS; certificate checks never turned off for outgoing calls (BIR, webhooks, license server) | TLS scan (A or better); lint bans `rejectUnauthorized: false` | ASVS V12; ISO 8.24 |
| CR-2 | Sensitive fields encrypted | AES-256-GCM (Node `crypto`); random 96-bit nonce per value; additional authenticated data = company ID, table, column, row ID (a value copied to another row will not decrypt); stored with a key version. Fields: customer TINs, discount-claim ID numbers and names, TOTP secrets, webhook secrets, BIR keys and credentials, SMTP passwords | Raw dump test | ASVS V11, V14; ISO 8.24 |
| CR-3 | Searching encrypted fields | Blind index: HMAC-SHA256 with its own key over the normalized value (TIN digits only) | Test | ASVS V11 |
| CR-4 | Hashes and randomness | SHA-256 for fingerprints and the audit chain; `crypto.randomBytes` or `randomUUID` only, never `Math.random` for anything secret | Lint | ASVS V11 |
| CR-5 | No home-made crypto | Only Node `crypto`, `jose` (JWS for BIR) and the Argon2 package. **Recorded exception:** BIR's EIS prescribes AES-256-CBC with PKCS5 padding and an IV taken from the session key (API guide v2.3). It is used only inside `packages/bir-adapter` and its test double `apps/fake-bir`, only for BIR traffic, and replaced as soon as BIR changes its scheme | Review; `dependencies.md` | ASVS V11 |

### 3.7 Keys and secrets (KM)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| KM-1 | Secrets never in Git | Developer PCs: `.env` and `keys/` (ignored). Staging and production: SOPS + age encrypted files in a separate private ops repository, decrypted on the server into files readable only by the service user (0600). The age private key is held by two officers (Technical and Compliance), stored offline | Secret scanning with push protection; gitleaks in CI | ASVS V13; ISO 8.24 |
| KM-2 | Envelope encryption and rotation | A master key (from KM-1) encrypts data keys; data keys rotated yearly and at once after any suspected leak; a worker job re-encrypts old values; GCM key used for fewer than 2³² encryptions | Rotation drill once a year | ASVS V11; NIST SP 800-57 |
| KM-3 | BIR keys | The credentials file downloaded from BIR's portal (signing private key, application key) is entered once, stored encrypted (CR-2), and the downloaded file deleted from the PC; decrypted only in the worker's memory when signing, never logged, never returned by any API. Mode A: the client's own keys on the client's server | Tests; log scan | ASVS V11; ISO 8.24 |
| KM-4 | Rotation schedule | API keys 90 days; data keys yearly; database passwords and session secret yearly and when staff leave; SSH keys yearly; all immediately after an incident | Compliance calendar | ISO 5.17 |

### 3.8 Database (DB)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| DB-1 | MySQL hardened | MySQL 8.4 LTS; listens only on 127.0.0.1 (or a private network with TLS required); `local_infile=OFF`; `secure_file_priv` set; strict SQL mode; binary logs on (needed for the 15-minute RPO); CIS MySQL Benchmark | CIS check | ISO 8.9 |
| DB-2 | Least-privilege users | `eirs_migrator`: schema changes, used only by deploy/migrations. `eirs_app`: data only. On `audit_logs`: SELECT, INSERT only. On `invoices`, `invoice_items`, `memos`, `transmissions`: SELECT, INSERT, and UPDATE only on status columns; no DELETE. `eirs_backup`: only what the backup tool needs. Root: local socket only | Test that runs forbidden statements as `eirs_app` | ASVS V13; ISO 8.2; PI1 |
| DB-3 | Triggers as a second lock | BEFORE UPDATE/DELETE triggers on `audit_logs` (always refuse) and on issued documents (refuse changes to locked fields) | Same test | PI1 |

### 3.9 Audit trail (AL)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| AL-1 | What is recorded | Time (UTC), company, actor type (user, API client, system), actor ID, role, IP address, user agent, action, record type and ID, before/after values (sensitive fields masked), request ID | Test per action | ASVS V16; ISO 8.15; module 11 |
| AL-2 | Hash chain | One chain per company: `hash = SHA-256(prev_hash ‖ canonical JSON of the row)`; rows added one at a time per company (lock on the chain-head row) | Verify job | ASVS V16 |
| AL-3 | Anchors | A hash chain shows tampering but does not stop someone with full database rights from rebuilding it. So once a day the worker signs each chain head (Ed25519) and writes it outside the database: Mode B to write-once storage in the Philippines; Mode A to the client's backup location and the client admin's email | Daily verify job; a failure is SEV-1 | ISO 8.15; CC7.2 |
| AL-4 | Retention and access | Kept for the legal period: 5 years from the day after the related return's deadline (RR 7-2024 §4), longer while a protest or refund is pending (SEC-PR-4); read by Auditor and Client admin roles; reading and exporting the trail is itself recorded | Tests | ISO 5.33 |

### 3.10 Application logs and monitoring (LG)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| LG-1 | Structured logs with redaction | pino JSON logs; redacted: `authorization`, `cookie`, passwords, TOTP codes, TINs, API keys, BIR tokens and keys; no invoice request bodies | Log scan test | ASVS V16; ISO 8.15 |
| LG-2 | Security events alerted | Lockouts, repeated 403s, API key misuse, audit verify failure, BIR key use outside the worker, admin logins, config changes | Alert tests in Step 9 | ISO 8.16; CC7.2 |
| LG-3 | Clocks | chrony (NTP) on every server; alert if off by more than 1 second; the worker refuses to send to BIR if far off | Monitor | ISO 8.17 |
| LG-4 | Keep logs | App and server logs 12 months (90 days searchable); stored in the Philippines in Mode B | Ops check | ISO 8.15 |

### 3.11 Supply chain and CI (SC)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| SC-1 | Packages approved | Every package added by pull request and listed in `docs/dependencies.md` (purpose, licence, maintainers, install scripts, approver); licences limited to an approved list (MIT, Apache-2.0, BSD, ISC; others by approval) | CI licence check | ISO 8.30; SSDF PW.4 |
| SC-2 | Safe installs | `pnpm install --frozen-lockfile` in CI. In `pnpm-workspace.yaml` (pnpm 12; `.npmrc` only for registry and auth): `allowBuilds` lists the only packages whose install scripts may run (replaces `onlyBuiltDependencies`, removed in pnpm 11); `strictDepBuilds: true`; `minimumReleaseAge: 10080` (7 days, in minutes; default is 1440) with `minimumReleaseAgeExclude` for approved urgent security fixes; `trustPolicy: no-downgrade` (default is off); `blockExoticSubdeps: true` | CI | SSDF PS.1 |
| SC-3 | Known weaknesses | `pnpm audit --audit-level high` and OSV-Scanner on every PR (fail on high/critical); Dependabot security updates; weekly scheduled scan | CI | ISO 8.8 |
| SC-4 | CI is safe | Actions pinned to full commit SHAs; `permissions: contents: read` by default; no `pull_request_target` that checks out PR code; deploy secrets only in GitHub Environments with required reviewers; CodeQL and gitleaks on every PR | Workflow review; OpenSSF Scorecard | SSDF PO.3 |
| SC-5 | Repository protected | **Private**; organization two-step required; ruleset on `main` (PR, 1 approval, dismiss stale approvals, required checks, no force push or deletion); CODEOWNERS for sensitive paths; secret scanning push protection; private vulnerability reporting | Settings review each quarter | ISO 8.4; CC8.1 |
| SC-6 | Releases traceable | Git tag; SBOM (CycloneDX) per release; container images signed (Sigstore cosign) with build provenance (GitHub artifact attestations). If attestations are not available for private repositories on the GitHub plan in use (a docs excerpt says they need Enterprise Cloud; re-check), sign with a cosign key pair held in the secrets store and publish SBOM and SHA-256 checksums. Release record kept for BIR (D9) | Release checklist | SSDF PS.2, PS.3 |

### 3.12 Infrastructure (INF) — staging, Mode B production

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| INF-1 | Server hardening | Ubuntu 24.04 LTS, CIS Level 1 Server; automatic security updates; unused services removed; API and worker run as separate unprivileged users | CIS scan (for example Lynis or CIS-CAT) | ISO 8.9; item 15.2 |
| INF-2 | Admin access | WireGuard VPN with two-step verification; SSH keys only (ed25519), no root login, no passwords; CloudPanel admin port reachable only through the VPN; sessions logged | Port scan from outside | ISO 8.2, 8.20 |
| INF-3 | Firewall | Default deny in; only 443 (and 80 to redirect) open, and only from the WAF's addresses; database never reachable from outside | Port scan | ISO 8.20; item 15.2 |
| INF-4 | WAF and anti-DDoS | Annex A 15.2 names firewall, anti-DDoS, WAF and anti-malware. Cloudflare's data-localisation regions do not include the Philippines or ASEAN, so: a **WAF run on the Philippine servers** (ModSecurity or Coraza with the OWASP Core Rule Set) and **network-level DDoS protection that does not decrypt traffic** (the Philippine host's or telco's scrubbing). Any WAF/CDN that processes traffic abroad must be disclosed to BIR (RMC 110-2026) and accepted first. No caching of `/api` or documents | Settings review; independent certificate (15.2) | Item 15.2, 15.1 |
| INF-5 | Anti-malware and file integrity | ClamAV scheduled scans; AIDE file integrity; auditd; fail2ban | Reports | ISO 8.7; item 15.2 |
| INF-6 | Outbound allowlist | The API and worker may call only BIR, the license server, SMTP, backup storage and NTP | Test from server | ISO 8.20, 8.23 |
| INF-7 | Data location | All production data, backups and logs in the Philippines (Mode B). Hostinger has no Philippine location (checked 4 Dec 2026), so production cannot be on Hostinger. EO 119 keeps Confidential data in the Philippines; its implementing guidelines and the certifier for item 15.1 are still unknown | EO 119 assessment | Item 15.1 |
| INF-8 | Separate environments | Staging and production separate servers, databases, keys and BIR credentials; no production data on staging or developer PCs; staging uses masked or made-up data | Review | ISO 8.31, 8.33 |

### 3.13 Backup and recovery (BK)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| BK-1 | Frequency | Binary logs copied off the server every 5 minutes; full backup daily; server snapshot weekly | Backup report | ISO 8.13; A1.2 |
| BK-2 | Encryption | Encrypted on the server with age to a **public** key; the private key is offline with two officers, so a server break-in cannot read old backups | Restore test | ISO 8.24 |
| BK-3 | Cannot be deleted by the server | Backup storage accepts writes from the server but not deletes; object lock / immutability for at least 30 days; in the Philippines (Mode B) | Settings review | ISO 8.13 |
| BK-4 | Restores proven | Checksum on every backup; monthly sample restore; full recovery test with measured RTO (target 4 h) and RPO (target 15 min) at least twice a year | Test reports (item 16) | ISO 5.30; A1.3 |

### 3.14 Mode A: client-installed (MA)

The client runs EIRS on its own server. Responsibilities are shared and written in the client security guide.

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| MA-1 | Hardened images | Minimal base image; non-root user; read-only file system; all Linux capabilities dropped; `no-new-privileges`; health checks; image scan with no fixable high or critical issue | Trivy in CI | CIS Docker |
| MA-2 | No shared secrets | The installer creates database passwords, field-encryption keys, session secret, API pepper and audit anchor key on the client's server. No default admin password: a one-time set-up code is printed at install. The database container is not published to the host network | Two installs compared | ASVS V13 |
| MA-3 | License check sends nothing else | Signed license file (Ed25519) checked offline; the online check sends only license key, version and installation ID; 30-day grace if our server is down; lapse never blocks viewing or export | Traffic capture test | Mode A must stay outside ESP rules (C2) |
| MA-4 | Updates are genuine | Images signed in CI; the update command verifies the signature before running anything | Test with a tampered image | SSDF PS.2 |
| MA-5 | Our access to a client server | Only with the client's written consent per session, time-limited, through a channel the client controls, logged in the client's audit trail | Support records | ISO 5.19 |
| MA-6 | Client duties (in the guide) | OS patching, firewall, TLS certificate, backup storage, who holds keys, protecting BIR keys, naming their own data protection officer | Onboarding checklist | — |

### 3.15 Privacy (PR)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| PR-1 | Roles under the Data Privacy Act | Mode A: the client controls its data and **registers the system** (NPC Circular 2022-04 §5(B)); we touch it only through support (MA-5). Mode B: we are the client's processor under an **outsourcing agreement** with the 9 clauses of IRR §44(b) and the location of processing (§44(a)); a data sharing agreement is not the right form. We register our hosted system as processor if 2022-04 thresholds apply (250+ employees, sensitive data of 1,000+ people, or likely risk). DPO named | DPO records | ISO 5.34; 27018 |
| PR-2 | Collect only what is needed | Discount claims keep only **name, ID type and ID number** (plus the child's name for Solo Parent); no ID photocopies or images; no holder TIN (NPC Circular 2026-02, 2 Dec 2026). An individual's TIN and PWD/senior details are treated as sensitive personal information; encrypted (CR-2) and shown only to roles that need them | Test; privacy impact assessment | 27018; NPC 2023-06, 2026-02 |
| PR-3 | Privacy impact assessment and notice | PIA under **NPC Circular 2026-01** (24 Nov 2026; covers sensitive data, financial data, elderly and PWD data): due about 11 April 2027 for live processing, and before Step 2 for this build. Privacy notice for users. Annual Security Incident Report as processor (Advisory 2026-03) | Documents exist | NPC 2026-01, 2023-06 |
| PR-4 | Retention and deletion | 5 years from the day after the related return's deadline (RR 7-2024 §4), longer while a protest or refund is pending; then deleted with a certificate of deletion (module 18) | Deletion procedure test | ISO 8.10; item 17 |

### 3.16 Incidents (IR)

| ID | Requirement | How | Checked by | Maps to |
|---|---|---|---|---|
| IR-1 | Severity and on-call | SEV-1 to SEV-4; named on-call; first response times per C9 | Roster | ISO 5.24–5.26 |
| IR-2 | Notices | BIR: written report to the RDO or LTS office within 24 hours for serious incidents (as reported; confirm). NPC: within 72 hours for personal-data breaches (by the client as controller in Mode B; we tell the client within 24 hours). Templates ready in Step 9 | Tabletop exercise | Item 14.6; NPC 16-03 |
| IR-3 | Evidence and review | Logs and disk images preserved before changes; written review after every SEV-1 and SEV-2 | Review records | ISO 5.27, 5.28 |
| IR-4 | Vulnerability reports | `SECURITY.md` and `security.txt` with a contact; private vulnerability reporting on GitHub; security advisories to Mode A clients | Files exist | ISO 8.8 |

---

## 4. Settings at a glance

| Setting | Value |
|---|---|
| Password length | 12 to at least 64; breached-list check |
| Password hash | Argon2id, ≥ 19 MiB, t ≥ 2, p = 1, tuned to 0.25–0.5 s |
| Lockout | 5 failures → 15 minutes; 20 logins per minute per IP |
| Two-step | TOTP for all users; 10 recovery codes |
| Session | Idle 15 min; absolute 8 h; `__Host-` cookie, `SameSite=Strict` |
| TLS | 1.2 and 1.3; HSTS 1 year |
| Field encryption | AES-256-GCM, 96-bit random nonce, key version, row-bound AAD |
| API keys | 32-byte secret, HMAC-SHA256 stored, 90-day life, 14-day overlap |
| Webhook signature | HMAC-SHA256, 5-minute tolerance |
| Upload | 10 MB, 5,000 rows, `.xlsx`/`.csv` only |
| BIR retries | 1, 5, 15, 60 minutes; alerts at 24 h and 48 h |
| Backups | 5-minute logs, daily full, monthly restore, RTO 4 h, RPO 15 min |
| Logs | 12 months (90 days searchable) |
| Audit trail | 5 years from the day after the return deadline (longer on hold) |

Values marked "plan" or "confirm" must match the specifications and the SLA (item 9) before filing.

## 5. Annex A evidence from these controls

| Annex A item | Controls | Evidence |
|---|---|---|
| 14.4 Security and encryption | AU, CR, WEB, DB-1, INF | TLS scan, header scan, server and database settings |
| 14.5 Access and key management | AZ, AU-7, KM, AL | Permission matrix and screenshots, key procedure, access review records |
| 14.6 Incident response | IR, LG-2 | Plan, templates, tabletop record |
| 15.2 Security layers | INF-3 to INF-5 | Independent firm's certificate |
| 15.3 Code review and VAPT | SC, IN, internal pen test (S7.10) | CI audit logs, `dependencies.md`, SBOMs, outside VAPT and code review letters |
| 15.4 ISO, 15.5 SOC | All, running daily | Policies, risk register, Statement of Applicability, PR and review history, access reviews, backup and restore logs |
| 16 Backup and DR | BK | Backup logs, restore reports with measured RTO and RPO |
| 17 Exit | PR-4, module 18 | Export package with checksums; deletion certificate template |

## 6. Policies the Compliance Officer writes (ISO 27001 and SOC 2)

Information security policy; access control; cryptography and key management; secure development (points to this file and the execution plan); change management; logging and monitoring; backup and recovery; incident response; supplier security (hosting, WAF, GitHub, email provider, outside testers); acceptable use; data protection and retention; business continuity. Each is approved by management and reviewed yearly.

## 7. When each check runs

| When | Checks |
|---|---|
| Every pull request | Lint (security rules), type check, unit and integration tests, route × role tests, company separation tests, `pnpm audit`, OSV-Scanner, licence check, CodeQL, gitleaks |
| Nightly | ZAP baseline scan of staging; audit-chain verify on staging |
| Daily (production / Mode A) | Audit-chain verify and anchor; backup checksum; ClamAV scan |
| Weekly | Scheduled dependency scan; Dependabot |
| Monthly | Sample restore; support-access review (Mode B) |
| Quarterly | Access review; repository and GitHub settings review; firewall and port scan |
| Twice a year | Full recovery test |
| Yearly | Key rotation drill; incident tabletop; this baseline reviewed; policies reviewed |
| Each step gate | Threat model update; ASVS review of the step's chapters |
| Step 7 | Internal pen test |
| Step 9 and each major version | Outside source code review and VAPT |

## 8. Open points to confirm

| Point | Ask | Affects |
|---|---|---|
| BIR's actual login, signing and encryption method | BIR's EIS API guide (S0.10) | CR, KM-3, Step 6 |
| Retention period for e-invoices and audit trails | Tax adviser; BIR (B7) | AL-4, PR-4 |
| WAF / anti-DDoS data location under EO 119 | BIR; assessor | INF-4 |
| Two-step for cashiers on shared POS terminals | Product owner with clients | AU-3 |
| Upload limits | Expected client volumes | IN-2 |
| NPC registration | DPO, against Circular 2022-04 | PR-1 |

## 9. Security definition of done

A pull request is not merged until:

- [ ] Every new route declares a permission, and the route × role test covers it
- [ ] Company ID comes from the session or key, never the request; separation test added
- [ ] Inputs checked with a strict zod schema; money handled as decimals
- [ ] Every create, change, cancel or export writes an audit record
- [ ] No secrets, TINs, ID numbers or keys in logs, errors or test fixtures
- [ ] New sensitive fields are encrypted (CR-2) and masked in the audit trail
- [ ] New packages approved and listed in `docs/dependencies.md`
- [ ] CI green, including audit, CodeQL and secret scan
- [ ] Threat model updated if the change adds an entry point, data store or outside connection
- [ ] Specifications updated; no planned control described as done
