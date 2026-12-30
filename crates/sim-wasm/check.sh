#!/usr/bin/env bash
# Plays recorded matches in wasm (node) and compares hashes and results with the native run.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/ar-target-sim}"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
(cd "$here/../.." && cargo build -q --release -j8 -p ar-cli)
"$here/build.sh" "$tmp/wasm" >/dev/null 2>&1
echo '{"type":"module"}' > "$tmp/package.json"
i=0
for a in "foundry 2" "gearworks 5" "causeway 8"; do i=$((i+1)); "$CARGO_TARGET_DIR/release/ar" trace $a $i > "$tmp/$i.json"; done
cp "$here/check.mjs" "$tmp/check.mjs"
node "$tmp/check.mjs" "$tmp"
