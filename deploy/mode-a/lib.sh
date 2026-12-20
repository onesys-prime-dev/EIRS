#!/usr/bin/env bash
# Shared pieces of install.sh, update.sh and ctl.sh. Not run on its own.
# shellcheck shell=bash

# Git Bash on Windows rewrites arguments that start with "/" (an openssl -subj, for one).
export MSYS_NO_PATHCONV=1
umask 077

# Images are signed by this workflow in this repository, for a version tag (security-baseline MA-4).
SIGNER_REPO='onesys-prime-dev/EIRS'
SIGNER_IDENTITY_RE="^https://github\\.com/onesys-prime-dev/EIRS/\\.github/workflows/release\\.yml@refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+\$"
SIGNER_ISSUER='https://token.actions.githubusercontent.com'

# Users the programs run as inside their containers (see the Dockerfile and compose file).
UID_NODE=1000   # api, worker, tools
UID_NGINX=101   # web
UID_MYSQL=999   # db
UID_BACKUP=10001

log() { printf '==> %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required but not installed. $2"; }

rand_hex() { openssl rand -hex "$1"; }
rand_b64() { openssl rand -base64 32 | tr -d '\n'; }

# An identifier for this installation only; the licence is bound to it.
new_installation_id() {
  local h
  h=$(rand_hex 16)
  printf '%s-%s-%s-%s-%s' "${h:0:8}" "${h:8:4}" "${h:12:4}" "${h:16:4}" "${h:20:12}"
}

# own <path> <uid> <mode>: the program inside the container must be able to read what it needs,
# and nobody else on the server. Only root can change an owner.
SECRETS_ONLY=0
own() {
  local path=$1 uid=$2 mode=$3
  chmod "$mode" "$path"
  if [ "$(id -u)" = 0 ]; then
    chown "$uid:$uid" "$path"
  elif [ "$SECRETS_ONLY" = 1 ]; then
    :  # test run on a developer PC: owners are not changed
  else
    die "run as root (sudo) so files can be given to the programs that read them"
  fi
}

# A line "NAME=value" read from a settings file, not executed.
setting() { sed -n "s/^$2=//p" "$1" | head -n 1; }

compose() {
  docker compose --project-directory "$DIR" \
    --env-file "$DIR/.env" --env-file "$DIR/images.env" "$@"
}

# verify_bundle <eirs-mode-a-X.tar.gz>: the whole bundle (scripts, settings, list of images) is signed.
# Prints the folder it was unpacked into.
verify_bundle() {
  local file=$1 sig=$1.sigstore.json out
  need cosign "Install cosign (https://docs.sigstore.dev/cosign/system_config/installation/) and run this again."
  [ -f "$file" ] && [ -f "$sig" ] || die "$file and $sig must both exist"
  cosign verify-blob --bundle "$sig" \
    --certificate-identity-regexp "$SIGNER_IDENTITY_RE" \
    --certificate-oidc-issuer "$SIGNER_ISSUER" "$file" >/dev/null \
    || die "The signature on $file is not valid. Nothing was changed."
  out=$(mktemp -d)
  tar -xzf "$file" -C "$out" --strip-components=1
  printf '%s' "$out"
}

# verify_release <folder with images.env and images.env.sigstore.json>
# Checks the signature on the list of images, then the signature on each of our own images.
# Nothing is pulled or started before this passes.
verify_release() {
  local rel=$1
  need cosign "Install cosign (https://docs.sigstore.dev/cosign/system_config/installation/) and run this again."
  [ -f "$rel/images.env" ] || die "$rel/images.env is missing"
  [ -f "$rel/images.env.sigstore.json" ] || die "$rel/images.env.sigstore.json is missing"
  log "Checking the signature on the list of images"
  cosign verify-blob \
    --bundle "$rel/images.env.sigstore.json" \
    --certificate-identity-regexp "$SIGNER_IDENTITY_RE" \
    --certificate-oidc-issuer "$SIGNER_ISSUER" \
    "$rel/images.env" >/dev/null || die "The signature on images.env is not valid. Nothing was changed."
  local name ref
  for name in API WORKER WEB BACKUP TOOLS; do
    ref=$(setting "$rel/images.env" "EIRS_${name}_IMAGE")
    [ -n "$ref" ] || die "EIRS_${name}_IMAGE is missing from images.env"
    case "$ref" in
      *@sha256:*) ;;
      *) die "EIRS_${name}_IMAGE is not pinned by digest" ;;
    esac
    log "Checking the signature on $ref"
    cosign verify \
      --certificate-identity-regexp "$SIGNER_IDENTITY_RE" \
      --certificate-oidc-issuer "$SIGNER_ISSUER" \
      "$ref" >/dev/null || die "The signature on $ref is not valid. Nothing was changed."
  done
  ref=$(setting "$rel/images.env" EIRS_DB_IMAGE)
  case "$ref" in *@sha256:*) ;; *) die "EIRS_DB_IMAGE is not pinned by digest" ;; esac
}

# render_nginx <template> <host> <output>
render_nginx() {
  sed "s/__HOST__/$2/g" "$1" > "$3"
  chmod 0644 "$3"
}

# Waits until the API answers through Nginx's network. A failure is reported, never ignored.
wait_for_api() {
  local i
  for i in $(seq 1 60); do
    if compose exec -T api node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then
      return 0
    fi
    sleep 3
  done
  return 1
}

# Stops if the database is not running with the settings in mysql.cnf. A file the database cannot read
# is ignored without any error, and the server then runs with its own certificate and no TLS rule.
check_database_settings() {
  local v='' i
  for i in $(seq 1 20); do
    v=$(compose exec -T db sh -c 'MYSQL_PWD=$(cat /run/eirs/db-root-password) mysql -uroot -N -B -e "SELECT @@require_secure_transport, @@log_bin, @@local_infile"' 2>/dev/null | tr -d '\r') || v=''
    [ -z "$v" ] || break
    sleep 3
  done
  [ "$v" = "1	1	0" ] || die "The database is not using EIRS's settings (TLS required, binary log on, local files off; found: ${v:-nothing}). Check mysql.cnf is readable and see: ./ctl.sh logs db"
  log "Database settings checked (TLS required, binary log on)"
}

# Database set-up that is safe to repeat: users, schema, rights, reference data.
prepare_database() {
  log "Setting up the database (users, tables, rights, reference data)"
  compose run --rm tools pnpm db:admin setup
  compose run --rm tools pnpm --filter @eirs/db migrate:deploy
  compose run --rm tools pnpm db:admin grants
  compose run --rm tools pnpm --filter @eirs/db seed:deploy
}
