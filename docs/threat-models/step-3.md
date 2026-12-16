# Threat model: Step 3 (invoicing)

What Step 3 adds: drafts, issuing with serial numbers, locked invoice records, cancellation, invoice PDFs, emailing them, and the screens for all of it. Method and codes as in [system.md](system.md). Version 1, 16 December 2026.

## Assets added

| Asset | Where |
|---|---|
| Issued invoices, lines, discount claims, cancellations | `invoices` and child tables, `cancellations` |
| Holder names, ID numbers and children's names (sensitive personal information) | `invoice_draft_claims`, `invoice_discount_claims` (encrypted) |
| The record of what goes to BIR | `eis_documents` |
| Invoice PDFs, which carry buyer and holder details in clear | Files under `DOCUMENT_DIR`, `document_files` |

## Entry points

`/api/drafts`, `/api/invoices` and their sub-routes; outgoing email. All need a session, a company and a permission; changes need the CSRF header.

## Threats and controls

Tests are in `apps/api/src/invoicing.db.test.ts` unless named.

| # | Threat | Control | Test |
|---|---|---|---|
| 1 | Editing or deleting an issued invoice, by a bug or with database access | No UPDATE or DELETE grant beyond the status columns; triggers that also stop the schema owner and compare byte for byte | The lock tests |
| 2 | A change made by someone who can drop the triggers | SHA-256 fingerprint over every locked column, checked before the record is shown or printed; mismatch is a SEV1 log | "the fingerprint matches … and detects any change" |
| 3 | Skipped or repeated serial numbers under load or after a failure | Series row locked in the issue transaction; unique key on the number; a refused issue rolls the number back | "1,000 parallel issues …", "refuses a total … without using a number" |
| 4 | The same draft issued twice (double click, two tabs) | The draft row is locked and must still be a draft | "takes the next number …" |
| 5 | Totals altered in the browser | The server computes every amount; the total the user saw only causes a refusal when it differs | "refuses a total the user did not see" |
| 6 | A special discount on an item that does not qualify, or typed in to get one | Eligibility comes from the product; typed lines never qualify; a claim that gives nothing is refused | "refuses a discount that cannot apply …" |
| 7 | Holder details read from the database, the audit trail or the browser cache | Encrypted per row; audit holds only the category; screens show the last 4 digits; responses are `no-store`; drafts are not cached | "keeps discount holder details encrypted …" |
| 8 | Another company's records read, printed or cancelled by ID | Company filter, composite foreign keys, "not found" for other companies | "another company cannot see …" |
| 9 | A branch cashier working in another branch | Branch limit applied to every draft and invoice query | "a cashier tied to a branch …" |
| 10 | Cancelling to hide a sale after BIR has it, or cancelling without trace | `invoice.cancel` only; reason required; number kept; refused once an e-document left `pending` | "needs a reason …", "is refused once BIR has a document" |
| 11 | Passing off a copy as the original | The first download is recorded under a row lock; later copies say REPRINT; cancelled ones say CANCELLED | "stores the original …" |
| 12 | A PDF guessed or fetched from the web server, or a path built from user input | Kept under `DOCUMENT_DIR`, which no web server serves (on a developer PC it is `var/documents`, inside the repo folder that `.htaccess` blocks); the path is made of IDs only; served only through an authorised request; SHA-256 checked on read | "stores the original outside the web root …" (uses a temporary folder) |
| 13 | Text in an invoice acting as markup or a command | The PDF draws plain text; React escapes on screen; the email body is fixed text with the serial number | `invoice-pdf.test.ts`; review |

## Residual risks and follow-ups

- **Email goes to any address the user types.** Anyone with `document.download` can send an invoice out. Each send is audited with the address (which therefore stays in the audit trail). Restricting to the customer's saved address, or a sending limit, is open: product owner to decide.
- **Email always attaches the original**, not a copy marked REPRINT, however often it is sent. Accounting to confirm this is acceptable.
- PDFs on disk are not encrypted by the application. Disk encryption and file permissions on the server cover them (Steps 8, 9), and they must be in the backups: a later layout change cannot redraw them byte for byte.
- A database administrator with full rights could change a record and recompute its fingerprint, which needs no key. The audit trail records the fingerprint at issue, under the hash chain and signed anchors, so comparing the two would expose it; that comparison is not automated yet.
- Sending to BIR is not built. The Step 6 dispatcher must lock the invoice row and skip cancelled invoices (system-design §8.2).
- Discarded drafts keep their encrypted holder details until the 90-day clean-up, which is not built yet (Step 8).
- The screens were clicked through once in a headless browser on 16 December 2026. There is no automated browser test yet (planned with Step 5).
