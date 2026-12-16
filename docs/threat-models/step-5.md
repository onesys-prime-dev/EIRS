# Threat model: Step 5 (reports and dashboard)

What Step 5 adds: the reports of module 10 as screens, PDF and Excel files, and the dashboard. Method and codes as in [system.md](system.md). Version 1, 16 December 2026.

## Assets added

| Asset | Where |
|---|---|
| Lists that bring many people's names and ID numbers together (SC, PWD, Solo Parent, athletes) | Report screens and downloaded files |
| Whole-company sales figures, the audit trail and the user list in files | Downloaded files |

## Entry points

`/api/reports`, `/api/reports/:report[/file]`, `/api/dashboard`.

## Threats and controls

Tests are in `apps/api/src/reports.db.test.ts` unless named.

| # | Threat | Control | Test |
|---|---|---|---|
| 1 | A cashier pulling the discount lists or sales figures | `report.view` / `report.export`; audit trail and user access need their own permission too; the dashboard fills each part by permission | "are limited to the roles …", "gives a cashier only their part …" |
| 2 | Another company's rows in a report | Company filter on every query; raw queries name `company_id`; a foreign branch ID is "not found" | "never show another company anything", "… another company nothing" |
| 3 | Taking data out unnoticed | Every screen view and file is audited with who, which report, which period and the file's SHA-256 | "come as PDF, and every export is audited …" |
| 4 | Personal data copied into the audit trail or logs | The audit record holds the report's name and row count, never its rows | same |
| 5 | A buyer name that runs as a formula when the file is opened | Cells are stored as text or numbers, never formulas; risky starts are prefixed with `'` | "neutralise text …", `packages/documents/src/report.test.ts` |
| 6 | A very large request stalling the server | Period limits and row limits per format | "refuse a missing or too long period" |
| 7 | A report that disagrees with the Sales screen | Both count through `sales/summary.ts` | "sales summary agrees …" |

## Residual risks and follow-ups

- **Downloaded files leave our control.** They hold sensitive personal information unencrypted on the user's computer. The client's policy and privacy notice must cover this; consider asking for a fresh sign-in before the discount reports.
- Reports are made while the request waits. Many large ones at once would slow the server; rate limits come in Step 7.
- The column layouts are our own templates until Accounting confirms what BIR prescribes (Gate 5 is **not** passed: no report is signed off).
