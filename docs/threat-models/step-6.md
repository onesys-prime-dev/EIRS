# Threat model: Step 6 (BIR sending)

What Step 6 adds: the code that signs each issued document, sends it to BIR, learns what became of it, and tells people when it did not go through. Method and codes as in [system.md](system.md). Version 1, 17 December 2026.

**What was tested and what was not.** Everything here was tested against the **fake BIR server**, which is built from the list in [fake-bir-assumptions.md](fake-bir-assumptions.md). **Nothing was run against BIR's certification portal or live system.** The real BIR files are not in the repository (it is still public), so the details in A-18 to A-20 of that list are guesses to check, and the certification run (S6.9) is not done. This work lives on a branch that is **never pushed** while the repository is public.

## Assets added

| Asset | Where |
|---|---|
| BIR application key, BIR password, the taxpayer's signing key | `bir_credentials`, field-encrypted; in memory in the worker while sending |
| BIR's login token and session key | In the worker's memory only; never stored |
| What was sent and what BIR answered | `transmission_batches`, `transmissions`, `eis_documents`, audit trail |
| The light and the alerts | `system_status`, `alerts` |

## Entry points

`GET/PUT /api/bir/credentials`, `POST /api/bir/environment`, `POST /api/bir/test-connection`, `GET /api/status`, `GET /api/transmissions`, `POST /api/transmissions/:id/retry`, `GET /api/alerts`, `POST /api/alerts/:id/acknowledge`; the worker jobs `bir-send`, `bir-result`, `bir-health`, `queue-age-alerts`; the connection from the worker to BIR and to one time server.

## Threats and controls

Tests: **W** = `apps/worker/src/bir/bir.db.test.ts`, **A** = `packages/bir-adapter/src/adapter.test.ts`, **API** = `apps/api/src/bir.db.test.ts`, **R** = `apps/api/src/routes.test.ts` (every route has an access rule), **X** = `apps/api/src/exports.db.test.ts` (every table is exported or explained).

