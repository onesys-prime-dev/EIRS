# Threat model: Step 4 (credit memos, replacements, sales)

What Step 4 adds: credit memos with their own numbering, replacement e-invoices for manual outage invoices, invoices that add charges to earlier ones, and the sales views. Method and codes as in [system.md](system.md). Version 1, 16 December 2026.

## Assets added

| Asset | Where |
|---|---|
| Credit memos and their lines, which reduce declared sales | `memos`, `memo_items` |
| The link between a manual booklet invoice and its e-invoice | `invoices.replaces_manual_invoice_no` |
| Sales totals | Computed from invoices and memos |

## Entry points

`/api/invoices/:id/memos[/preview]`, `/api/memos`, `/api/replacements`, `/api/sales`.

## Threats and controls

Tests are in `apps/api/src/memos.db.test.ts` unless named.

| # | Threat | Control | Test |
|---|---|---|---|
| 1 | Crediting more than was sold, to take money out or understate sales | Amounts are shares of what is left of each line; the invoice row is locked | "never more than is left", "two at once …", `credit.test.ts` |
| 2 | A cashier issuing credits against their own sales | `memo.issue` and `invoice.cancel` are for the client admin and accountant only | "cashiers cannot issue or cancel them" |
| 3 | Editing or deleting a memo | Insert-only grants and triggers; fingerprint | "are locked records …" |
| 4 | Removing a sale by cancelling an invoice that has memos, leaving credits without a sale | Cancel is refused while a memo stands | "block cancelling the invoice …" |
| 5 | Another company's invoice named in a memo, an addition or a replacement | Company filter and composite foreign keys; "not found" | "stay inside their company …", "a new invoice can add charges …" |
| 6 | Back-dating sales through the replacement screen | Own permission; the date cannot be in the future; audited as `invoice.replace_manual`; printed on the invoice; reconciliation list | "replacements …" |
| 7 | Entering one manual invoice twice to inflate or confuse the books | A generated column allows one standing replacement per branch and number | "replaced only once …" |
| 8 | Sales totals leaking across companies through raw SQL | Every raw query names `company_id`; results tested with two companies | "show another company nothing …" |
| 9 | A reprint passed off as the original memo | Same first-download and REPRINT rules as invoices | "later copies are marked" |

## Residual risks and follow-ups

- **Replacements can be dated far in the past.** Only the future is refused. An accountant could enter a long-past date to apply old rates. Accounting to set a limit; BIR's rule on how soon outage invoices must be replaced is still to confirm.
- One person can issue a credit memo without a second approval. A limit or approval step is for Accounting and the client to decide.
- The raw sales queries are not covered by the automatic company filter. A new raw query must add `company_id` by hand; code review is the control.
- Debit memos are not built until BIR confirms document type 02.
