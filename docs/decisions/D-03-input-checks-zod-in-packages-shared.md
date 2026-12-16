# D-03. Input checks: zod in packages/shared

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

Screens and API must apply the same rules, and the server must never trust the screen.

## Decision

zod schemas in `packages/shared`, used by the web forms and by the API's validation pipe. Schemas are strict: unknown fields are rejected (SEC-IN-1). Money and quantities travel as strings and are parsed into `Money` / decimal values.

## Consequences

One schema change updates both sides. The API is still the authority: the web copy is for user feedback only.
