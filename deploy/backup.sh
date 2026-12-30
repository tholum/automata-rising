#!/bin/bash
set -euo pipefail
cd /var/lib/automatarising
mkdir -p backups
tmp=$(mktemp backups/.backup.XXXXXXXX)
trap 'rm -f "$tmp"' EXIT
sqlite3 ar.db '.timeout 10000' ".backup '$tmp'"
test "$(sqlite3 "$tmp" 'pragma quick_check')" = ok
mv "$tmp" "backups/$(date -u +%F).sqlite"
find backups -type f -name '*.sqlite' -mmin +10079 -delete
