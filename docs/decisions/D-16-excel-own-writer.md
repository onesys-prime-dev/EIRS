# D-16. Excel files: our own small writer, not ExcelJS

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

Reports must download as Excel (module 10). The design named ExcelJS. On 16 December 2026, ExcelJS 4.4.0 (its latest version) brought in packages with 2 high and 6 moderate advisories, among them `unzipper` (writes outside the target folder), which would fail the dependency check in CI.

## Decision

Write the workbook in `packages/documents/src/xlsx.ts`: a zip of five XML files, using Node's own `zlib`. It writes text and numbers only, never a formula.

## Consequences

No new dependency. We maintain about 200 lines; the output is checked by tests and was opened in Excel. It cannot read workbooks: the sales-file upload (Step 7) needs its own decision on reading `.xlsx`.
