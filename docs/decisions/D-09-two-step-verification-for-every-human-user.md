# D-09. Two-step verification for every human user

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

The plan required it for admins only. Cashiers and accountants issue legal documents and see personal data.

## Decision

TOTP (RFC 6238) for every user at first login, 10 hashed single-use recovery codes, re-check before sensitive actions (SEC-AU-3). Passkeys (WebAuthn) offered from Step 7, because NIST AAL2 asks for a phishing-resistant option.

## Consequences

ASVS 5.0 Level 2 (6.3.3) is met. Shared POS terminals need a workable flow; tracked as an open question in the security baseline.
