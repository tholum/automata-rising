#!/usr/bin/env bash
# Builds the browser simulation into web/src/wasm/ (or the directory given as first argument).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:-$here/../../web/src/wasm}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/ar-target-sim}"
mkdir -p "$out"
wasm-pack build "$here" --release --target web --out-dir "$(cd "$out" && pwd)" --out-name ar_sim --no-pack
