"""Run from repo root on Linux after building ar-worker and the meter example.

cargo build --release -p ar-worker
cargo build --release -p ar-sandbox --example meter
python3 crates/worker/bench.py
"""
import json
import os
from pathlib import Path
import subprocess
import tempfile


BIN = Path(os.environ.get("CARGO_TARGET_DIR", "target")) / "release"


def measure(cmd, data=b""):
    # GNU time uses wait4. Account for user and kernel time on every thread
    # of the measured child, excluding this driver and unrelated children.
    with tempfile.NamedTemporaryFile() as stats:
        output = subprocess.check_output(
            ["/usr/bin/time", "-f", "%U %S %M", "-o", stats.name, *cmd],
            input=data, env={**os.environ, "LC_ALL": "C"})
        user, system, rss = map(float, stats.read().split())
    return output, user + system, rss / 1024


def match(label, script):
    seats = [dict(name=str(i), script=script, telegraph=False) for i in range(8)]
    config = dict(rules=1, players=8, seed=1, map="foundry")
    start = dict(match_id=label, realtime=False, config=config, seats=seats)
    output, cpu, rss = measure([BIN / "ar-worker"], json.dumps(start).encode() + b"\n")
    lines = output.splitlines()
    if label != "spin":
        assert not any(b'"level":"error"' in line for line in lines)
    end = json.loads(lines[-1])
    assert end["type"] == "end", end
    result = end["result"]
    fuel = sum(s["fuel"] for s in result["stats"])
    if label == "spin":
        assert fuel == 24_000_000_000
    print(f'{label}: {result["end_tick"]} ticks, {fuel} fuel, {cpu:.2f} CPU s, '
          f'{rss:.2f} MiB peak RSS, verified {end["final_hash"]}', flush=True)


if __name__ == "__main__":
    match("house", None)
    match("spin", "function think(){while(true){}}")
    match("memory", "const a=new Uint8Array(7000000);function think(g){a[g.tick]++}")
    for case in "mix loop fill set copy repeat slice concat sort regex cache gc orders log".split():
        output, cpu, _ = measure([BIN / "examples/meter", case])
        _, fuel, ticks = output.split()
        assert int(ticks) == 4000, (case, ticks)
        print(f"{case}: {cpu * 1e9 / int(fuel):.3f} CPU s per billion fuel", flush=True)
