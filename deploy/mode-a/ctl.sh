#!/usr/bin/env bash
# Runs docker compose for this installation, with the right settings files.
#   ./ctl.sh ps | logs api | up -d | down | run --rm tools pnpm ...
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$DIR/lib.sh"
cd "$DIR"
compose "$@"
