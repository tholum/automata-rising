# /// script
# dependencies = ["requests", "websocket-client", "aiohttp"]
# ///
"""Load only a disposable local instance, never a remote service."""
import argparse
import asyncio
import tempfile
import time
from pathlib import Path

import aiohttp

from http_suite import Server, SCRIPT, TELE


async def main(s, args):
    s.settings(test_limit=100, signup_limit=100, api_limit=10000, socket_limit=150, auto_step_up=False)
    games = []
    keys = []
    players = []
    for i in range(8):
        key = s.signup(f"load{i}")
        source = "function think(g) {}" if args.worker else "long"
        s.call("scripts/bot", key, data=source, method="PUT")
        entry = TELE if i % 2 else SCRIPT
        if i % 2:
            entry = {"entry": {**entry["entry"], "script": "bot"}}
        gid = s.call("games", key, {"players": 8, **entry, "fill_with_bots": True})["id"]
        games.append(gid)
        keys.append(key)
        if i % 2:
            players.append((gid, key))
    for gid, i in zip(games, range(8)):
        # The disposable instance is the only destination of generated credentials.
        s.call(f"games/{gid}/start", keys[i], {})
    for gid in games:
        s.wait(gid)
    async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(limit=140)) as http:
        async def connect(gid, key=None):
            return await http.ws_connect(s.api + "matches/" + gid + ("/play" if key else "/watch"),
                                         protocols=[key] if key else [])
        sockets = await asyncio.gather(*(connect(games[i % 8]) for i in range(100)),
                                       *(connect(*pair) for pair in players))
        start = time.monotonic()

        async def receive(index, ws):
            count = 0
            try:
                async with asyncio.timeout(args.seconds):
                    while True:
                        msg = await ws.receive_json()
                        if index >= 100:
                            assert msg["type"] == "view", msg
                            await ws.send_json({"orders": [], "memo": "ready"})
                        count += 1
            except TimeoutError:
                pass
            await ws.close()
            return count
        counts = await asyncio.gather(*(receive(i, w) for i, w in enumerate(sockets)))
        assert all(counts[100:])
        assert all(counts[i] for i in range(0, 100, 2))
        if args.seconds < 115:
            assert not any(counts[i] for i in range(1, 100, 2))
        if args.seconds > 122:
            assert all(counts)
        assert s.call("status")["live_matches"] == 8
        print(f"8 matches x 8 seats, 4 telegraphs ({sum(counts[100:])} views), "
              f"100 spectators ({sum(counts[:100])} messages), {time.monotonic()-start:.1f} s")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker", type=Path, help="absolute path to a real ar-worker")
    parser.add_argument("--seconds", type=int, default=10)
    opts = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        server = Server(directory, opts.worker)
        try:
            asyncio.run(main(server, opts))
        finally:
            server.stop()
