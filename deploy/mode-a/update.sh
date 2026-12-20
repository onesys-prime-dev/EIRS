#!/usr/bin/env bash
# Updates an EIRS installation to a new release (execution-plan S8.6; security-baseline MA-4).
#
#   sudo ./update.sh eirs-mode-a-0.2.0.tar.gz
#
# The bundle (with its .sigstore.json beside it) holds images.env, its signature and the files of
# this folder. A folder of the same content also works (for tests).
# Order, and why:
#   1. Check the signatures. A release that does not verify is refused before anything is touched.
#   2. Take a full backup, so there is a way back whatever happens next.
#   3. Pull the new images (by digest) and apply database changes.
#   4. Start, then wait for the API to answer. If it does not, put the old images back.
# Database changes only add (new tables and columns); the old images keep working with them. If a
# release ever needs more than that, its notes say so and the way back is the backup from step 2.

set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$DIR/lib.sh"

REL=${1:-}
[ -n "$REL" ] && { [ -d "$REL" ] || [ -f "$REL" ]; } || die "Usage: sudo ./update.sh eirs-mode-a-X.tar.gz   (with its .sigstore.json next to it)"
[ "$(id -u)" = 0 ] || die "Run with sudo or as root"
need docker "Docker is required."
[ -f "$DIR/.env" ] && [ -d "$DIR/env" ] || die "$DIR is not an EIRS installation (run install.sh first)"

# 1. Nothing else is done until this passes. A .tar.gz is checked as a whole, scripts included.
if [ -f "$REL" ]; then REL=$(verify_bundle "$REL"); else REL=$(cd "$REL" && pwd); fi
verify_release "$REL"
NEW_VERSION=$(setting "$REL/images.env" EIRS_VERSION)
OLD_VERSION=$(setting "$DIR/images.env" EIRS_VERSION)
log "Updating from ${OLD_VERSION:-unknown} to ${NEW_VERSION:-unknown}"

cd "$DIR"
# 2. A fresh full backup of the running system.
log "Taking a full backup first"
compose run --rm backup full
compose run --rm backup files

# Keep the old release so it can be put back.
mkdir -p "$DIR/previous"
cp "$DIR/images.env" "$DIR/previous/images.env"
cp "$DIR/docker-compose.yml" "$DIR/mysql.cnf" "$DIR/nginx.conf" "$DIR/previous/"
[ ! -f "$DIR/images.env.sigstore.json" ] || cp "$DIR/images.env.sigstore.json" "$DIR/previous/"

rollback() {
  warn "The new release did not start properly. Putting the previous images back."
  cp "$DIR/previous/images.env" "$DIR/images.env"
  cp "$DIR/previous/docker-compose.yml" "$DIR/previous/mysql.cnf" "$DIR/previous/nginx.conf" "$DIR/"
  [ ! -f "$DIR/previous/images.env.sigstore.json" ] || cp "$DIR/previous/images.env.sigstore.json" "$DIR/"
  chmod 0644 "$DIR/mysql.cnf"
  compose up -d --wait || true
  warn "Rolled back to ${OLD_VERSION:-the previous release}. If the database was changed in a way the old release cannot use, restore from the backup taken just now (docs/backup-and-restore.md)."
}

# A running shell script must not be overwritten in place: write a new file, then move it over.
replace_file() { cp "$1" "$2.new" && mv -f "$2.new" "$2"; }

# 3. Install the new files and pull.
for f in docker-compose.yml mysql.cnf nginx.conf.template lib.sh install.sh update.sh ctl.sh README.md; do
  [ ! -f "$REL/$f" ] || replace_file "$REL/$f" "$DIR/$f"
done
chmod 700 "$DIR"/*.sh
chmod 0644 "$DIR/mysql.cnf"
cp "$REL/images.env" "$DIR/images.env"
cp "$REL/images.env.sigstore.json" "$DIR/images.env.sigstore.json"
render_nginx "$DIR/nginx.conf.template" "$(setting "$DIR/.env" EIRS_HOST)" "$DIR/nginx.conf"

if ! { compose pull && compose up -d --wait db && check_database_settings && prepare_database; }; then
  rollback
  die "Update failed before the programs were restarted."
fi

# 4. Restart on the new images.
if compose up -d --wait && wait_for_api; then
  log "Updated to ${NEW_VERSION:-the new release}. Old images are kept until you run: docker image prune"
else
  rollback
  die "Update failed: the API did not become healthy."
fi
