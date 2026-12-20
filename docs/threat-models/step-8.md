# Threat model: Step 8 (full export, licensing, backups, Mode A packaging, support)

What Step 8 adds: the way a client takes all its data out, the licence check, copies of the data that live outside the database, and the way our software reaches a client's server. Method and codes as in [system.md](system.md). Version 1, 17 December 2026.

**What was tested and what was not.** The data export, licensing and backup parts have automated tests (named below). The Docker images, the compose file, Nginx and MySQL settings, the installer's start-up, the update and the roll-back were **first run on 2026-12-20** on Docker Desktop (see "Checked on Docker"). Still **never run**: the signature checks with the real cosign, the release workflow, and a real server. A row marked **P** is planned, not done.

## Assets added

| Asset | Where |
|---|---|
| The whole of a client's data, in one file | The export package, encrypted where kept (`export_jobs`, document folder) |
| Backups: dumps, change logs, documents | `BACKUP_DIR`, encrypted to the officers' public keys |
| The backup officers' private keys | Offline, with the officers; never on the server |
| Our licence signing key | Our side only; never in a release or on a client server |
| The licence file and installation ID | Client server; the file is signed, not secret |
| All secrets of an installation | `/opt/eirs/env`, `/opt/eirs/secrets`, root only |
| The images and the signed list of them | `ghcr.io`, release assets |

## Entry points

`/api/exports*`, `/api/license`, the licence server (our side: `POST /renew` only), the `backup` and `tools` containers (by hand, on the server), `install.sh`, `update.sh`, the release workflow, and our remote support access.

## Threats and controls

Tests: **E** = `apps/api/src/exports.db.test.ts`, **L** = `apps/api/src/license.db.test.ts`, **LC** = `packages/crypto/src/license.test.ts`, **LS** = `apps/license-server/src/server.test.ts`, **LK** = `apps/worker/src/license-check.db.test.ts`, **B** = `apps/backup/src/backup.db.test.ts`, **BC** = `apps/worker/src/backup-check.db.test.ts`.

