# D-07. Client API sign-in: API keys

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

POS and accounting systems need a simple, reliable way to send sales.

## Decision

One API key per company and branch, format `eirs_live_<keyId>_<secret>` or `eirs_test_…`; only an HMAC of the secret is stored; optional IP allowlist; allowed actions per key (SEC-API-1). OAuth can come in `/v2`.

## Consequences

Keys rotate every 90 days (SEC-KM-4). Test keys belong to sandbox companies and never reach BIR (SEC-API-4).
