# D-13. Mode A packaging: signed Docker images

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

Clients run the system on their own servers. Shared default secrets between clients would let one leak expose all.

## Decision

Signed Docker images and an installer that creates every secret on the client's server (SEC-MA-1 to MA-4).

## Consequences

Image signing: GitHub attestations, with a cosign key as fallback if attestations need a paid plan for private repositories (SEC-SC-6).