| # | Threat | Control | Test |
|---|---|---|---|
| 1 | Someone other than the client administrator takes all the data | Export needs the client-admin right and a fresh step-up; the download link is for that company only and ends after 7 days | E "is for the client admin, with step-up", "belongs to its company only" |
| 2 | The export package read from the disk | Encrypted where kept; the stored file's checksum is checked before download | E "is encrypted where it is kept", "refuses a stored file that was changed" |
| 3 | The export leaks another company's data or secrets | Built from the company's own rows only; every table is covered or has a written reason; no keys, hashes or secrets | E "covers every company table, or says why not", "holds nobody else's data and no secrets" |
| 4 | A client cannot leave if licence lapses | Export and viewing work while the company is read-only | E "still works when the company is read-only", L "a lapse stops new documents and changes, and nothing else" |
| 5 | A forged or edited licence file | Ed25519 signature checked offline; bound to this installation; the public key is built into the image, so a client cannot change it | LC all, L "refuses a file we did not sign, a changed one and another installation's" |
| 6 | A licence copied to a second installation | Bound to the installation ID; the licence server answers one refusal for a copy | L (same), LS "gives one refusal for unknown, unpaid, cancelled and copied" |
| 7 | The licence check leaks business data to us | The online check sends the licence ID, version and installation ID only | LK "sends the licence ID, version and installation, and nothing else" |
| 8 | Our licence server down stops a client's work | 30 days' grace; no new grace for loading an old file again; none once the server has refused | L, LK "keeps the grace period when the server cannot be reached", "records a refusal, after which there is no grace" |
| 9 | A bad answer from a fake licence server | A renewed file is taken only if we signed it, for this licence and installation; https only | LK "takes a renewed file only if we signed it for this licence and installation" |
| 10 | Backups read by someone who breaks into the server | Encrypted with age to the officers' **public** keys; the private keys are not on the server | B "stores nothing readable", "cannot be read with another key, and notices a changed file" |
| 11 | Backups changed or deleted by someone on the server | Each backup has a checksum and a manifest; files are written once and never replaced by the backup program; **the off-server copy that cannot be deleted is the client's storage (duty, MA-6)** | B (checksums, write once). P: the immutable storage is checked at onboarding, not by software |
| 12 | A backup that cannot be restored | Restore is tested end to end: dump, replay of change logs, point-in-time stop, check of audit chains and number series. This found that every dump failed to load because of how triggers were stored; fixed by migration `20261216140000_restorable_triggers` | B "restores the dump, replays the changes, and finds the data whole", "can stop just before a moment, and never writes into a schema that has tables" |
| 13 | A restore overwriting live data | Restore refuses a schema that has tables | B (same) |
| 14 | Backups stop and nobody notices | Every run is recorded where the app can read but not write; the worker checks hourly (change logs no older than 15 minutes, dump and files within 26 hours) and writes an error event `backup_problem` to its log | B "records each run …", BC "reports a late change log and a failed run". P: alerting beyond the log (Step 9) |
| 15 | The backup user used for more than backups | `eirs_backup` has only read rights on the schema (select, triggers, locks), the server-wide rights a dump and a change-log copy need (reload, process, replication client and slave), and insert on `backup_runs`; it cannot change data | B (runs with it); `db:admin grants` |
| 16 | One client's leak exposing all (shared secrets) | The installer makes every secret on that server; two installs compared share none; nothing overwritten; a half-made set is refused | Checked without Docker, below |
| 17 | The database reached from the network | Not published to the host; on a network with no route out; TLS required; only the compose network's addresses may log in; the API and tools check the certificate (`VERIFY_IDENTITY`) | Run on Docker 2026-12-20: no published port; `back` is an internal network (a container on it cannot resolve or reach the internet); `require_secure_transport` is ON; accounts exist only for 172.29.0.%. The installer now stops if these settings are not in force (see "Checked on Docker", fault 3) |
| 18 | A container break-out or an attacker with code execution in one container | Non-root users; read-only file system; all capabilities dropped; no new privileges; no npm in the images; only needed secrets mounted into each container | Run on Docker 2026-12-20: all five containers non-root, read-only file system, all capabilities dropped, no-new-privileges, process limit. No break-out attempt was made |
| 19 | A tampered update (images or scripts) | The bundle and `images.env` are signed by this repository's release workflow (keyless, Sigstore); `update.sh` checks the bundle, the list, and each image **before** anything is changed; images used by digest only | Untested: needs cosign and a signed release. P: tampered-image test in the first release run |
| 20 | Vulnerable software in an image | Trivy (pinned image) fails the release on a fixable high or critical finding; SBOM attached; Dependabot for base images | Untested (first release run) |
| 21 | The release workflow itself attacked | Pinned action SHAs; no third-party action for scanning (Trivy was compromised in March 2026, so it runs from a pinned image); a `release` environment with required reviewers; the tag must be on `main`; permissions only where needed | Untested; settings are the repository's (P: set up when private) |
| 22 | A failed update leaves the client down | Full backup first; old images kept; automatic return to the previous images if the API is not healthy. Database changes only add | Run on Docker 2026-12-20: an update to a new release took a full backup first, restarted only the changed programs and kept the data; a release whose API fails its health check was put back to the previous images by itself; a failed signature check stopped before anything changed (with a stand-in for cosign, not the real one). Residual risk below |
| 23 | Our staff misuse access to a client server | No standing access; written consent per session, at most 8 hours, the client's own channel; recorded in the client's audit trail; monthly comparison with our tickets | Script tested by hand (opened, closed, refused 9999 minutes). The monthly comparison is a procedure, not software |
| 24 | A man in the middle of the web connection | TLS 1.2 and 1.3; HSTS; the default server answers nothing for another name; port 80 only redirects | Run through the real Nginx 2026-12-20: HTTPS served with the security headers, port 80 redirects, the invitation screen rendered in a browser with no blocked script. Security headers on the built screens tested in a browser with the same policy: no violations |
| 25 | A caller faking their address to get round limits | Nginx sets the caller's address itself; the API trusts only private addresses as proxies | Settings only (`TRUST_PROXY`); not tested through Nginx |

## Checked on Docker (2026-12-20)

Docker Desktop on a developer PC. The five images were built from this repository, pushed to a local registry and installed with the real `install.sh` (in a Linux helper container, as root), so that pulling by digest worked as on a server. **Cosign was replaced by a stand-in that says "valid"** (or refuses when told to); the real signature check was not run. The base images are the pinned ones.

