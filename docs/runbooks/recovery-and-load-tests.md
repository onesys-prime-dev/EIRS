# Recovery and load test plan (Step 9)

For: operations and the Technical Officer. Execution-plan S9.3; security-baseline BK-4. **Prepared, not run.** The targets are RTO 4 hours and RPO 15 minutes. They count as met only when measured here.

## 1. Full recovery test (twice a year, and once before Mode B opens)

Setup: a new, empty server of the production size. Production's backups, copied to it. Two backup officers present with their private keys. A stopwatch and a log.

| # | Step | Start | End | Notes |
| --- | --- | --- | --- | --- |
| 0 | Declare the "disaster": note the time of the last invoice issued on the old system (T0) | | | |
| 1 | New server ready, Docker and settings in place | | | |
| 2 | Secrets put back from the secure store (not from backups) | | | |
| 3 | Database users created; empty schema | | | |
| 4 | Restore from the last full backup and change logs (`restore`) | | | |
| 5 | `problems` empty in the restore report (audit chains verify, number series complete) | | | |
| 6 | Documents folder restored; sample of 20 PDFs byte-compared | | | |
| 7 | Grants applied, `audit-verify` run, API and worker started | | | |
| 8 | A user signs in; the last invoice found; a new invoice issued | | | |
| 9 | Number series moved forward past any gap; last serial compared with the last printed invoice | | | |

Results to write down: **RTO** = time from step 0 to step 8. **RPO** = T0 minus the time of the last change recovered. Both with the date, who did it, and what went wrong. If a target is missed, find why, fix it, and run the test again.

Also: a **monthly sample restore** into a spare schema (steps 4–5 only), by a person other than the one who set the backups up.

## 2. Failover test

Stop the database server (or the application server) at an agreed time while a script issues one test invoice every 10 seconds on the test company. Record: time to notice, time to recover, invoices lost or doubled (there must be none doubled), and what the clients would have seen.

## 3. Load test (BIR stage 7)

Before the test, write down the expected peak: invoices per hour across all clients, concurrent users, API calls per second, and the largest single upload (the 5,000-row file limit). The number comes from the sales plan; it is **not set in this repository**.

| Test | What | Pass |
| --- | --- | --- |
| Peak issue rate | The client API issues invoices at the expected peak, then at 3× | No errors other than limits; issue time p95 under 2 s; no number gaps or duplicates; no deadlocks beyond those retried |
| Series contention | 1,000 parallel issues on one series (done on a laptop in Step 3) repeated on the real server | Same result as Step 3: each number once |
| Mixed use | Screens, reports and uploads while issuing at peak | Screens under 3 s p95 |
| Sending queue | Transmit at the rate BIR's certification environment allows (one call per 10 s there), with the queue backing up and draining | Queue empties; nothing lost or sent twice |
| Soak | Peak load for 4 hours | Memory and connections flat |

Use made-up data only. Tools: a small script in Node (the repository already issues through the client API), or k6 if it is approved in `dependencies.md` first. Record the machine size, the numbers, and graphs.
