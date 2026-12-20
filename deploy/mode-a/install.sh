#!/usr/bin/env bash
# Installs EIRS (Mode A) on a client's own server (execution-plan S8.5; security-baseline MA-1, MA-2).
#
#   sudo ./install.sh --host eirs.example.ph --backup-recipient age1... [--backup-recipient age1...]
#
# What it does, in order:
#   1. checks the server and the release;
#   2. makes every secret on THIS server (database passwords, encryption keys, API pepper, audit
#      anchor key, database certificates, a first web certificate). Nothing is shared with any
#      other installation, and nothing is ever overwritten;
#   3. checks the signatures on the images, then pulls and starts them.
# It never prints a secret. It can be run again safely: what exists is kept.
#
# --secrets-only does step 2 only, with no Docker (used to test that two installs share nothing).

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"

DIR=/opt/eirs
HOST=
HTTP_PORT=80
HTTPS_PORT=443
BIND=0.0.0.0
BACKUP_PATH=
LICENSE_SERVER_URL=
BIR_CERT_URL=
BIR_LIVE_URL=
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
MAIL_FROM=
TLS_CERT=
TLS_KEY=
RECIPIENTS=()

usage() {
  cat <<'EOF'
Usage: sudo ./install.sh --host NAME --backup-recipient KEY [options]

Required
  --host NAME                 the name people type to reach EIRS, e.g. eirs.example.ph
  --backup-recipient KEY      an officer's backup public key (age1...). At least one. Repeat for more.

Options
  --dir DIR                   where to install (default /opt/eirs)
  --backup-path PATH          folder for backups: the client's off-server, undeletable storage mounted here
  --tls-cert FILE --tls-key FILE
                              the server's certificate and key (default: a temporary self-signed one)
  --license-server-url URL    our licence server (https only)
  --bir-cert-url URL          BIR's certification address (https only)
  --bir-live-url URL          BIR's live address (https only; set only after BIR gives it)
  --smtp-host H --smtp-port P --smtp-user U --mail-from ADDRESS
                              outgoing mail; the password is read from SMTP_PASSWORD or asked
  --http-port N --https-port N --bind ADDRESS
  --secrets-only              make the secrets and settings, then stop (no Docker; for tests)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR=$2; shift 2 ;;
    --host) HOST=$2; shift 2 ;;
    --backup-recipient) RECIPIENTS+=("$2"); shift 2 ;;
    --backup-path) BACKUP_PATH=$2; shift 2 ;;
    --tls-cert) TLS_CERT=$2; shift 2 ;;
    --tls-key) TLS_KEY=$2; shift 2 ;;
    --license-server-url) LICENSE_SERVER_URL=$2; shift 2 ;;
    --bir-cert-url) BIR_CERT_URL=$2; shift 2 ;;
    --bir-live-url) BIR_LIVE_URL=$2; shift 2 ;;
    --smtp-host) SMTP_HOST=$2; shift 2 ;;
    --smtp-port) SMTP_PORT=$2; shift 2 ;;
    --smtp-user) SMTP_USER=$2; shift 2 ;;
    --mail-from) MAIL_FROM=$2; shift 2 ;;
    --http-port) HTTP_PORT=$2; shift 2 ;;
    --https-port) HTTPS_PORT=$2; shift 2 ;;
    --bind) BIND=$2; shift 2 ;;
    --secrets-only) SECRETS_ONLY=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "Unknown option: $1" ;;
  esac
done

# ---- 1. checks ---------------------------------------------------------------------------------
[ -n "$HOST" ] || { usage >&2; die "--host is required"; }
printf '%s' "$HOST" | grep -Eq '^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$' \
  || die "--host must be a lower-case name such as eirs.example.ph"
[ "${#RECIPIENTS[@]}" -ge 1 ] || die "At least one --backup-recipient is required: backups cannot run without it"
for r in "${RECIPIENTS[@]}"; do
  printf '%s' "$r" | grep -Eq '^age1[0-9a-z]{50,}$' || die "Not an age public key: $r"
