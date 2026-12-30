# AutomataRising on Ubuntu 24.04

The deployment builds locally and sends a release archive over SSH. Run on
x86_64 Ubuntu 24.04 with stable Rust, wasm-pack, the wasm32-unknown-unknown
target, a C build toolchain, binutils, Node 22+ and npm. The destination needs
Ubuntu 24.04 x86_64, systemd, sudo without a password for the deploying user,
nginx, nftables, sqlite3, curl, python3, certbot and python3-certbot-nginx.
Point automatarising.timholum.com to that host first.

```sh
export CARGO_TARGET_DIR=/tmp/ar-target-server
deploy/deploy.sh user@host
ssh -t user@host 'sudo certbot --nginx -d automatarising.timholum.com --redirect'
```

The initial site is HTTP only. Complete TLS before signing up or entering
credentials. The installer keeps an existing site intact for certbot.
The first installation creates a private admin token file at
`/root/automatarising-initial-token` on the destination. Retrieve privately,
store in a password manager and remove the file. To rotate, run
`/opt/automatarising/current/ar-server admin-token` on a private terminal,
replace only AR_ADMIN_HASH in root-owned mode 0600 `/etc/automatarising.env`
and restart ar-server. Login sessions expire in eight hours or on restart.

The unit binds to 127.0.0.1:8787. nginx replaces forwarded address headers.
Only local proxies should reach this port. Check `curl -fsS http://127.0.0.1:8787/healthz`,
`systemctl status ar-server ar-blocks.path ar-backup.timer`, `journalctl -u ar-server -u ar-blocks`
and `sudo nft list table inet automatarising`. The installer tests nginx,
switches the current symlink, checks server health, reloads block sets and nginx,
then keeps one previous release. A failed switch restores the earlier release
and units if available. The database and settings persist. Rollback does not
rewind the database. A restart voids running games and preserves open lobbies.

## The main branch is what is running

`main` always holds the code that is live. Work on a branch. To release, merge it
into `main`, deploy from a clean checkout of `main` straight away, and check the
site. If the deploy fails and rolls back, take the merge out of `main` again.

## Configuration

- AR_ADMIN_HASH is the lowercase hex SHA-256 of the high-entropy login token.
  Omit it to disable admin login. Never put the login token itself in the env file.
- AR_ALLOW is a comma-separated list of CIDRs (use /32 or /128 for single hosts).
  These and loopback are protected from blocks. Active admin IPs are protected too.
  The root loader independently excludes loopback and AR_ALLOW. Admin blocks
  apply to web ports 80 and 443 on the host, including other sites on those ports.
- AR_DB_MB defaults to 1024 MiB. Above it, signups, script uploads and notebook
  changes are refused until space is cleared.
- AR_REPLAY_MB defaults to 1024 MiB. AR_MAX_MATCHES initializes the admin setting
  on a new database, default 8, allowed range 1 through 8. Subsequent admin settings persist.
- AR_CHECK_WORKER=1 in the unit requires an isolated script check and a tiny
  offline match before listening. The installer verifies this readiness flag.
- AR_BIND, AR_DB, AR_WORKER, AR_REPLAYS and AR_BLOCK_FILE are set by the unit.
  The backup and root block loader use the same fixed paths. Leave those paths
  unchanged unless also adjusting the other services. AR_WEB defaults to web/dist,
  AR_GUIDE to docs/LLM.md under the release directory.
- Online SQLite backups run nightly at 03:12 server time. They are checked with
  PRAGMA quick_check and retained in /var/lib/automatarising/backups for seven days.
  They contain private data. Keep any off-host copies encrypted.

The service runs as automata in a 1400 MiB cgroup with at most 96 tasks. Worker
children inherit no keys or open server descriptors. They use a seccomp syscall
allow list, a second filter installed at worker entry, rlimits and Landlock ABI 3
for read/execute access to the binary and dynamic libraries. This works without
Ubuntu's AppArmor-restricted unprivileged user namespaces. Missing support makes
worker launch fail. Wasmtime needs executable mappings, so MemoryDenyWriteExecute
is deliberately absent. The separate root-owned path unit accepts only parsed
IP networks and Unix expirations. No user-provided text is executed.

## Local testing

```sh
export CARGO_TARGET_DIR=/tmp/ar-target-server
cargo build -p ar-server --bins --examples
cargo build --release -p ar-worker
uv run --script crates/server/tests/http_suite.py
REAL_WORKER="$CARGO_TARGET_DIR/release/ar-worker" uv run --script crates/server/tests/http_suite.py Integration.test_live Integration.test_lab_replay
uv run --script crates/server/tests/loadtest.py --worker "$CARGO_TARGET_DIR/release/ar-worker" --seconds 125
```

The HTTP suite uses a temporary directory, ephemeral loopback port and the
isolated fixture. The delay test really waits two minutes. The load test starts
its own disposable server with eight eight-seat matches, four telegraphs and
100 spectators. Omit --worker for the fixture and use --seconds 10 for a quick
run. The long test also requires delayed spectators to receive frames.
