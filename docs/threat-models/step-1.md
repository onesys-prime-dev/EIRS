# Threat model: Step 1 (foundation)

What Step 1 adds: sign-in, two-step verification, sessions, the permission guard, company separation, company / branch / number-series set-up, users, the audit trail with its daily anchor and check, and the first worker jobs. Method and codes as in [system.md](system.md). Version 1, 16 December 2026.

## Assets added

| Asset | Where |
|---|---|
| Password hashes, TOTP secrets (encrypted), recovery-code hashes | `users`, `mfa_recovery_codes` |
| Session IDs (stored as SHA-256), CSRF secrets | `sessions` |
| Invite and reset tokens (stored as SHA-256) | `user_tokens` |
| Company set-up: TIN, branch codes, number series | `companies`, `branches`, `document_series` |
| Audit trail, chain heads, anchors; the Ed25519 anchor key | `audit_*` tables; key file on the server only |

## Entry points

`POST /api/auth/*` (public: login, forgot, reset, invite accept), every other `/api/*` route (session), the `bootstrap` script and the worker (server operator only).

## Threats and controls

| # | Threat | Control | Test |
|---|---|---|---|
| 1 | Guessing passwords; checking which emails have accounts | Argon2id; 12+ characters and the NCSC common-password list; lockout after 5 tries for 15 min, the same for unknown emails; 20 tries per IP per minute; same answer and timing for wrong password and unknown email | `api.db.test.ts` "sign-in" |
| 2 | Password alone opens data | The session is "partial" until the TOTP or recovery code; partial sessions reach only the two-step routes | "a password alone does not open company data" |
| 3 | Replaying a TOTP code | The last accepted time step is stored; an equal or older step is refused | "a used two-step code cannot be used again" |
| 4 | Session fixation or theft | New session ID after two-step and on company switch; `__Host-` cookie, HttpOnly, Secure, SameSite=Strict; 15 min idle, 8 h absolute; logout and "end session" revoke server-side | "the session ID changes", "idle", "logout" |
| 5 | Cross-site request forgery | Per-session token in `X-CSRF-Token` on every change, compared in constant time; Origin checked when sent | "CSRF" |
| 6 | A route without a permission | Global guard denies by default; unit test fails on any handler without a rule; route × role test against the matrix | `routes.test.ts`, "route × role matrix" |
| 7 | Reading or changing another company's records by ID | Company taken from the session only; Prisma extension adds and checks `company_id` on every scoped model and refuses cross-company relations; another company's IDs answer 404 | "company separation" |
| 8 | Changing a role with a stolen idle session | Step-up (password + new code) within 10 minutes for role changes; the last client admin cannot be demoted or deactivated | "changing a role needs a fresh step-up", "last client admin" |
| 9 | Changing a number series after use | Only `end_number` and closing can change through the API; grants and triggers refuse the rest; one active series per branch and type | `security.db.test.ts`; API validation |
| 10 | Hiding an action | Audit row written in the same transaction as the change, with actor, role, IP and request ID; insert-only; hash chain per company | `audit.db.test.ts` |
| 11 | Rewriting the audit trail with full database rights | Daily `audit-anchor` signs each chain head (Ed25519) and writes it outside the database; it refuses to sign a broken chain. Daily `audit-verify` recomputes chains and checks the latest anchor; any problem logs a SEV-1 event | `worker.db.test.ts` |
| 12 | Invite or reset link stolen from logs | Tokens are 32 random bytes, stored hashed, single use, 72 h (invite) / 30 min (reset); links put the token after `#`, so proxies do not log it; logs never hold request bodies | Review; `logger.ts` redaction |
| 13 | Memory exhaustion through the login counters | Rate-limit and unknown-email maps are capped and swept | Review |
| 14 | Security headers missing or loosened | Helmet with only the strict policy (`default-src 'none'`), HSTS, no `X-Powered-By`, `no-store`, 256 KB JSON limit | "health and version … security headers" |

## Residual risks and follow-ups

- Login is public, so it has no CSRF token; SameSite=Strict and the absence of any data on a fresh session limit the effect (login CSRF can only sign the victim into the attacker's account, which still needs the attacker's TOTP).
- Rate limits are per process. One API process per server in v1; move them to a shared store before scaling out.
- The anchor key sits on the same server as the database. The anchors' value comes from the off-server copy: Mode A copies to the client's backup location (Step 8), Mode B to write-once storage (Step 9). Until then anchors prove nothing against a server administrator.
- SEV-1 alerts are log events only; paging is set up with monitoring (Step 8 / 9).
- The guard records a branch limit, but no Step 1 route is branch-scoped; invoice queries apply it from Step 3.
- The ASVS review for authentication, sessions and access control (security gate 1) is still to be recorded by a second reviewer.
