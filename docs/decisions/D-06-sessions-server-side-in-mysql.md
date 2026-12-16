# D-06. Sessions: server-side in MySQL

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

Users must be able to log out everywhere at once, and stolen tokens must be revocable at once.

## Decision

A 256-bit random session ID in a `__Host-` cookie (HttpOnly, Secure, SameSite=Strict). Only its SHA-256 is stored in `sessions`. Idle time-out 15 minutes, absolute 8 hours (SEC-AU-5). No tokens in browser storage.

## Consequences

One database read per request (indexed by primary key). Revocation is immediate.