Faults found and fixed:

1. **The images did not build.** `prisma generate` runs during install and its configuration demands database settings (placeholders are now on that one command). pnpm installed with scripts off left a launcher script that could not start pnpm from inside pnpm ("Exec format error"); pnpm's own install step now runs.
2. **The backup image did not build, and would not have started.** The pinned MySQL image has no `mysqlbinlog` and its own client package conflicts with the server files; the server package is now taken out and the full 8.4 client put in. The copied Node program also needed `libatomic`, missing in Oracle Linux.
3. **The database ignored its settings file.** The installer's `umask 077` made `mysql.cnf` readable by root only; MySQL (running as its own user) skipped it without any error and ran with its own certificates, TLS not required and no binary-log settings. The file is now world-readable (nothing secret in it) and the installer and update stop if the database is not running with TLS required, the binary log on and local files off.
4. **"Healthy" too early.** The database health check used the socket, which the image's temporary first-start server also answers, so the next step could hit a server that was about to restart. It now checks the network port.
5. **Noise in the tools container.** pnpm tried to check dependencies on a read-only file system; switched off in that image.

What worked: all five containers healthy; the screens and `/api/health` through Nginx over HTTPS; port 80 redirecting; the first company created with the documented command; the first full backup, file backup and change-log copy, all encrypted; **a restore from those backups in the backup container** (2–3 seconds for this small database; with a change log replayed through `mysqlbinlog`, the company added after the full backup came back; the report had no problems and three audit chains verified); update to a new release; roll-back from a broken release; re-running the installer (secrets kept, identical checksums); stop and start with data kept.

Not covered: the real cosign signature checks, the release workflow (image scan, SBOM, signing), the first-run SMTP/BIR/licence settings, real server sizing, load, and a break-out attempt on the containers. The restore time above is for an almost empty database and says nothing about the 4-hour RTO.

## Checked without Docker

- `install.sh --secrets-only` run twice into two folders: no secret value of one appears in the other; the database certificate verifies against its authority and names `db`; the audit anchor key is Ed25519; running it again keeps what exists; a half-made set is refused.
- The screens' headers: the production policy of `nginx.conf.template` was served by a small stand-in server with the built screens, and the licence, export and invoicing screens were clicked through in a browser. No policy violation, even with inline style attributes forbidden. The check is able to fail: with all styles forbidden it reports the violation.
- Shell scripts pass `bash -n`. No shellcheck was available.

## Residual risks and follow-ups

- **Run on Docker Desktop, not on a real server.** The first run found five faults, all fixed (below). A first install on a spare server, with real cosign signatures and the release workflow, will probably find more. The backup image's `mysqlbinlog` comes from Oracle Linux's MySQL 8.4 package, whose patch version can differ from the pinned server image's; same series, so dumps and binary logs are compatible, but it is not pinned to the exact build.
- **Database changes cannot always be undone by putting old images back.** The rule "only add" is a promise for the release author, not something software checks. Roll-back beyond images means restoring from the backup taken at the update's start, with the loss of changes since.
- **The off-server immutable backup copy is the client's job.** Without it, a server break-in can delete the backups the server holds. Onboarding checks it once; nothing checks it later.
- **Backup alerts** are now also raised as SEV-2 alerts (`backup_problem`, with no company), shown in the alerts list of a Mode A install and resolved when the backup is healthy again. They are still not mailed; a client who never opens the screen will not see them.
- **The database certificate lasts five years**, the web certificate (if self-signed) 90 days. The worker's `cert-check` job (Step 6) now warns at 30 days (SEV-3) and 7 days or ended (SEV-2) for the files named in `CERT_CHECK_FILES`; certificates outside that list are not watched.
- **The administrator account of the database (`root`) can log in from the compose network** with the password in `env/tools.env`, readable by root only. The plan's rule DB-2 says root over the local socket only; this deviation is because the set-up tool runs in its own container. The network has no route out and only our containers are on it.
- **The licence key's private half** exists only on our side; its safe keeping (offline, two people) is an operations duty, not software.
- **The repository is still public.** The release workflow, image names and install files contain nothing secret, but making the repository private (SC-5) comes before any client release.
