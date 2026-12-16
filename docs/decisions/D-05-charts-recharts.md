# D-05. Charts: Recharts

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

The dashboard needs simple charts.

## Decision

Recharts in `apps/web`.

## Consequences

No security effect. Charts read data the user may already see.

**Step 5 note (16 December 2026):** the dashboard's one chart (net sales for 14 days) is plain HTML, so Recharts has not been added. Add it when a chart needs more than columns.