done
[ -z "$LICENSE_SERVER_URL" ] || case "$LICENSE_SERVER_URL" in https://*) ;; *) die "--license-server-url must be https" ;; esac
[ -z "$BIR_CERT_URL" ] || case "$BIR_CERT_URL" in https://*) ;; *) die "--bir-cert-url must be https" ;; esac
[ -z "$BIR_LIVE_URL" ] || case "$BIR_LIVE_URL" in https://*) ;; *) die "--bir-live-url must be https" ;; esac
[ -z "$TLS_CERT$TLS_KEY" ] || { [ -f "$TLS_CERT" ] && [ -f "$TLS_KEY" ] || die "--tls-cert and --tls-key must both be given and exist"; }
need openssl "Install it with the system's package manager."
if [ "$SECRETS_ONLY" = 0 ]; then
  [ "$(id -u)" = 0 ] || die "Run with sudo or as root"
  need docker "Install Docker Engine 24 or later."
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required (the 'docker compose' command)"
  [ -f "$HERE/images.env" ] || die "images.env is not next to this script. Use the release bundle."
  verify_release "$HERE"
fi

# Settings with a password the person types: never on the command line.
SMTP_PASSWORD="${SMTP_PASSWORD:-}"
if [ -n "$SMTP_USER" ] && [ -z "$SMTP_PASSWORD" ] && [ -t 0 ]; then
  read -r -s -p "Mail password for $SMTP_USER: " SMTP_PASSWORD; echo
fi
case "$SMTP_PASSWORD" in *\'* | *$'\n'*) die "The mail password may not contain ' or a new line" ;; esac

