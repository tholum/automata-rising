#!/bin/sh
# Ubuntu 24.04, clang-18, lld-18. No system install of WASI needed.
set -eu
cd "$(dirname "$0")"
out=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
curl -fsSL https://codeload.github.com/quickjs-ng/quickjs/tar.gz/refs/tags/v0.19.0 -o qjs.tar.gz
echo '99e20b45dc75293abad3a795957de1a5302e16bdbc707c93550aaf20c9891baf  qjs.tar.gz' | sha256sum -c -
tar xf qjs.tar.gz
apt download wasi-libc libclang-rt-18-dev-wasm32
for f in *.deb; do dpkg-deb -x "$f" .; done
cd quickjs-0.19.0
cp LICENSE "$out/LICENSE.quickjs"
clang-18 --target=wasm32-wasi --sysroot="$tmp/usr" -mexec-model=reactor \
  -resource-dir="$tmp/usr/lib/llvm-18/lib/clang/18" -isystem "$(clang-18 -print-resource-dir)/include" \
  -O3 -DNDEBUG -I. -mno-bulk-memory -Wl,-z,stack-size=262144,--max-memory=8388608,--strip-all,--threads=4 \
  quickjs.c dtoa.c libregexp.c libunicode.c "$out/bridge.c" "$out/memory.c" -o "$out/quickjs.wasm"
chmod 644 "$out/quickjs.wasm"
# binaryen (wasm-dis) checks the linked libc too.
BINARYEN_CORES=4 wasm-dis "$out/quickjs.wasm" -o "$tmp/reactor.wat"
if grep -Eq 'memory\.(copy|fill)' "$tmp/reactor.wat"; then
    echo 'unexpected bulk-memory operation' >&2
    exit 1
fi
