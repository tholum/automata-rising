#!/bin/bash
# Executed from a newly unpacked, root-owned release directory on the target.
set -euo pipefail
base=/opt/automatarising
release=$(pwd -P)
[[ $release == "$base"/releases/* && $EUID == 0 ]]
for binary in sqlite3 nft nginx curl python3; do command -v "$binary" >/dev/null; done
id automata >/dev/null 2>&1 || useradd --system --home-dir /var/lib/automatarising --shell /usr/sbin/nologin automata
install -d -m 0750 -o automata -g automata /var/lib/automatarising
if [[ ! -e /etc/automatarising.env ]]; then
    (
        umask 077
        ./ar-server admin-token > /root/automatarising-initial-token
        grep '^AR_ADMIN_HASH=' /root/automatarising-initial-token > /etc/automatarising.env
        printf '%s\n' 'AR_REPLAY_MB=1024' 'AR_ALLOW=' >> /etc/automatarising.env
    )
    echo 'Store the new token from /root/automatarising-initial-token securely, then remove that file.'
fi
site=/etc/nginx/sites-available/automatarising
if [[ ! -e $site ]]; then
    install -m 0644 deploy/nginx.conf "$site"
fi
ln -sfn "$site" /etc/nginx/sites-enabled/automatarising
nginx -t
previous=$(readlink -e "$base/current" || true)
switch_to() {
    local target=$1
    ln -sfn "$target" "$base/.next"
    mv -Tf "$base/.next" "$base/current"
    install -m 0644 "$target"/deploy/ar-*.{service,path,timer} /etc/systemd/system/
    systemctl daemon-reload
}
healthy() {
    for _ in $(seq 1 20); do
        if curl -fsS --max-time 2 http://127.0.0.1:8787/healthz 2>/dev/null | grep -q "$1"; then
            return 0
        fi
        sleep 1
    done
    return 1
}
rollback() {
    trap - ERR
    echo 'Health or installation check failed.' >&2
    if [[ -d "$previous" && "$previous" != "$release" ]]; then
        switch_to "$previous"
        systemctl restart ar-server
        healthy '"ok":true'
        systemctl restart ar-blocks.path ar-blocks.service
        echo "Restored $previous" >&2
    else
        systemctl stop ar-server || true
        echo 'No earlier release was available.' >&2
    fi
    exit 1
}
set -E
trap rollback ERR
switch_to "$release"
systemctl enable ar-server ar-blocks.path ar-blocks.service ar-backup.timer
systemctl restart ar-server
healthy '"worker_checked":true'
systemctl restart ar-blocks.path ar-blocks.service ar-backup.timer
systemctl reload nginx
trap - ERR
if [[ -d "$previous" && "$previous" != "$release" ]]; then
    ln -sfn "$previous" "$base/previous"
fi
for old in "$base"/releases/*; do
    if [[ "$old" != "$previous" && "$old" != "$release" && -d "$old" ]]; then
        rm -rf -- "$old"
    fi
done
echo "Healthy release: $release"