# ---- 2. files and secrets ----------------------------------------------------------------------
mkdir -p "$DIR/env" "$DIR/secrets/db-tls" "$DIR/secrets/tls" "$DIR/secrets/ca"
chmod 700 "$DIR" "$DIR/env" "$DIR/secrets" "$DIR/secrets/ca"
if [ "$DIR" != "$HERE" ]; then
  for f in docker-compose.yml mysql.cnf nginx.conf.template lib.sh install.sh update.sh ctl.sh README.md; do
    cp "$HERE/$f" "$DIR/$f"
  done
  chmod 700 "$DIR"/*.sh
fi
# The database runs as its own user inside the container and must be able to read this file (nothing
# secret in it). With umask 077 it would be root-only, and MySQL would silently ignore it.
chmod 0644 "$DIR/mysql.cnf"
[ ! -f "$HERE/images.env" ] || cp "$HERE/images.env" "$DIR/images.env"
[ ! -f "$HERE/images.env.sigstore.json" ] || cp "$HERE/images.env.sigstore.json" "$DIR/images.env.sigstore.json"
[ -f "$DIR/images.env" ] || printf '# replaced by the release bundle\n' > "$DIR/images.env"

# All or nothing: a half-made set of secrets is not repaired by guessing which part is right.
present=0
for f in env/api.env env/worker.env env/backup.env env/tools.env env/common.env \
  secrets/db-root-password secrets/audit-anchor.pem secrets/db-tls/server-key.pem; do
  [ ! -e "$DIR/$f" ] || present=$((present + 1))
done

if [ "$present" = 0 ]; then
  log "Making this server's own secrets"
  DB_ROOT_PASSWORD=$(rand_hex 24)
  DB_APP_PASSWORD=$(rand_hex 24)
  DB_MIGRATOR_PASSWORD=$(rand_hex 24)
  DB_BACKUP_PASSWORD=$(rand_hex 24)
  FIELD_KEY=$(rand_b64)
  BLIND_KEY=$(rand_b64)
  PEPPER=$(rand_b64)
  INSTALLATION_ID=$(new_installation_id)

  printf '%s' "$DB_ROOT_PASSWORD" > "$DIR/secrets/db-root-password"
  own "$DIR/secrets/db-root-password" "$UID_MYSQL" 0400

  # Database certificates: our own small authority, made here. The authority's key stays in
  # secrets/ca and is mounted into no container; keep it to renew the server certificate.
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj "/CN=EIRS database CA" \
    -keyout "$DIR/secrets/ca/ca-key.pem" -out "$DIR/secrets/db-tls/ca.pem" 2>/dev/null
  openssl req -newkey rsa:3072 -nodes -subj "/CN=db" \
    -keyout "$DIR/secrets/db-tls/server-key.pem" -out "$DIR/secrets/ca/server.csr" 2>/dev/null
  printf 'subjectAltName=DNS:db\nextendedKeyUsage=serverAuth\n' > "$DIR/secrets/ca/server.ext"
  openssl x509 -req -in "$DIR/secrets/ca/server.csr" -days 1825 \
    -CA "$DIR/secrets/db-tls/ca.pem" -CAkey "$DIR/secrets/ca/ca-key.pem" -CAserial "$DIR/secrets/ca/ca.srl" -CAcreateserial \
    -extfile "$DIR/secrets/ca/server.ext" -out "$DIR/secrets/db-tls/server-cert.pem" 2>/dev/null
  rm -f "$DIR/secrets/ca/server.csr" "$DIR/secrets/ca/server.ext"
  chmod 0400 "$DIR/secrets/ca/ca-key.pem"
  # The database program reads these; it is the only one that reads the key.
  chmod 0755 "$DIR/secrets/db-tls"
  own "$DIR/secrets/db-tls/ca.pem" 0 0644
  own "$DIR/secrets/db-tls/server-cert.pem" 0 0644
  own "$DIR/secrets/db-tls/server-key.pem" "$UID_MYSQL" 0400

  # The web certificate: the client's own if given, otherwise a short-lived self-signed one.
  if [ -n "$TLS_CERT" ]; then
    cp "$TLS_CERT" "$DIR/secrets/tls/server.crt"
    cp "$TLS_KEY" "$DIR/secrets/tls/server.key"
  else
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 90 \
      -subj "/CN=$HOST" -addext "subjectAltName=DNS:$HOST" \
      -keyout "$DIR/secrets/tls/server.key" -out "$DIR/secrets/tls/server.crt" 2>/dev/null
    warn "A temporary self-signed certificate (90 days) was made. Replace it with the client's own: see README."
  fi
  chmod 0755 "$DIR/secrets/tls"
  own "$DIR/secrets/tls/server.crt" "$UID_NGINX" 0444
  own "$DIR/secrets/tls/server.key" "$UID_NGINX" 0400

  # The audit anchor key: signs the daily chain heads; the private key never leaves this server.
  openssl genpkey -algorithm ed25519 -out "$DIR/secrets/audit-anchor.pem" 2>/dev/null
  own "$DIR/secrets/audit-anchor.pem" "$UID_NODE" 0400

  # Backup public keys. Public: they can lock a backup but not open one.
  { echo "# Backup officers' public keys, one per line. Added at install."; printf '%s\n' "${RECIPIENTS[@]}"; } \
    > "$DIR/secrets/backup-recipients.txt"
  own "$DIR/secrets/backup-recipients.txt" 0 0444

  smtp_lines=
  if [ -n "$SMTP_HOST" ]; then
    smtp_lines="SMTP_HOST=$SMTP_HOST
SMTP_PORT=$SMTP_PORT
MAIL_FROM=${MAIL_FROM:-eirs@$HOST}"
    if [ -n "$SMTP_USER" ]; then
      smtp_lines="$smtp_lines
SMTP_USER=$SMTP_USER
SMTP_PASSWORD='$SMTP_PASSWORD'"
    fi
  else
    smtp_lines="# Outgoing mail is not set up yet: invitations and reset links cannot be sent.
# SMTP_HOST=
# SMTP_PORT=587
# SMTP_USER=
# SMTP_PASSWORD=
# MAIL_FROM=eirs@$HOST"
  fi

  # Settings every program reads (nothing secret).
  cat > "$DIR/env/common.env" <<EOF
NODE_ENV=production
TZ=UTC
APP_TIMEZONE=Asia/Manila
EIRS_MODE=A
APP_ORIGIN=https://$HOST
INSTALLATION_ID=$INSTALLATION_ID
DB_HOST=db
DB_PORT=3306
DB_NAME=eirs
DB_SSL_CA=/run/eirs/db-ca.pem
$( [ -z "$LICENSE_SERVER_URL" ] || echo "LICENSE_SERVER_URL=$LICENSE_SERVER_URL" )
# BIR's addresses, as BIR gives them. The fake BIR is not allowed here (NODE_ENV=production).
$( [ -z "$BIR_CERT_URL" ] || echo "BIR_CERT_URL=$BIR_CERT_URL" )
$( [ -z "$BIR_LIVE_URL" ] || echo "BIR_LIVE_URL=$BIR_LIVE_URL" )
EOF
  cat > "$DIR/env/api.env" <<EOF
API_HOST=0.0.0.0
API_PORT=3000
# Nginx is the only program that may say who the caller is.
TRUST_PROXY=uniquelocal
# BIR calling us when a result is ready. Off: EIRS asks BIR for every result itself, which is enough.
# Turn on only after BIR has the address (shown on the BIR settings screen) and the format is confirmed.
# BIR_CALLBACK=on
DB_USER=eirs_app
DB_PASSWORD=$DB_APP_PASSWORD
FIELD_ENCRYPTION_KEY=$FIELD_KEY
BLIND_INDEX_KEY=$BLIND_KEY
API_KEY_PEPPER=$PEPPER
DOCUMENT_DIR=/data/documents
$smtp_lines
EOF
  cat > "$DIR/env/worker.env" <<EOF
DB_USER=eirs_app
DB_PASSWORD=$DB_APP_PASSWORD
FIELD_ENCRYPTION_KEY=$FIELD_KEY
AUDIT_ANCHOR_KEY_FILE=/run/eirs/audit-anchor.pem
AUDIT_ANCHOR_KEY_ID=anchor-1
AUDIT_ANCHOR_DIR=/data/anchors
BACKUP_CHECK=on
CERT_CHECK_FILES=database authority=/run/eirs/db-ca.pem,database=/run/eirs/db-cert.pem,web=/run/eirs/web-cert.pem
EOF
  cat > "$DIR/env/backup.env" <<EOF
DB_BACKUP_USER=eirs_backup
DB_BACKUP_PASSWORD=$DB_BACKUP_PASSWORD
BACKUP_DIR=/backups
BACKUP_RECIPIENT_FILE=/run/eirs/backup-recipients.txt
DOCUMENT_DIR=/data/documents
EOF
  # Used by hand, never at boot: set-up, migrations, the first company, restore.
  cat > "$DIR/env/tools.env" <<EOF
# The administrator account may connect only from this server's own back network.
DB_USER_HOST=172.29.0.%
DB_ADMIN_USER=root
DB_ADMIN_PASSWORD=$DB_ROOT_PASSWORD
DB_MIGRATOR_USER=eirs_migrator
DB_MIGRATOR_PASSWORD=$DB_MIGRATOR_PASSWORD
DB_USER=eirs_app
DB_PASSWORD=$DB_APP_PASSWORD
DB_BACKUP_USER=eirs_backup
DB_BACKUP_PASSWORD=$DB_BACKUP_PASSWORD
EOF
  for f in common api worker backup tools; do chmod 0600 "$DIR/env/$f.env"; done
  log "Secrets made in $DIR/secrets and $DIR/env (readable by root only; not shown)"
elif [ "$present" -lt 8 ]; then
  die "$DIR holds part of an earlier install ($present of 8 files). Nothing was changed. Ask support before going on."
else
  log "Secrets already exist in $DIR: kept as they are"
fi

# Settings of this server (not secret). Kept if present.
if [ ! -f "$DIR/.env" ]; then
  cat > "$DIR/.env" <<EOF
EIRS_HOST=$HOST
EIRS_BIND=$BIND
EIRS_HTTP_PORT=$HTTP_PORT
EIRS_HTTPS_PORT=$HTTPS_PORT
$( [ -z "$BACKUP_PATH" ] && echo "# EIRS_BACKUP_PATH=/mnt/eirs-backups" || echo "EIRS_BACKUP_PATH=$BACKUP_PATH" )
EOF
  chmod 0644 "$DIR/.env"
fi
render_nginx "$HERE/nginx.conf.template" "$(setting "$DIR/.env" EIRS_HOST)" "$DIR/nginx.conf"

if [ "$SECRETS_ONLY" = 1 ]; then
  log "Secrets and settings are ready in $DIR (--secrets-only: nothing was started)"
  exit 0
fi

# ---- 3. start ----------------------------------------------------------------------------------
cd "$DIR"
log "Pulling the images"
compose pull
log "Starting the database"
compose up -d --wait db
check_database_settings
prepare_database
log "Starting EIRS"
compose up -d --wait
wait_for_api || { compose logs --tail 50 api >&2; die "The API did not become healthy"; }

cat <<EOF

EIRS is running at https://$(setting "$DIR/.env" EIRS_HOST)

Next:
  1. Load the licence file:  sign in, then Settings > Licence.
  2. Create the client's company and first administrator (prints a one-time invitation link):
       $DIR/ctl.sh run --rm tools pnpm --filter @eirs/api bootstrap \\
         --tin 123456789 --name "Company Name" --rdo 050 --address "Street" --city "City" \\
         --province "Province" --zip 1200 --vat --admin-email admin@example.ph --admin-name "Name"
  3. Replace the temporary web certificate if one was made (README, "TLS certificate").
  4. Confirm the first backup ran: $DIR/ctl.sh logs backup
  5. Hand the client the security guide and the onboarding kit (docs/onboarding).
EOF
