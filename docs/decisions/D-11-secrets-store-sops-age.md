# D-11. Secrets store: SOPS + age

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

Staging and production need secrets that are never in Git in plain text and whose changes are reviewed.

## Decision

SOPS-encrypted files with age keys in a separate private ops repository; decrypted only on the server into files readable only by the service user (0600). The age private key is held offline by two officers (SEC-KM-1).

## Consequences

No paid service needed. Developer PCs use `.env` and `keys/` (ignored by Git) with made-up values only.
