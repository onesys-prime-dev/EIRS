# Threat model: Step 7 (client API, webhooks, file upload, test area, passkeys)

What Step 7 adds: the first ways for other software to reach EIRS, the first calls EIRS makes to addresses a client chooses, and the first files EIRS reads. Method and codes as in [system.md](system.md). Version 1, 16 December 2026.

## Assets added

| Asset | Where |
|---|---|
| API keys (issue legal documents for a company) | Shown once; a keyed fingerprint in `api_clients` |
| Webhook signing secrets | `webhooks.secret`, encrypted |
| Uploaded rows with buyer names, addresses and TINs | `import_rows.data`, encrypted until processed |
| Passkey public keys | `webauthn_credentials` (not secret) |

## Entry points

`/v1/*` (API key), `/api/api-clients`, `/api/sandbox`, `/api/webhooks`, `/api/uploads`, `/api/auth/passkey*`, `/api/auth/step-up/passkey*`, `/api/me/passkeys*`. Outbound: the worker's webhook calls.

## Threats and controls

Tests: **A** = `apps/api/src/client-api.db.test.ts`, **U** = `apps/api/src/uploads.db.test.ts`, **P** = `apps/api/src/passkeys.db.test.ts`, **O** = `packages/crypto/src/outbound.test.ts`, **W** = `apps/worker/src/webhook.db.test.ts`, **R** = `packages/documents/src/read-sheet.test.ts`.

| # | Threat | Control | Test |
|---|---|---|---|
| 1 | Guessing or stealing an API key | 32-byte secret, stored as HMAC with the pepper, compared in constant time; one answer for every refusal; failures limited per address; 90-day life, revoke, optional address list | A "show the key once …", "give one answer …", "rotate with an overlap …" |
| 2 | A key used beyond its job | Allowed actions per key; company and branch come from the key, never the request | A "allow only their own actions", "finds the invoice only for its own company and branch" |
| 3 | A repeated or simultaneous request issuing twice | `posReference` unique per company in the database, with a hash of the content | A "issues one invoice …", "issues once when the same request arrives many times at once" |
| 4 | A POS sending wrong or manipulated totals or products | The server computes the invoice; differences over 0.01 are refused; unknown products and fields are refused; sale time limited | A "refuses totals that differ …", "never creates a product …", "keeps the time of the sale …" |
| 5 | Test data reaching the real books or BIR | A separate test company; a test key works only there and a live key only outside it; test PDFs stamped. Sending (Step 6) must refuse test companies | A "takes test keys, which cannot touch the real company" |
| 6 | A webhook address used to reach this server or a private network | Address resolved once, every answer checked, the connection pinned to it; no redirects; 5-second limit; private network only on a client's own server and only when turned on | O (all), W "never calls this machine …" |
| 7 | Someone forging messages to the client, or replaying old ones | HMAC over time and body with a per-webhook secret; receivers told to refuse old times and repeated event IDs | O "covers the time and the body", W "sends a signed message once" |
| 8 | Personal data leaking through webhooks | Messages carry IDs and statuses only | A "queue a message … with IDs only" |
| 9 | A malicious file (zip bomb, XML entities, macros, formulas) | Own zip reader with part-count and unzipped-size limits; DOCTYPE, macros and formulas refused; 10 MB and 5,000 rows; content decides the type | R, U "refuses a file it cannot trust" |
| 10 | An upload used to issue outside the user's rights | Runs as the uploader; permission and branch re-checked for each invoice | U "keeps each user to their own branch and permissions" |
| 11 | A look-alike sign-in page capturing the second step | Passkeys: the browser signs for this site's address only | P "refuses an answer made for another site …" |
| 12 | A captured or copied passkey answer being reused | Challenge on the session, single use, 5 minutes, bound to its purpose; counter must not go back; own passkeys only | P "an answer works once", "refuses a challenge older than 5 minutes", "a sign-in answer does not count", "refuses another user's passkey" |
| 13 | An open session adding an attacker's passkey | Step-up needed to add or remove; audited and emailed | P "needs a recent step-up", "stores it …" |

## Residual risks and follow-ups

- **Upload reading happens in the API process** with size and row limits but no time limit. A signed-in user with upload rights could slow the server for others. Moving it to the worker is the fix if it matters.
- **A 10 MB body is read before the sign-in check** on `/api/uploads` (1 MB on `/v1`). Nginx limits and rate limits (Step 9) must cover this.
- **Rate limits are kept in memory per process.** Running two API processes doubles them.
- **IP allowlists trust the proxy on the same machine** (`trust proxy: loopback`). A proxy on another host needs this changed, or the list refuses everything.
- **A stolen API key works until revoked or expired** from any address unless an address list is set. Clients should be told to set one.
- **Passkeys need a domain name over HTTPS.** A client server reached by IP address can only use the authenticator app.
- A passkey is an addition: the authenticator app and recovery codes remain, so phishing those is still possible.
- Invoice webhooks for BIR results are not sent until Step 6.
- **Not done:** penetration test (S7.10) and DAST scan (S7.11), which need a staging server.
