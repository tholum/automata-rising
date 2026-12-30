#!/bin/bash
# Exercise worker startup on a host with hard limits below the worker defaults.
set -euo pipefail
cd "$(dirname "$0")/../../.."
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-/tmp/ar-target-server}
cargo build -p ar-server --bins --examples
n=$(ulimit -Hu)
if [[ $n == unlimited || $n -gt 7718 ]]; then n=7718; fi
exec prlimit --nproc="$n:$n" --nofile=48:48 -- uv run --script crates/server/tests/http_suite.py Integration.test_worker_and_restart