| # | Threat | Control | Test |
|---|---|---|---|
| 1 | BIR keys or password read from the database | Three encrypted fields with the company, table, column and row in the encryption context; only the worker and the connection test read them | W "are stored encrypted and never appear in any table the sender writes", API "are saved encrypted, shown without their values, and kept out of the audit trail" |
| 2 | BIR keys or password leaking through logs, errors, alerts or the audit trail | Error messages name the failure, never a value; alerts hold codes and IDs; the audit record of a save holds the environment, version, application ID and key ID only; the page empties the secret boxes after saving | A "never puts a password or key in an error message", W (the scan of every table the sender writes), API (the audit scan, and the test-connection answer), browser click-through (page text after saving) |
| 3 | The settings screen used to steal or replace keys | Client-admin right and a fresh password and code (step-up) for every read and write; the GET never returns a secret; a new version revokes the old and nothing is overwritten (trigger and grants) | API "are only for people who manage BIR, and ask for a fresh password and code", "a second save makes version 2…", W "cannot be changed or deleted by the application, only revoked" |
| 4 | A weak or wrong signing key saved by mistake | RSA private key of at least 2,048 bits required; BIR's public key must parse | API "refuse a weak or unreadable signing key" |
| 5 | Test data or a test company reaching live BIR | A sandbox company can never choose live (screen, API and sender each refuse); the fake BIR is refused on a production server; switching is refused while any document is waiting or needs action | W "never lets a sandbox company send to live BIR", "refuses the fake BIR on a production server", API "never lets a sandbox company go live", "is refused while documents are waiting…" |
| 6 | A man in the middle, a fake BIR, or a redirect to another host | https required (http only to this machine, for the fake); the client calls only the configured origin and never follows a redirect; lint forbids turning certificate checks off | A "allows https anywhere and http only to this machine", lint rule SEC-CR-1 (proved with a control file) |
| 7 | An issued document changed before it is sent | The invoice or memo and its e-document are checked against their fingerprints just before sending; a mismatch is **not sent**, goes to needs action and raises a SEV-1 | W "does not send a document whose fingerprint does not match (SEV-1)" |
| 8 | A cancelled invoice sent to BIR, or an invoice cancelled while being sent | The sender takes the same row lock cancelling takes and skips cancelled invoices and memos; cancelling is allowed only while every e-document is still pending | W "never sends a cancelled invoice" (and `invoicing.db.test.ts` for the cancelling side) |
| 9 | The same invoice registered twice at BIR (lost reply, crash, retry) | The submit ID is stored before the call; a lost reply leaves the batch for an inquiry, never a blind resend; a resend after "BIR never got it" keeps the unique ID; a duplicate answer (SYN003) is confirmed or raised, not resent; one transmission row per attempt | W "keeps one record when the reply is lost, and asks instead of resending", "sends again with the same unique ID when BIR says the batch never arrived", "marks a duplicate answer as received…", "does not send the same document again once BIR has it"; A "treats a lost reply as unknown", "reports a duplicate EIS unique ID as SYN003" |
| 10 | Two workers sending the same document | Documents are claimed with `FOR UPDATE SKIP LOCKED` and marked `sending` with a 5-minute lease in the same transaction | W "sends 100 documents in one batch and the rest in the next" (claim limits); the lease path is W "puts a document back in the queue when a run died after claiming it". Two workers at once is **not** tested |
| 11 | A document stuck without anyone knowing | 24-hour (SEV-3) and 48-hour (SEV-2) alerts before BIR's 3-day limit; alerts once per document, resolved when the queue clears; cancelled documents not counted | W "raises a SEV-3 after 24 hours…", "does not count a cancelled invoice that never went out" |
| 12 | BIR down and nobody told; or a stopped worker showing green | Online / Offline / Degraded from a sign-in every 60 seconds; Offline after 2 minutes without one; the screen shows Offline if the worker has not written for 3 minutes | W "shows Online after a good sign-in, Degraded…, Offline after two minutes…", API "shows not set up, then what the worker wrote, and offline when it has stopped" |
| 13 | Sending with a wrong clock (BIR refuses, or timestamps are wrong) | SNTP check before sending; paused above 8 minutes with an alert; an unreachable time server does not stop sending (BIR's check stays) | W "pauses sending when the clock is far off, and carries on when it cannot be checked" |
| 14 | Hammering BIR's portal | One call per 10 seconds per company on the certification portal, shared by the three jobs; an E19 is a retry | W "spaces calls to the certification portal by 10 seconds…". Against the real portal: not run |
| 15 | A permanent failure retried forever | Retry waits 1, 5, 15, 60 minutes then hourly only for causes that can clear (network, BIR error, throttle); a refusal that needs a person goes to needs action with an alert, an audit record and the failed webhook | W "waits 1, 5, 15, then 60 minutes…", "stops and asks for a person when BIR rejects the document for good", "treats a wrong signature as something to fix, not a bad document" |
| 16 | Sending stopped silently by a missing setting | The documents stay pending and **one** alert says why (no credential, no certificate number, expired credential, no address); sending resumes when fixed and the alert resolves | W "holds documents, and sends nothing, without a credential" |
| 17 | Retry used to push through something that should not go | Retry only from needs action, only for the document's company, never a cancelled document, audited with who and when | API "retries a document that needs action, once, and records who did it", "will not retry another company's document" |
| 18 | One company seeing another's alerts, status or documents | Every new table is company-scoped; the list and retry queries run through the company-filtered client | API (`transmissions`, `retry`, `acknowledge`, credentials of another company), X, R |
| 19 | Records of what was sent altered or deleted | Insert-only apart from the columns that carry the result; a result is written once; triggers refuse changes for the schema owner too | W "cannot be deleted, and their locked columns cannot be changed", "a result is written once…" |
| 20 | A debit memo or an oversized document sent in a wrong form | BIR's JSON v2.1 has no debit memo and takes 1 to 1,000 lines: both are refused before sending and go to needs action | Not tested separately (the checks are in `documents.ts` and `sender.ts`) |

## Residual risks and follow-ups

- **Never run against BIR.** Field names (A-19), correction codes (A-18) and the per-class split (A-20) are assumptions. A wrong one makes BIR refuse documents (needs action, alerts) rather than send wrong data, but certification will find them.
- **A real BIR reply or rule may differ from the fake:** the order of fault codes, what E19 counts, the callback, IP whitelisting for live (the client's firewall or our egress address must be one of at most four BIR knows).
- **The access of the key in memory.** Keys are decrypted in the worker's memory and kept for the life of the process in the client objects (one per company and credential version). A memory dump of the worker would show them. A separate signing process or hardware module is not built.
- **No second approval for BIR key changes or environment switching,** only the step-up of one client administrator. A stolen administrator login with the authenticator could replace the keys.
- **Environment switching is blocked while any document is not registered.** A document that needs action blocks it until someone retries or resolves it; there is no "abandon" action.
- **A batch BIR keeps "processing" for 72 hours** raises one alert. A person can then press "Send again" (`POST /api/transmissions/:id/retry`), which abandons the old batch (result `ABANDONED`) and queues the documents again; BIR's duplicate answer (SYN003) is then treated as already registered. A younger batch is refused with 409. Tested in `apps/api/src/bir.db.test.ts`.
- **Certificate expiry and backup failures** are raised as alerts by the worker (`cert-check` daily, `backup-check` hourly). A Mode A client sees these server alerts (company empty) in its own alerts list; a Mode B company sees only its own.
- **Two workers at once** are meant to be safe (row locks, unique keys) but that is not tested; run one worker per installation.
- **Health constants** (30 minutes waiting, any failed document) are guesses until volumes are known.
- **The branch is local only.** It must not be pushed until the repository is private, because it holds BIR-specific code.
