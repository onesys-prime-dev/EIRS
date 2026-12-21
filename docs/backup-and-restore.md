# Backup and restore

Covers SEC-BK-1 to BK-4 and checklist item 16. Targets: at most 15 minutes of work lost (RPO) and a working system again within 4 hours (RTO).

## 1. What is backed up

| Backup | Command | How often | Holds |
|---|---|---|---|
| Full | `full` | Daily | A consistent dump of the database, compressed |
| Change logs | `binlog` | Every 5 minutes | MySQL binary logs written since the last full dump |
| Documents | `files` | Daily | Each invoice and memo PDF that is new or changed (export packages are left out) |

Every file is encrypted on the server with [age](https://age-encryption.org) to **public** keys. The private keys are not on the server, so whoever breaks in cannot read old backups. Nothing is written over or deleted: each backup is a new data file plus a small manifest holding its SHA-256.

Not covered by these commands: server snapshots (weekly, at the hosting provider), and the secrets listed in section 5.

## 2. Set-up, once

1. **Officers' keys.** Two officers each run `keygen` on an offline computer and keep the private key offline (paper or an encrypted USB stick in a safe). Only the two public keys (`age1...`) go to the server, one per line, in the file named by `BACKUP_RECIPIENT_FILE`.
2. **Database user.** Set `DB_BACKUP_USER` and `DB_BACKUP_PASSWORD`, then run `pnpm db:admin setup` and `pnpm db:admin grants`. The user can read the data, copy the change logs and add a backup report. It cannot change anything else.
3. **MySQL.** Binary logging on (the default in 8.4), `binlog_format=ROW`, and `binlog_expire_logs_seconds` at least 7 days so a stopped backup job can catch up.
4. **Storage** (`BACKUP_DIR`). A place off the server that accepts new files and refuses deletes, with object lock for at least 30 days, in the Philippines for hosted clients.
5. **Schedule.** `full` and `files` daily, `binlog` every 5 minutes (cron or the backup container).
6. **Watch.** Set `BACKUP_CHECK=on` for the worker. Each hour it raises a `backup_problem` alert (and log error) if a backup is late or failed; the alert shows in the alerts list and clears itself once backups are healthy. The same reports are in the `backup_runs` table.

**In a Mode A installation** (Docker, [deploy/mode-a](../deploy/mode-a/README.md)) the installer does the set-up: the database user, the schedule (the `backup` container runs `schedule`), `BACKUP_CHECK=on` and the officers' public keys from `--backup-recipient`. Run the commands below as `/opt/eirs/ctl.sh run --rm backup <command>`. A restore also needs the administrator's settings (`DB_ADMIN_*`, in `env/tools.env`) and the officer's key file inside the container, so do the first restores on a spare server and write down exactly what worked. **This has not been run in containers yet.**

Commands run as `pnpm --filter @eirs/backup backup <command>` from the source, or `node apps/backup/dist/main.js <command>` in an installation. `MYSQL_BIN_DIR` says where `mysqldump`, `mysqlbinlog` and `mysql` are, if they are not on the PATH. Use the programs of the same MySQL version as the server.

## 3. Restore

A restore only goes into an **empty** schema; it refuses anything else. It needs a database administrator (`DB_ADMIN_USER`, `DB_ADMIN_PASSWORD`) and one officer's private key.

1. Stop the API and the worker.
2. On a new server: install MySQL, put the secrets back (section 5), run `pnpm db:admin setup` (the triggers belong to the migrator user, so it must exist first), then create an empty schema.
3. Put the officer's key file on the server.
4. Run:
   ```bash
   node apps/backup/dist/main.js restore eirs_restored /secure/officer.key --documents /var/lib/eirs/documents
   ```
   To stop just before a mistake, add `--until 2026-12-16T08:30:00+08:00`.
5. **Remove the key file from the server.**
6. Read the report. `problems` must be empty: every audit chain verifies and every number a series has handed out has its document. A problem means the restore is not fit to use.
7. Point `DB_NAME` at the restored schema, run `pnpm db:admin grants`, run `audit-verify`, then start the API and the worker. The worker records the restore in the audit trail (`backup.restored`). A practice restore into a spare schema is recorded too, by the running worker within an hour.
8. Invoices issued after the recovery point are lost from EIRS but not from the customers' hands. Compare the last serial numbers with the last printed invoices, and move each series forward before issuing again, so that no number is used twice.
9. Take a full backup.

If a change log is missing from the middle, the restore stops and says which one. Use `--until` with a time before it.

## 4. Proving it

| When | Test | Record |
|---|---|---|
| Daily | `backup-check` | Worker log |
| Monthly | Restore into an empty schema on a test server | Date, backup used, report, time taken |
| Twice a year | Full recovery on a new server, including section 5 | Measured RTO and RPO |

The automated test `apps/backup/src/backup.db.test.ts` does a dump, a change after it, the change logs and two restores against a real MySQL on every run. It proves the mechanism, **not** the RTO and RPO of a real server: those are measured on staging (security gate 8) and are still open.

## 5. Secrets that are not in these backups

Without them restored data cannot be read or used. Keep a copy offline, apart from the backups, held by the same two officers:

- the field encryption keys and the blind index key (personal data is unreadable without them);
- the API key pepper;
- the audit anchor signing key;
- the BIR keys of each company;
- the licence file (Mode A).

## 6. A warning from testing

Triggers written as one statement ending in `;` were stored with the `;` inside, and `mysqldump` then produced a dump that **could not be loaded**. Migration `20261216140000_restorable_triggers` fixed them. Write every new trigger as `BEGIN ... END`. The restore test fails if one is not.
