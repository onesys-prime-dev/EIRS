# D-15. Keep a fake BIR server

**Status:** Accepted by the user, 16 December 2026.

## Context

BIR's certification sandbox allows one call per 10 seconds and cannot simulate failures; real credentials must never be on developer PCs.

## Decision

`apps/fake-bir` copies BIR's EIS API for developer PCs, CI and staging, with switches for reject, time-out and lost-reply cases. Its guesses are listed in `docs/fake-bir-assumptions.md` and checked against BIR's files (S0.10). Real certification tests run from staging (Step 6).

## Consequences

The fake server holds BIR protocol details, so it is pushed only once the repository is private.
