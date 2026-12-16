# D-10. Time: store UTC, show and send Asia/Manila

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

D7 said "store Philippine time"; `.env.example` set `TZ=UTC` (finding F5). BIR rejects calls whose clock is more than 10 minutes off.

## Decision

Store `DATETIME(3)` in UTC; compute business dates and print in Asia/Manila (UTC+8, no daylight saving); BIR headers use Philippine time `yyyyMMddHHmmss`. All servers run NTP; the worker refuses to send to BIR if its clock check fails.

## Consequences

Update specifications 9.5 from "PHT" to "stored UTC, shown PHT".
