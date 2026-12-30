#!/bin/bash
# Usage: deploy/deploy.sh [user@]host. Ubuntu 24.04 x86_64 build host.
set -euo pipefail
cd "$(dirname "$0")/.."
host=${1:?Usage: deploy/deploy.sh [user@]host}
[[ $host != -* ]]
# shellcheck source=/dev/null
source /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 && $(uname -m) == x86_64 ]] || {
    echo 'Build on x86_64 Ubuntu 24.04.' >&2
    exit 1
}
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-/tmp/ar-target-server}
cargo build --locked --release -p ar-server -p ar-worker
bash crates/sim-wasm/build.sh
npm --prefix web ci
npm --prefix web run build
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage"/{docs,web,deploy}
install -m 0755 "$CARGO_TARGET_DIR"/release/ar-{server,worker} "$stage/"
strip --strip-debug "$stage"/ar-{server,worker}
install -m 0644 docs/LLM.md "$stage/docs/"
cp -R web/dist "$stage/web/"
install -m 0644 deploy/*.{sh,service,path,timer,conf,py,nft} "$stage/deploy/"
test -s "$stage/web/dist/index.html"
printf 'function think(g) {}' | "$stage/ar-worker" --check | grep -q '"ok":true'
release="$(date -u +%Y%m%dT%H%M%SZ)-$(git rev-parse --short HEAD)"
dest="/opt/automatarising/releases/$release"
# Client computes dest from UTC time and a git object id.
# shellcheck disable=SC2029
tar -C "$stage" -czf - . | ssh "$host" "sudo -n bash -c 'set -eu; mkdir -p /opt/automatarising/releases; mkdir -m 755 $dest; cd $dest; tar -xzf - --no-same-owner; chmod 755 .; bash deploy/install.sh'"
