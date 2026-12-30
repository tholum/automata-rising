#!/bin/bash
set -euo pipefail
cd /var/lib/automatarising
mkdir -p backups
# Leave at least 2 GiB free, so that a backup can never stop the game.
need=$(( $(stat -c %s ar.db) + 2147483648 ))
free=$(df --output=avail -B1 . | tail -1)
if (( free < need )); then echo "Not enough free space for a backup" >&2; exit 1; fi
tmp=$(mktemp backups/.backup.XXXXXXXX)
trap 'rm -f "$tmp"' EXIT
sqlite3 ar.db '.timeout 10000' ".backup '$tmp'"
test "$(sqlite3 "$tmp" 'pragma quick_check')" = ok
mv "$tmp" "backups/$(date -u +%F).sqlite"
find backups -type f -name '*.sqlite' -mmin +10079 -delete
