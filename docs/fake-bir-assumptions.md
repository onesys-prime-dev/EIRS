# Fake BIR server: assumptions to check

`apps/fake-bir` copies BIR's EIS API so the system can be built and tested without BIR (execution-plan S0.9). It follows BIR's API Development Guide v2.3 and JSON File Format v2.1 as far as the [research](research/compliance-verification-2026-12-16.md) could confirm them. Everything else is a guess, listed here.

**When BIR's files are saved to `docs/bir/` (S0.10, after the repo is private), check each row, fix the fake server and the adapter together, and mark the row.** The real BIR always wins over this list.

## Confirmed and built as confirmed

| Topic | What the fake server does | Source |
|---|---|---|
| Headers | `accreditationId` (EIS Cert Number), `applicationId`, `datetime` (yyyyMMddHHmmss, Philippine time), `authorization`; `authToken` after login | Guide v2.3 §7.1.2.1, §7.2.2.1 |
| Request signature | HMAC-SHA256 keyed with the application key (login) or the session key (all other calls) | Guide v2.3 §6.6 |
| Login | Client sends userId, password and a random 32-character `authKey`, RSA-encrypted with BIR's public key; gets `authToken`, `sessionKey`, `tokenExpiry`, AES-encrypted with the `authKey` | Guide v2.3 §3.2, §7.1 |
| Token life | 6 hours; then E03 | Guide v2.3 §2 |
| Document signature | Compact JWS, RS256 (RSA PKCS#1 v1.5 + SHA-256), taxpayer's key | Guide v2.3 §6.3–6.4 |
| Batch encryption | AES-256-CBC, PKCS5 padding, IV = first 16 characters of the key | Guide v2.3 §6.5.4–6.5.5 sample code |
| Limits | 1–100 documents per submission (else E22), 1–1,000 lines per document (else SYN004) | Guide v2.3 §2, §7.2; JSON v2.1 |
| Sandbox throttle | One call per 10 seconds per application, else E19 | Guide v2.3 error table |
| Clock window | `datetime` more than 10 minutes off → E05 (the error table says 15; the newer guide says 10) | Guide v2.3; error table v1.1 |
| IDs | `submitId` = `<EIS Cert Number>-<YYYYMMDD>-<12 hex>`; `ackId` like `BIR-20210325154527-E8QN3`; `EisUniqueId` = YYYYMMDD + EIS Cert Number + 8 `[A-Z0-9]` | Guide v2.3 §5, §7.2, §8.2.1.1 |
| Results | Submit gives an acknowledgement; final results by inquiry (process status 01 done, 02 in processing, 03 unable; FRS001, FRS002) or by callback (HTTP PUT to `/api/{version}/receive_invoice_result`) | Guide v2.3 §7.3, §7.4 |
| Result codes | SUC001, SYN002–004, ERR001–007, ERR011, ERR014 with the meanings in the guide | Guide v2.3 §7.3.3.7.3 |
| No cancel service | None offered; corrections are new documents with `CorrYN`, `CorrectionCd`, `PrevUniqueId` | Guide v2.3 §2; JSON v2.1 |

## Assumptions

| # | Assumption | Why it was needed | Check in |
|---|---|---|---|
| A-1 | Paths: `POST /api/{version}/authentication`, `POST /api/{version}/invoices`, `GET /api/{version}/invoices/{submitId}/result`. `{version}` is optional | Only the issuance path is confirmed; the guide's example has no version | Guide v2.3 §7.1–7.3 |
| A-2 | The RSA-encrypted login data is JSON `{"userId","password","authKey"}` with PKCS#1 v1.5 padding (Java's default for `"RSA"`); body `{"data": <base64>, "forceRefreshToken": false}` | The body shape comes from a third-party client; the inner fields are a guess | Guide v2.3 §7.1; sample code zip |
| A-3 | Success replies are HTTP 200 `{"data": <AES base64>}` for all three calls. Errors are HTTP 4xx/5xx `{"errorCode": "E..", "errorMessage": ".."}` | Envelope not in the research | Guide v2.3 §7.1.3 |
| A-4 | Submit body `{"submitId", "eisKeyId", "data"}`; the JWS strings are joined with `,` before encryption; the JWS header is `{"kid": <eisKeyId>, "alg": "RS256"}` | E12 "Invalid eisKeyId" implies the field; the join and header come from a third-party client | Guide v2.3 §7.2.2.2 |
| A-5 | E-document field names: `EisUniqueId`, `DocType`, `CompInvoiceId`, `CorrYN`, `CorrectionCd`, `PrevUniqueId`, `ItemList` (confirmed names) plus **guessed** `TransClass`, `IssueDtm` (`YYYY-MM-DD HH:mm:ss`, Philippine time), `SellerTin`, `SellerBranchCd`, `TaxType` (`V`/`Z`/`E`), `TotalSales`, `VatAmt` | The full JSON v2.1 field list was not extracted | JSON v2.1, CAS sheet |
| A-6 | Debit memo (DocType 02) refused with ERR011 unless turned on | JSON v2.1 drops it; guide v2.3 still lists it | Ask BIR (execution-plan 1.3) |
| A-7 | A second login while the token is valid returns the same token and session key, unless `forceRefreshToken` is true | Guide says "no need to call this API again unless it expires" | Guide v2.3 §7.1 |
| A-8 | The callback is signed like a request (HMAC with the session key) and its body is `{"data": <AES with the session key>}` holding the same content as the inquiry result. The fake server calls `/api/v1/...` | Callback security not in the research | Guide v2.3 §7.4 |
| A-9 | Request body limit 20 MB (413 + E11 above it) | BIR states no limit | Sandbox test |
| A-10 | The throttle counts every call that passes the header checks, login included, per application | Guide says "one sandbox API call per 10 seconds" | Sandbox test |
| A-11 | Inquiry on a well-formed but unknown `submitId` answers process status 03 with FRS001; a malformed one gives E15 | Both codes exist | Guide v2.3 §7.3 |
| A-12 | When a document has several faults, the fake server reports the first in this order: SYN004, ERR011, ERR014, ERR005, ERR001, ERR002, ERR006, ERR004, ERR007 / SYN003 | BIR's order unknown | Sandbox test |
| A-13 | ERR002 also fires when the issue time is after BIR's receive time; the date in the ID is compared with the Philippine date of `IssueDtm` | Guide wording | Guide v2.3 §7.3.3.7.3 |
| A-14 | `PrevUniqueId` placeholder for an original not managed in the system is 24 zeros | The JSON workbook shows 25 zeros but calls it 24 digits | Ask BIR |
| A-15 | Credit memos carry negative amounts; sales and VAT must have the same sign (ERR004) | Third-party client | JSON v2.1 correction scenarios |
| A-16 | `tokenExpiry` is yyyyMMddHHmmss, Philippine time | Not in the research | Guide v2.3 §7.1 |
| A-17 | Only normal documents (`CorrYN = N`) count for the SYN003 duplicate check | Guide: "already registered as a normal e-invoice" | Guide v2.3 |
| A-18 | The adapter sends correction code `01` for a return, `02` for a price adjustment and `09` for an error (`CORRECTION_CODE` in `packages/bir-adapter/src/payload.ts`) | The meanings of BIR's correction codes are not in the research | JSON v2.1 workbook; ask BIR |
| A-19 | The JSON field names the adapter uses for the buyer (name, TIN, branch) and for each line (description, unit, quantity, price, amount, VAT, tax code) | Taken from the field list as reported, not from the workbook itself | JSON v2.1 workbook (`docs/bir/`, saved once the repository is private) |
| A-21 | Our answer to a callback is HTTP 200 `{"status":"received"}`; a refusal is 401 with our usual error body. The fake server ignores the answer (E31 exists, so BIR may check it) | Callback response not in the research | Guide v2.3 §7.4 |
| A-22 | The callback carries the same headers as a request (`accreditationId`, `applicationId`, `datetime`, `authorization`), and we find the company by those two IDs. The URL given to BIR is the server's address plus `/api/v1/receive_invoice_result`, registered in BIR's portal by a person | How BIR learns our address is not in the research | Guide v2.3 §7.4; portal |
| A-20 | The adapter sends one e-document per transaction class, with only that class's lines; the amounts are the class's sales, VAT and total | Plan and EIS unique ID rules (one e-document per class) | Certification test cases |

## What Step 6 did with this list

S6.1 (checking every assumption against BIR's official files) is **not done**: the real BIR files are not in the repository, which is public until the repository is made private (decision 2026-12-16). The adapter was built to this list. Before the certification run, save BIR's files in `docs/bir/` and go through every row; a changed row is a change here, in the fake and in the adapter.

## Not modelled yet

E06 and E13 (key expiry), E07 (IP allowlist, production only), E08 (locked sandbox), E16, E17, E18, E31, ERR003, ERR012, ERR013, ERR015 (RBE checks), classification-code checks behind ERR005 beyond the tax type, and production's behaviour generally. Add them when BIR's files show how they are triggered.

## Using it

- Start: `pnpm --filter @eirs/fake-bir dev` (port 4000, loopback only). It refuses to start when `NODE_ENV=production`.
- It reads the same `BIR_*` settings as the app, so the app's development credentials work against it. On first start it makes BIR's key pair in `keys/` (ignored by git) and writes the public key to `BIR_PUBLIC_KEY_FILE`.
- Control API for tests and developers:

| Call | Effect |
|---|---|
| `GET /__control/state` | Mode, settings, submissions and results, callbacks sent |
| `POST /__control/mode {"kind", "target"?, "rejectCode"?, "times"?}` | `kind`: `accept`, `reject` (every document gets `rejectCode`), `timeout` (never answers), `lose-reply` (stores and processes, then drops the connection), `error` (E99). `target`: `all`, `auth`, `invoices`, `inquiry`. `times`: affect only the next N matching calls |
| `POST /__control/settings {"sandboxIntervalMs"?, "autoProcessMs"?, "clockOffsetMs"?}` | Throttle (0 = off); registration delay (`null` = only on `/process`); shift BIR's clock |
| `POST /__control/process` | Run "next business day" registration for every submission still in processing |
| `POST /__control/tins {"tin"}` | Register a seller TIN (others get ERR001) |
| `POST /__control/apps/{applicationId}/callback {"url"}` | Turn the callback on (or off with `null`) |
| `GET /__control/public-key` | BIR's public key (PEM) |
| `POST /__control/reset` | Clear sessions, submissions, registrations and mode |
| A-23 | One invoice line can fall into two classes (a Senior Citizen, PWD or Solo Parent discount makes part of a VATable item VAT-exempt). It is then listed in both e-documents, each with its own share as `Amount` and `VatAmt`, the class's `TaxType`, and the whole line's `Qty` and `UnitPrice`, so `Qty × UnitPrice` need not equal `Amount` | JSON v2.1 has one `TransClass` per e-document; how to show a split line is not in the research | Certification test cases for discounted sales |
