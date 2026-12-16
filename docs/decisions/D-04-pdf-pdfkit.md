# D-04. PDF: PDFKit

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

Invoices and memos must be printed as PDF with fixed layouts (Annex A items 12 and 13).

## Decision

PDFKit draws documents directly; no headless browser on the server.

## Consequences

Removes the HTML-injection and server-side request risks of rendering HTML in Chromium, and uses far less memory. Layouts are code in `packages/documents` with snapshot tests.
