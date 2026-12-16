# Threat model: Step 2 (master data and tax)

What Step 2 adds: customers with TINs, products, VAT rates, discount rules with approval, the tax engine and its preview. Method and codes as in [system.md](system.md). Version 1, 16 December 2026.

## Assets added

| Asset | Where |
|---|---|
| Buyer TINs (encrypted, with a blind index), names, addresses, emails | `customers` |
| Prices, tax types and discount eligibility | `products` |
| VAT rates and discount rules, with who approved them | `tax_rates`, `discount_rules` |

## Entry points

`/api/customers`, `/api/products`, `/api/tax/*`. All need a session, a company and a permission.

## Threats and controls

| # | Threat | Control | Test |
|---|---|---|---|
| 1 | Reading TINs from a database dump or backup | AES-256-GCM bound to company, table, column and row; the key is not in the database | `api.db.test.ts` "stores the TIN encrypted" |
| 2 | Matching the same buyer across companies from the index | The company ID is inside the blind-index input | Review |
| 3 | TINs in logs, URLs or the audit trail | Search is a POST; the audit view shows `[encrypted]`; lists show only the last digits | "stores the TIN encrypted" |
| 4 | Reading or using another company's customers, products or rules | Company filter on every query; shared system rows are readable but never writable | `master.db.test.ts`, "keeps customers and products inside their company" |
| 5 | Changing a rate or rule to alter past sales | New rates and rules start today or later; rates are insert-only; only the approval fields of a rule can change; grants and triggers | `master.db.test.ts`, "new VAT rates only from today on" |
| 6 | A discount given without a checked rule | System rules are inactive; a company approves its own copy; the approver is recorded and audited | "applies a discount only after the company approves the rule" |
| 7 | Cashier changes tax settings | `tax.manage` is for the client admin and accountant only | route × role matrix |
| 8 | Wrong tax from floating point or rounding | Exact decimals; lint bans float parsing on money; data-file cases and property tests | `compute.test.ts` |
| 9 | Oversized input to the preview | At most 1000 lines, 100 claims, 500 diners; 256 KB body limit | Input checks in `compute.test.ts` |

## Residual risks and follow-ups

- The tax cases are not yet signed by Accounting (Gate 2), and questions T-1 to T-3 and T-7 to T-9 are open (system-design §6.4).
- One person with `tax.manage` can add a rule and approve it. A two-person rule would need a second approver on every company; Accounting to decide.
- A backdated rule approved later applies to drafts dated in its range. Issued documents keep their stored amounts (Step 3).
- Customer names and addresses are not encrypted (needed for search and printing); access is by permission and company.
- A blind index of a 9-digit TIN can be brute-forced by someone who has both the database and the index key; the key is kept outside the database.
- ID details for SC, PWD, solo parent and athlete claims arrive with the claim tables (Step 3), encrypted.
