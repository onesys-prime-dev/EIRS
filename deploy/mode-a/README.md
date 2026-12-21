# EIRS Mode A: installing on a client's own server

For: our installers and operations staff. The client's own duties are in
[the client security guide](../../docs/onboarding/client-security-guide.md).

Status: **run on Docker Desktop on 2026-12-20, not yet on a real server.** The images were built, the
installer, update, roll-back, backup and restore were run and five faults were fixed (see "Checked on
Docker" in [the Step 8 threat model](../../docs/threat-models/step-8.md)). Not yet run: the real
signature checks (cosign) and the release workflow. Do the first install on a spare server and fix
what it shows before a client's.

## What runs

| Container | Program | Reachable from |
| --- | --- | --- |
| `web` | Nginx: TLS, the screens, sends `/api` and `/v1` to the API | The client's network, ports 80 (only redirects) and 443 |
| `api` | The API | `web` only |
| `worker` | Audit anchors and checks, licence check, backup check, webhooks | Nothing connects to it |
| `db` | MySQL 8.4, TLS required | `api`, `worker`, `backup`, `tools` on the `back` network. **Not published to the host.** The `back` network has no route to the internet |
| `backup` | Encrypted backups every 5 minutes (change logs) and daily (full) | Nothing connects to it |
| `tools` | Set-up, migrations, first company, restore. Started by hand only | |

Every one runs as a non-root user, with a read-only file system, all Linux capabilities dropped and
`no-new-privileges`. The only writable places are the named volumes (`db-data`, `documents`,
`anchors`, `backups`) and `/tmp`.

## What the server needs

- Linux (Ubuntu 24.04 LTS or similar), 4 CPU, 8 GB memory, 100 GB disk to start; Docker Engine 24
  or later with Compose v2; `openssl`; [`cosign`](https://docs.sigstore.dev/cosign/system_config/installation/).
- A name for the system (for example `eirs.client.ph`) that points to the server, and a TLS certificate for it.
- Outbound: our licence server (https), the client's mail server, and BIR's EIS (the certification address, and the live one once BIR gives it). Inbound: 443
  and 80 from the client's network only. SSH only from the client's administrators.
- Backup storage the server can write to but not delete from (object lock or a mounted share that the
  server cannot delete from), kept in the Philippines.
- At least one backup officer's **public key** (see "Backup keys").
- Read access to our images on `ghcr.io` (a read-only token from us: `docker login ghcr.io`).

## Install

1. Download the release's `eirs-mode-a-X.Y.Z.tar.gz` and its `.sigstore.json` from the GitHub release.
2. Check the signature **before** unpacking or running anything in it:

   ```sh
   cosign verify-blob --bundle eirs-mode-a-X.Y.Z.tar.gz.sigstore.json \
     --certificate-identity-regexp '^https://github\.com/onesys-prime-dev/EIRS/\.github/workflows/release\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$' \
     --certificate-oidc-issuer https://token.actions.githubusercontent.com \
     eirs-mode-a-X.Y.Z.tar.gz
   tar -xzf eirs-mode-a-X.Y.Z.tar.gz && cd eirs-mode-a-X.Y.Z
   ```

3. Install:

   ```sh
   sudo ./install.sh --host eirs.client.ph \
     --backup-recipient age1... --backup-recipient age1... \
     --backup-path /mnt/eirs-backups \
     --license-server-url https://license.example.com \
     --bir-cert-url https://<address BIR gave for certification> \
     --smtp-host mail.client.ph --smtp-user eirs@client.ph --mail-from eirs@client.ph
   ```

   It checks the signatures on the images, then makes every secret on this server, pulls the images
   and starts them. It never prints a secret and never overwrites one. Running it again is safe.
   Secrets are in `/opt/eirs/env` and `/opt/eirs/secrets` (readable by root only). **Nothing is
   shared with any other installation** and there is no default password: the first administrator
   gets a one-time invitation link from the next step.

4. Create the client's company and first administrator (prints the invitation link, valid 72 hours):

   ```sh
   /opt/eirs/ctl.sh run --rm tools pnpm --filter @eirs/api bootstrap \
     --tin 123456789 --name "Company Name" --rdo 050 --address "Street" --city "City" \
     --province "Province" --zip 1200 --vat --admin-email admin@client.ph --admin-name "Name"
   ```

   The administrator opens the link, sets a password and enrols their authenticator app.
5. Sign in, open **Settings > Licence** and load the licence file we issued for this installation.
   **Do this first:** until a licence is loaded the server is read-only and no company can issue
   anything.
   The installation's identifier is in `/opt/eirs/env/common.env` (`INSTALLATION_ID`); give it to us
   when we issue the licence.
6. Check the first backup ran: `/opt/eirs/ctl.sh logs backup` (there is no backup screen in Mode A; the
   worker writes an error (`backup_problem`) to its log every hour while a backup is late or failing, so watch
   `./ctl.sh logs worker` or send the logs to the client's monitoring). Then do the first **restore test** (below).

`ctl.sh` is `docker compose` with the right settings files: `./ctl.sh ps`, `logs api`, `restart api`, `down`.

## TLS certificate

`install.sh` makes a self-signed certificate valid for 90 days so the system can start. Replace it
with the client's own before real use: put the files at `/opt/eirs/secrets/tls/server.crt` and
`server.key` (key mode `0400`, owner uid `101`), then `./ctl.sh restart web`. To give the installer
the client's certificate from the start, use `--tls-cert` and `--tls-key`. The client renews it.

The database certificate (`secrets/db-tls`) is valid for five years. Its authority key is kept in
`secrets/ca` (not mounted anywhere). Put a reminder for the renewal in the client's maintenance plan.

## Backup keys

Backups are encrypted to the officers' public keys, so a break-in to the server cannot read old
backups. Each officer makes their key pair **on an offline computer** and gives us only the public
key (`age1...`):

```sh
./ctl.sh run --rm backup keygen        # run it on any computer; keep the secret line offline
```

The private lines go to two officers, on paper or an offline device, never on this server. More
recipients can be added later in `secrets/backup-recipients.txt`; they apply to new backups only.
The restore procedure, and the monthly sample restore, are in [backup-and-restore.md](../../docs/backup-and-restore.md).
**Do one restore into a spare schema right after install, and write the date down.**

Copies in the `backups` volume are for fast recovery. The copy that survives a server loss is the
client's storage at `--backup-path`: the server must be able to write there but not delete, with
object lock of at least 30 days (SEC-BK-3). That is the client's duty and is checked at onboarding.

## Firewall

Allow inbound 443 (and 80, which only redirects) from the client's network. Nothing else. The
database port is not published; do not publish it. Docker writes its own firewall rules, which can
bypass `ufw`: bind the published ports to the client-facing address with `--bind ADDRESS`, and
keep the host's SSH restricted to the administrators' addresses.

## Update

```sh
sudo /opt/eirs/update.sh eirs-mode-a-X.Y.Z.tar.gz     # with its .sigstore.json beside it
```

It checks the signature on the bundle and on every image **before** doing anything, takes a full
backup, pulls the new images, applies database changes, restarts and waits for the API. If the API
does not become healthy it puts the previous images back. Database changes only add; if a release
needs more than that its notes say so, and the way back is the backup taken at the start.
Test with a tampered bundle at least once (change one byte of `images.env`): it must refuse and change nothing.

## Settings that can be changed

`/opt/eirs/.env` (ports, bind address, backup path) and `/opt/eirs/env/*.env` (mail, licence server). After a change:
`./ctl.sh up -d`. Never edit a secret by hand; to rotate one, follow [key-rotation.md](../../docs/key-rotation.md).

## First release (for us)

1. Make the repository **private** and set it up: ruleset on `main`, a `release` environment with
   required reviewers, and the repository variable `LICENSE_PUBLIC_KEY_B64` (our licence public key, base64 of the PEM).
2. Make the packages `ghcr.io/onesys-prime-dev/eirs-*` private, and a read-only token per client.
3. Tag a commit that is already on `main` and green: `git tag v0.1.0 && git push origin v0.1.0`.
4. Approve the release job. It builds, scans, signs and publishes (see `.github/workflows/release.yml`).
5. Install it on a spare server and work through this README before a client's install.
