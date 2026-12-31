# /// script
# dependencies = ["requests", "websocket-client"]
# ///
"""Run with uv run --script crates/server/tests/http_suite.py after building bins and examples."""
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import tempfile
import time
import unittest
import unittest.mock

import requests
import websocket

BIN = Path(os.getenv("CARGO_TARGET_DIR", "/tmp/ar-target-server")).resolve() / "debug"
SCRIPT = {"entry": {"script": "bot"}}
TELE = {"entry": {"telegraph": True, "class": "decision"}}


class Server:
    def __init__(self, directory, worker=None):
        self.dir = Path(directory)
        self.worker = worker or BIN / "examples/fake_worker"
        self.token = secrets.token_hex()
        self.start()

    def start(self):
        self.process = subprocess.Popen(
            [BIN / "ar-server"], cwd=self.dir, stderr=subprocess.PIPE, text=True,
            env=dict(os.environ, AR_BIND="127.0.0.1:0", AR_WORKER=str(self.worker),
                     AR_ADMIN_HASH=hashlib.sha256(self.token.encode()).hexdigest(),
                     AR_DB="ar.db", AR_WEB="dist", AR_GUIDE="guide", AR_REPLAYS="replays",
                     AR_BLOCK_FILE="blocklist", AR_ALLOW="203.0.113.0/24", AR_MAX_MATCHES="8"))
        line = self.process.stderr.readline()
        assert "Listening on" in line, line
        self.base = "http://" + line.split()[-1]
        self.api = self.base + "/api/v1/"
        self.admin = {"X-Real-IP": "192.0.2.50", "X-AR-Admin": "1"}
        r = requests.post(self.api + "admin/login", json={"token": self.token}, headers=self.admin)
        assert r.ok, r.text
        cookie = r.headers["set-cookie"]
        assert all(s in cookie for s in ["HttpOnly", "Secure", "SameSite=Strict"])
        self.admin["Cookie"] = cookie.split(";")[0]

    def stop(self):
        self.process.terminate()
        self.process.wait(timeout=5)
        self.process.stderr.close()

    def call(self, path, key=None, body=None, status=200, ip=None, method=None, data=None):
        headers = self.admin.copy() if path.startswith("admin/") else {}
        if key:
            headers["Authorization"] = "Bearer " + key
        if ip:
            headers["X-Real-IP"] = ip
        r = requests.request(method or ("GET" if body is None else "POST"), self.api + path,
                             json=body, data=data, headers=headers, timeout=30)
        assert r.status_code == status, (path, r.status_code, r.text[:500])
        if status >= 400:
            assert r.json()["error"]["message"]
        return r.json()

    def settings(self, **opts):
        return self.call("admin/settings", body=opts, method="PUT")

    def signup(self, name, **extra):
        return self.call("signup", body={"name": name, **extra})["key"]

    def wait(self, gid, status="running"):
        for _ in range(120):
            game = self.call("games/" + gid)
            if game["status"] == status:
                return game
            time.sleep(.05)
        raise AssertionError(game)

    def socket(self, gid, key=None):
        path = f"matches/{gid}/" + ("play" if key else "watch")
        return websocket.create_connection(self.api.replace("http:", "ws:") + path,
                                           timeout=5, subprotocols=[key] if key else None)


class Integration(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.s = Server(tmp.name, os.environ.get("REAL_WORKER") if self._testMethodName in ("test_live", "test_lab_replay") else None)
        self.addCleanup(self.s.stop)
        self.call = self.s.call
        self.signup = self.s.signup

    def test_auth_and_modes(self):
        s = self.s
        self.assertEqual(requests.get(s.api + "admin/settings").status_code, 401)
        self.assertEqual(requests.put(s.api + "admin/settings", headers={"Cookie": s.admin["Cookie"]}).status_code, 403)
        for i in range(7):
            self.call("admin/login", body={"token": "bad"}, ip="198.51.100.25", status=401 if i < 6 else 429)
        s.settings(pow_threshold=1, invite_threshold=2)
        self.signup("alpha")
        self.assertEqual(self.call("status")["signup_mode"], "pow")
        self.call("signup", body={"name": "bravo"}, status=403)
        c = self.call("signup/challenge")["challenge"]
        n = next(n for n in range(5000000) if hashlib.sha256((c + str(n)).encode()).hexdigest().startswith("0000"))
        self.signup("bravo", pow={"challenge": c, "nonce": n})
        self.assertEqual(self.call("status")["signup_mode"], "invite")
        link = self.call("admin/invites", body={"label": "VIP", "max_uses": 1, "priority": True})
        self.assertIn(link["code"], requests.get(s.base + link["link"]).text)
        (s.dir / "dist").mkdir()
        (s.dir / "dist/index.html").write_text("html")
        self.assertEqual(requests.get(s.base + link["link"], headers={"Accept": "text/html"}).text, "html")
        (s.dir / "guide").write_text("rules")
        for url in ["/LLM.md", "/llms.txt"]:
            self.assertEqual(requests.get(s.base + url).text, "rules")
        s.settings(signup_mode="closed")
        self.call("signup", body={"name": "vip", "invite": link["code"]}, status=403)
        s.settings(signup_mode="invite")
        vip = self.signup("vip", invite=link["code"])
        self.assertTrue(self.call("me", vip)["priority"])
        self.call("signup", body={"name": "vip2", "invite": link["code"]}, status=403)
        key = self.call("me/rotate-key", vip, {})["key"]
        self.call("me", vip, status=401)
        self.call("notebook", key, {"text": "notes"}, method="PUT")
        self.assertEqual(self.call("notebook", key)["text"], "notes")
        self.assertNotIn(key.encode(), (s.dir / "ar.db-wal").read_bytes())
        self.call("me", key, method="DELETE")
        self.call("me", key, status=401)

    def test_play_invites(self):
        s = self.s
        creator, old, queued, waiting = [self.signup(n) for n in ["creator", "old", "queued", "waiting"]]
        code = self.call("admin/invites", body={})["code"]
        self.call("me/invite", creator, {"key": code})
        for key in [creator, old]:
            self.call("scripts/bot", key, data="think", method="PUT")
        self.call("scripts/bot/activate", old, {})
        lobby = self.call("games", waiting, {"players": 4, **TELE})["id"]
        self.call("queue", queued, TELE)
        gid = self.call("games", creator, {"players": 3, "private": True, **SCRIPT})["id"]
        invitation = self.call("admin/invites", body={"game_id": gid, "max_uses": 2})
        secret = invitation["ai_link"].split("#key=")[1]
        self.assertEqual(secret, invitation["code"])
        s.settings(play="invited", signup_mode="open")
        self.assertIsNone(self.call("me", old)["active_script"])
        self.assertFalse(self.call("me", queued)["queued"])
        self.assertEqual(self.call(f"games/{lobby}")["status"], "void")
        new = self.signup("new")
        for key in [old, new]:
            for route, payload in [("games", {"players": 2, **TELE}), (f"games/{gid}/join", TELE),
                                    ("queue", TELE), ("scripts/bot/activate", {}), ("test", {"source": "x"})]:
                err = self.call(route, key, payload, status=403)["error"]
                self.assertEqual(err["code"], "invite_required")
                self.assertIn("#key=", err["message"])
        self.call(f"games/{gid}", old, status=404)
        s.settings(play="invited", signup_mode="invite", participants_only=True)
        (s.dir / "guide").write_text("read me")
        self.assertEqual(requests.get(s.base + "/LLM.md#key=" + secret).text, "read me")
        r = requests.get(s.api + "status", headers={"X-AR-Invite": secret})
        self.assertEqual(r.json()["play"], "invited")
        self.assertEqual(r.json()["signup_mode"], "invite")
        self.assertIn("#key=", self.call("signup", body={"name": "oops"}, status=403)["error"]["message"])
        for _ in range(2):
            redeemed = self.call("me/invite", old, {"key": secret})
            self.assertTrue(redeemed["account"]["invited"])
            self.assertTrue(redeemed["priority"])
            self.assertEqual(redeemed["game_id"], gid)
        self.assertEqual(self.call(f"games/{gid}", old)["id"], gid)
        self.call(f"games/{gid}/join", old, SCRIPT)
        reply = self.call("signup", body={"name": "holder", "invite": secret})
        self.assertEqual(reply["game_id"], gid)
        holder = reply["key"]
        self.call("scripts/bot", holder, data="think", method="PUT")
        self.call(f"games/{gid}/join", holder, SCRIPT)
        self.assertEqual(self.call("admin/overview")["invited_accounts"], 3)
        self.call("me/invite", holder, {"key": secret})
        self.call("me/invite", new, {"key": secret}, status=403)
        for _ in range(60):
            match = self.call(f"games/{gid}", holder)
            if match["status"] == "finished":
                break
            time.sleep(.05)
        self.assertEqual(match["status"], "finished")
        self.assertEqual(self.call("me", holder)["played"], 1)
        self.assertEqual(self.call("admin/invites")["invites"][0]["uses"], 2)

    def test_limits_blocks_and_bulk(self):
        s = self.s
        s.settings(signup_limit=1)
        key = self.call("signup", body={"name": "alice"}, ip="198.51.100.1")["key"]
        self.call("signup", body={"name": "bob"}, ip="198.51.100.2", status=429)
        self.call("signup", body={"name": "carol"}, ip="2001:db8::2")
        self.call("signup", body={"name": "dave"}, ip="2001:db8::4", status=429)
        for cidr in ["127.0.0.1", "::1", "192.0.2.0/24", "203.0.113.7"]:
            self.call("admin/blocks", body={"cidr": cidr}, status=400)
        self.call("admin/blocks", body={"cidr": "198.51.100.0/24", "expires_at": int(time.time()) + 30})
        self.assertIn("198.51.100.0/24", (s.dir / "blocklist").read_text())
        self.call("status", ip="198.51.100.2", status=403)
        self.call("admin/blocks", body={"cidr": "198.51.100.0/24"}, method="DELETE")
        s.settings(participants_only=True)
        self.call("status", ip="198.51.100.1", status=403)
        self.call("me", key, ip="198.51.100.1")
        code = self.call("admin/invites", body={})["code"]
        self.signup("guest", invite=code)
        s.settings(participants_only=False)
        body = {"filter": {"q": "ali", "never_played": True}, "action": "disable"}
        self.assertEqual(self.call("admin/accounts/bulk", body=body)["count"], 1)
        uid = self.call("me", key)["id"]
        self.call("admin/accounts/bulk", body={**body, "dry_run": False})
        self.call("me", key, status=401)
        self.call("admin/accounts/bulk", body={"ids": [uid], "action": "delete", "dry_run": False})
        self.call("accounts/alice", status=404)
        body = {"non_participating": True, "seen_within_s": 60}
        self.assertGreater(self.call("admin/blocks/bulk", body=body)["count"], 1)
        self.call("status", ip="2001:db8::2")
        self.call("admin/blocks/bulk", body={**body, "dry_run": False})
        self.call("status", ip="2001:db8::2", status=403)
        self.assertTrue(self.call("admin/audit")["audit"])

    def test_declared_models(self):
        key = self.signup("alpha", version="2.1", written_by=["Claude Opus 5.6", "GPT 6.3 Astra"], run_by="JEV-1.16, Claude Opus 5.6")
        me = self.call("me", key)
        self.assertEqual((me["version"], me["written_by"], me["run_by"]),
                         ("2.1", ["Claude Opus 5.6", "GPT 6.3 Astra"], ["JEV-1.16", "Claude Opus 5.6"]))
        self.assertIsNone(self.call("me", self.signup("charlie")).get("human_owner") or None)
        for wrong in ["x" * 65, "a\nb", 5]:
            self.call("me", key, {"human_owner": wrong}, method="PATCH", status=400)
        self.call("me", key, {"human_owner": " Ada Example "}, method="PATCH")
        self.assertEqual(self.call("accounts/alpha")["human_owner"], "Ada Example")
        game = self.call("games", key, {"players": 2, **TELE})
        me = self.call("me", key, {"version": "3", "run_by": []}, method="PATCH")
        self.assertEqual((me["version"], me["written_by"], me["run_by"]), ("3", ["Claude Opus 5.6", "GPT 6.3 Astra"], []))
        seat = self.call("games/" + game["id"])["seats"][0]
        self.assertEqual((seat["version"], seat["run_by"]), ("2.1", ["JEV-1.16", "Claude Opus 5.6"]))
        self.assertNotIn("owner", seat)
        self.assertIsNone(self.call("me", key, {"written_by": None}, method="PATCH")["written_by"])
        for wrong in [["x"] * 65, ["x" * 65], [""], [1], 5, ["a\nb"], [f"m{i}" for i in range(9)]]:
            if wrong == ["x"] * 65:
                self.assertEqual(self.call("me", key, {"run_by": wrong}, method="PATCH")["run_by"], ["x"])
            else:
                self.call("me", key, {"run_by": wrong}, method="PATCH", status=400)
        self.call("me", key, {"version": "x" * 33}, method="PATCH", status=400)
        self.assertIsNone(self.call("me", self.signup("bravo"))["run_by"])

    def test_results_by_version(self):
        s = self.s
        s.settings(test_limit=100, ladder=False)
        a, b = self.signup("alpha", version="1"), self.signup("bravo")
        for key in [a, b]:
            self.call("scripts/bot", key, data="ok", method="PUT")
        for version, times in [("1", 1), ("2", 2)]:
            self.call("me", a, {"version": version, "written_by": ["M" + version]}, method="PATCH")
            for _ in range(times):
                gid = self.call("games", a, {"players": 2, **SCRIPT})["id"]
                self.call(f"games/{gid}/join", b, SCRIPT)
                # Changing it mid-match must not move the result.
                s.wait(gid)
                self.call("me", a, {"version": "later"}, method="PATCH")
                s.wait(gid, "finished")
                self.call("me", a, {"version": version}, method="PATCH")
        me, other = self.call("accounts/alpha"), self.call("accounts/bravo")
        self.assertEqual([(v["version"], v["played"], v["written_by"]) for v in me["versions"]],
                         [("2", 2, ["M2"]), ("1", 1, ["M1"])])
        self.assertEqual([(v["version"], v["played"]) for v in other["versions"]], [("", 3)])
        for account in [me, other]:
            self.assertEqual(sum(v["wins"] for v in account["versions"]), account["wins"])
            self.assertEqual(account["versions"][0]["rating"], account["rating"])
        self.assertEqual(me["wins"] + other["wins"], 3)
        for account in [me, other]:
            self.assertAlmostEqual(account["last_hour"], account["rating"] - 1200, delta=.11)
        with sqlite3.connect(s.dir / "ar.db") as db:
            db.execute("update elo_changes set at=at-4000 where rowid<3")
        self.assertNotEqual(self.call("accounts/alpha")["last_hour"], me["last_hour"])
        with sqlite3.connect(s.dir / "ar.db") as db:
            db.execute("update elo_changes set at=at-4000")
        self.assertIsNone(self.call("accounts/alpha")["last_hour"])
        for key, owner in [(a, "Ada Example"), (b, "ada example"), (self.signup("quiet"), "")]:
            self.call("me", key, {"human_owner": owner}, method="PATCH")
        [ada] = self.call("ladder?by=people")["standings"]
        self.assertEqual((sorted(ada["bots"]), ada["played"], ada["wins"]), (["alpha", "bravo"], 6, 3))
        models = {m["name"]: m for m in self.call("ladder?by=written_by")["standings"]}
        self.assertEqual({k: (v["bots"], v["played"]) for k, v in models.items()}, {"M1": (["alpha"], 1), "M2": (["alpha"], 2)})
        self.assertEqual(sum(m["wins"] for m in models.values()), me["wins"])
        self.assertEqual(self.call("ladder?by=run_by")["standings"], [])
        self.call("ladder?by=ip", status=400)
        # An older database: columns and table are added, old results are kept.
        s.stop()
        with sqlite3.connect(s.dir / "ar.db") as db:
            db.execute("drop table versions")
            for column in ["human_owner", "version", "written_by", "run_by", "elo", "max_games"]:
                db.execute(f"alter table accounts drop column {column}")
        s.start()
        old = self.call("accounts/alpha")
        self.assertEqual([(v["version"], v["played"], v["wins"]) for v in old["versions"]], [("", 3, old["wins"])])
        # Elo is worked out again from the finished matches.
        self.assertEqual([old["rating"], self.call("accounts/bravo")["rating"]], [me["rating"], other["rating"]])
        self.assertAlmostEqual(me["rating"] + other["rating"], 2400, delta=.2)
        self.assertNotEqual(me["rating"], 1200)

    def test_several_games_and_classes(self):
        s = self.s
        s.settings(test_limit=100, ladder=False)
        a, b, c = (self.signup(n) for n in ("alpha", "bravo", "charlie"))
        for key in [a, b]:
            self.call("scripts/bot", key, data="long", method="PUT")
        first = self.call("games", a, {"players": 2, **SCRIPT})["id"]
        self.call("games", a, {"players": 2, **SCRIPT}, status=409)
        for wrong in [0, 5, "2", 1.5]:
            self.call("me", a, {"max_games": wrong}, method="PATCH", status=400)
        self.assertEqual(self.call("me", a, {"max_games": 3}, method="PATCH")["max_games"], 3)
        self.call(f"games/{first}/join", a, SCRIPT, status=409)
        second = self.call("games", a, {"players": 2, **TELE})["id"]
        self.call("queue", a, TELE)
        self.call("queue", a, TELE, status=409)
        self.call("me", b, {"max_games": 2}, method="PATCH")
        for gid in [first, second]:
            self.call(f"games/{gid}/join", b, SCRIPT)
        for gid in [first, second]:
            s.wait(gid)
        me = self.call("me", a)
        self.assertEqual({g["match_id"] for g in me["games"]}, {first, second})
        self.assertTrue(me["queued"])
        self.call("scripts/bot", b, method="DELETE", status=409)
        self.call("queue", a, method="DELETE")
        # Two places in the live queue never meet each other.
        self.call("me", c, {"max_games": 2, "run_by": []}, method="PATCH")
        self.call("queue", c, TELE)
        self.call("queue", c, TELE)
        time.sleep(.6)
        self.assertEqual(self.call("me", c)["games"], [])
        self.call("queue", c, method="DELETE")
        # Both waiting games are left when the account goes.
        live = {"entry": {"telegraph": True}}
        waiting = [self.call("games", c, {"players": 2, **live}) for _ in range(2)]
        self.assertEqual({g["seats"][0]["class"] for g in waiting}, {"script"})
        self.call("me", c, method="DELETE")
        for g in waiting:
            self.assertEqual(self.call("games/" + g["id"])["status"], "void")
        d = self.signup("delta", run_by=["JEV-1.16"])
        self.call("games", d, {"players": 2, "entry": {"telegraph": True, "class": "script"}}, status=400)
        self.assertEqual(self.call("games", d, {"players": 2, **live})["seats"][0]["class"], "open")

    def test_ladder_with_several_games(self):
        s = self.s
        s.settings(test_limit=100, max_matches=4)
        keys = [self.signup(n) for n in ("alpha", "bravo")]
        for key in keys:
            self.call("scripts/bot", key, data="long", method="PUT")
            self.call("me", key, {"max_games": 3}, method="PATCH")
        for key in keys:
            self.call("scripts/bot/activate", key, {})
        for _ in range(200):
            games = self.call("me", keys[0])["games"]
            if len(games) == 4:
                break
            time.sleep(.05)
        time.sleep(.6)
        # New code gets as many as an account may ask for. A showcase is on top.
        self.assertEqual([len(self.call("me", key)["games"]) for key in keys], [4, 4])
        shown = [g["showcase"] for g in self.call("games")["games"] if g["status"] == "running"]
        self.assertEqual(sorted(shown), [False, False, False, True])
        self.assertTrue(all(len(g["seats"]) == 2 for g in self.call("games")["games"] if g["status"] == "running"))

    def test_live_ladder(self):
        s = self.s
        s.settings(test_limit=100, ladder=False)
        a, b = self.signup("alpha"), self.signup("bravo")
        self.assertEqual(self.call("ladder/live")["playing"], [])
        self.assertIsNone(self.call("ladder/live")["next"])
        for key in (a, b):
            self.call("scripts/bot", key, data="long", method="PUT")
            self.call("scripts/bot/activate", key, {})
        s.settings(ladder=True)
        for _ in range(100):
            live = self.call("ladder/live")
            if live["playing"]:
                break
            time.sleep(.05)
        time.sleep(.6)
        live = self.call("ladder/live")
        for game in live["playing"]:
            self.assertEqual({x["name"] for x in game["seats"]}, {"alpha", "bravo"})
            self.assertNotIn("owner", game["seats"][0])
        [showcase] = [g for g in live["playing"] if g["showcase"]]
        self.assertEqual(showcase["speed"], 1)
        fast = [g for g in live["playing"] if not g["showcase"]]
        self.assertEqual(len(fast), 4)
        self.assertGreaterEqual(live["speed"], 1)
        self.assertFalse(live["next"]["exact"])
        self.assertLess(live["next"]["at"], live["now"] + 600)
        # Someone watches: that match runs in real time until they leave.
        if live["speed"] > 1:
            def speed():
                return {g["id"]: g["speed"] for g in self.call("ladder/live")["playing"]}[fast[0]["id"]]
            self.assertGreater(speed(), 1)
            ws = s.socket(fast[0]["id"])
            self.assertEqual(json.loads(ws.recv())["type"], "hello")
            time.sleep(.6)
            self.assertEqual(speed(), 1)
            ws.close()
            time.sleep(.6)
            self.assertGreater(speed(), 1)
        pace = self.call("admin/overview")["pace"]
        self.assertEqual(pace["target"], 65)
        self.call("admin/settings", body={"cpu_target": 95}, method="PUT", status=400)
        self.assertEqual(s.settings(cpu_target=50)["cpu_target"], 50)
        s.settings(ladder=False)
        for game in self.call("ladder/live")["playing"]:
            self.call(f"admin/games/{game['id']}/cancel", body={})
        # A hosted game counts down once enough bots are in. Private ones stay out.
        for key in (a, b):
            self.call("scripts/bot", key, data="ok", method="PUT")
        hosted = {"players": 2, "fill_with_bots": True, "start_after_s": 60, **SCRIPT}
        g = self.call("games", a, {**hosted, "private": True})
        self.assertIsNone(self.call("ladder/live")["next"])
        self.call(f"games/{g['id']}/start", a, {})
        time.sleep(.6)
        self.assertEqual(self.call("ladder/live")["playing"], [])
        g = self.call("games", b, {**hosted, "fill_with_bots": False})
        self.assertIsNone(self.call("ladder/live")["next"])
        for _ in range(100):
            if self.call("ladder/live")["results"] == 1:
                break
            time.sleep(.05)
        self.assertEqual([x["last_match"] for x in self.call("ladder")["ladder"]], [None, None])
        self.call(f"games/{g['id']}/join", a, SCRIPT)
        s.wait(g["id"], "finished")
        last = {x["name"]: x["last_match"] for x in self.call("ladder")["ladder"]}
        self.assertEqual({m["match_id"] for m in last.values()}, {g["id"]})
        self.assertEqual({(m["place"], m["players"]) for m in last.values()}, {(1, 2), (2, 2)})
        # The results are still there after a restart.
        s.stop()
        s.start()
        again = {x["name"]: x["last_match"] for x in self.call("ladder")["ladder"]}
        self.assertEqual({n: m["place"] for n, m in again.items()}, {n: m["place"] for n, m in last.items()})

    def test_updates_on_a_full_ladder(self):
        s = self.s
        s.settings(test_limit=1000, max_matches=2)
        keys = [self.signup(n) for n in ("alpha", "bravo", "charlie", "delta")]
        for key in keys:
            self.call("scripts/bot", key, data="ok", method="PUT")
            self.call("me", key, {"max_games": 4}, method="PATCH")
        for key in keys:
            self.call("scripts/bot/activate", key, {})

        def row(name):
            with sqlite3.connect(s.dir / "ar.db") as db:
                return db.execute("select settled,rated_source,elo from accounts where name=?", [name]).fetchone()

        def until(check):
            for _ in range(400):
                if check():
                    return
                time.sleep(.05)
            self.fail("Timed out")

        until(lambda: row("alpha")[0] > 1)
        self.assertTrue(self.call("accounts/alpha")["settling"])
        old = row("alpha")[1]
        self.assertEqual(old, hashlib.sha256(b"ok").hexdigest())
        self.assertNotIn(old, json.dumps(self.call("games")))
        # The ladder keeps both workers busy, and still lets every upload in.
        for i in range(6):
            self.call("scripts/bot", keys[0], data=f"new {i}", method="PUT")
        # New code starts with the Elo of the old, and its matches from zero.
        new = hashlib.sha256(b"new 5").hexdigest()
        until(lambda: row("alpha")[1] == new)
        self.assertGreater(row("bravo")[0], row("alpha")[0])
        for key in keys:
            self.call("ladder/leave", key, {})
        until(lambda: all(g["status"] != "running" for g in self.call("games")["games"]))
        with sqlite3.connect(s.dir / "ar.db") as db:
            starts = db.execute("select source,spread from ratings join accounts on id=owner where name='alpha'").fetchall()
        self.assertEqual(dict(starts)[old], 150)
        self.assertEqual(dict(starts)[new], 80)
        # Ratings are worked out from the stored matches, so a restart keeps them.
        before = {n: row(n) for n in ("alpha", "bravo", "charlie", "delta")}
        s.stop()
        s.start()
        self.assertEqual({n: row(n) for n in before}, before)
        # An older database gets its ratings from those matches too.
        for key in keys:
            self.call("scripts/bot/activate", key, {})
        s.stop()
        with sqlite3.connect(s.dir / "ar.db") as db:
            db.execute("drop table ratings")
            db.execute("update accounts set elo=5")
        s.start()
        for name, was in before.items():
            self.assertAlmostEqual(row(name)[2], was[2], delta=60)
        # Hosted games don't move a bot that is rated in the ladder.
        s.settings(ladder=False)
        until(lambda: all(g["status"] != "running" for g in self.call("games")["games"]))
        was = {n: row(n)[2] for n in before}
        gid = self.call("games", keys[0], {"players": 2, **SCRIPT})["id"]
        self.call(f"games/{gid}/join", keys[1], SCRIPT)
        s.wait(gid, "finished")
        self.assertEqual({n: row(n)[2] for n in before}, was)
        # Bots outside the automatic ladder have nothing to settle.
        self.assertFalse(self.call("me", self.signup("live"))["settling"])

    def test_old_ladder_matches_are_forgotten(self):
        s = self.s
        s.settings(test_limit=100, ladder=False)
        a, b = self.signup("alpha"), self.signup("bravo")
        for key in (a, b):
            self.call("scripts/bot", key, data="ok", method="PUT")
        hosted = self.call("games", a, {"players": 2, **SCRIPT})["id"]
        self.call(f"games/{hosted}/join", b, SCRIPT)
        s.wait(hosted, "finished")
        s.stop()
        ladder = lambda db: db.execute("select count(*) from games where data->>'$.automatic'=1").fetchone()[0]
        with sqlite3.connect(s.dir / "ar.db") as db:
            db.execute("""insert into games with recursive n(i) as (select 1 union all select i+1 from n where i<30300)
                select printf('%020x',i),'finished',json_set(data,'$.automatic',json('true'),'$.id',printf('%020x',i))
                from n,games where id=?""", [hosted])
            db.execute("insert into history select owner,g.id,'[]' from games g,history h where g.id<>h.game")
            self.assertEqual(ladder(db), 30300)
        oldest = s.dir / "replays" / f"{1:020x}.gz"
        oldest.touch()
        s.start()
        time.sleep(1)
        with sqlite3.connect(s.dir / "ar.db") as db:
            self.assertEqual(ladder(db), 30000)
            self.assertEqual(db.execute("select count(*) from history").fetchone()[0], 60002)
        self.assertFalse(oldest.exists())
        # Hosted games stay, and are still listed.
        start = time.monotonic()
        games = self.call("games")["games"]
        self.assertLess(time.monotonic() - start, 1)
        self.assertIn(hosted, [g["id"] for g in games])
        self.assertEqual(self.call("games/" + hosted)["status"], "finished")

    def test_revoked_sockets_and_quotas(self):
        s = self.s
        s.settings(test_limit=100)
        headers = requests.get(s.base + "/").headers
        self.assertIn("frame-ancestors 'none'", headers["content-security-policy"])
        key = self.signup("alpha")
        gid = self.call("games", key, {"players": 2, "fill_with_bots": True, "start_after_s": 0, **TELE})["id"]
        s.wait(gid)

        def closed(ws):
            try:
                for _ in range(20):
                    if not ws.recv():
                        return True
            except (websocket.WebSocketException, OSError) as e:
                return not isinstance(e, websocket.WebSocketTimeoutException)
            return False

        ws = s.socket(gid, key)
        self.assertTrue(ws.recv())
        key = self.call("me/rotate-key", key, {})["key"]
        self.assertTrue(closed(ws))
        ws = s.socket(gid, key)
        self.assertTrue(ws.recv())
        s.call("admin/accounts/bulk", body={"action": "disable", "dry_run": False, "ids": [self.call("me", key)["id"]]})
        self.assertTrue(closed(ws))

        key = self.signup("bravo")
        for i in range(10):
            self.call(f"scripts/s{i}", key, method="PUT", data="ok")
        self.call("scripts/s10", key, method="PUT", data="ok", status=409)
        self.call("scripts/s0", key, method="PUT", data="again")
        key = self.signup("charlie")
        for i in range(4):
            self.call(f"scripts/s{i}", key, method="PUT", data="x" * 262144)
        self.call("scripts/s4", key, method="PUT", data="x", status=409)
        self.call("scripts/s3", key, method="PUT", data="x" * 262144)
        s.stop()
        with unittest.mock.patch.dict(os.environ, {"AR_DB_MB": "1"}):
            s.start()
        self.call("scripts/s3", key, method="PUT", data="x", status=503)
        self.call("signup", body={"name": "delta"}, status=503)
        self.call("scripts/s3", key, method="DELETE")

    def test_worker_and_restart(self):
        s = self.s
        a, b = self.signup("alpha"), self.signup("bravo")
        (s.dir / ".env").write_text("fixture")
        self.call("scripts/bot", a, method="PUT", data=f"probe\n{s.dir}/ar.db\n{s.dir}/.env")
        self.call("scripts/bot", b, method="PUT", data="syntax", status=422)
        self.call("scripts/bot", b, method="PUT", data="crash")
        self.call("test", a, {"source": "ok"})
        self.call("scripts/bot", a, method="PUT", data="x" * 262145, status=413)
        g = self.call("games", b, {"players": 2, "fill_with_bots": True, "start_after_s": 0, **SCRIPT})
        s.wait(g["id"], "void")
        gid = self.call("games", a, {"players": 8, **SCRIPT})["id"]
        live = self.call("games", b, {"players": 8, "start_after_s": 0, "fill_with_bots": True, **TELE})["id"]
        s.wait(live)
        s.stop()
        with sqlite3.connect(s.dir / "ar.db") as db:
            self.assertEqual(db.execute("pragma journal_mode").fetchone()[0], "wal")
        s.start()
        self.assertEqual(self.call("games/" + gid)["status"], "open")
        self.assertEqual(self.call("games/" + live)["status"], "void")

    def test_lab_replay(self):
        key = self.signup("tester")
        body = {"source": "function think(g){if(g.tick>15)g.resign()}", "seed": 876, "map": "gearworks", "vs": ["starter"]}
        out = self.call("test", key, body)
        header, *frames = [json.loads(line) for line in out["replay"].splitlines()]
        self.assertEqual(header["config"]["seed"], 876)
        self.assertEqual(header["config"]["map"], "gearworks")
        self.assertEqual(header["names"], ["You", "starter 0"])
        self.assertEqual(frames[0]["tick"], 0)
        self.assertLess(frames[-1]["tick"], out["result"]["end_tick"])
        self.assertEqual(self.call("games")["games"], [])
        self.assertEqual(self.call("me", key)["played"], 0)

    def test_live(self):
        s = self.s
        s.settings(test_limit=20)
        keys = [self.signup(f"bot{i}") for i in range(8)]
        for i, key in enumerate(keys):
            script = f'function think(g) {{if (!g.tick) console.log("bot{i}"); if ({i} && g.tick >= 15) g.resign();}}'
            self.call("scripts/bot", key, method="PUT", data=script)
        for n in [2, 8]:
            gid = self.call("games", keys[0], {"players": n, **SCRIPT})["id"]
            for key in keys[1:n]:
                self.call(f"games/{gid}/join", key, SCRIPT)
            s.wait(gid)
            ws = s.socket(gid)
            self.assertEqual(json.loads(ws.recv())["type"], "hello")
            self.assertEqual(json.loads(ws.recv())["type"], "frames")
            while json.loads(ws.recv())["type"] != "end":
                pass
            ws.close()
            game = s.wait(gid, "finished")
            self.assertEqual(len(game["result"]["placing"]), n)
            url = s.api + f"matches/{gid}/replay"
            self.assertEqual(json.loads(requests.get(url).text.splitlines()[0])["match_id"], gid)
            self.assertEqual(self.call(f"matches/{gid}/logs", keys[0])["logs"][0]["text"], "bot0")
        ladder = self.call("ladder?class=script")["ladder"]
        self.assertGreater(ladder[0]["rating"], ladder[-1]["rating"])
        s.settings(participants_only=True)
        self.call("status")
        self.call("status", ip="198.51.100.22", status=403)

    def test_ladder_yields_and_replay_cap(self):
        s = self.s
        s.settings(max_matches=1)
        a, b, c = (self.signup(n) for n in ("alpha", "bravo", "charlie"))
        for key in [a, b]:
            self.call("scripts/bot", key, data="long", method="PUT")
            self.call("scripts/bot/activate", key, {})
        for _ in range(70):
            auto = self.call("me", a)["match_id"]
            if auto:
                break
            time.sleep(.05)
        self.assertTrue(auto)
        self.assertEqual(auto, self.call("me", b)["match_id"])
        created = self.call("games", c, {"players": 8, "entry": {}, "fill_with_bots": True})
        gid = created["id"]
        self.call(f"games/{gid}/start", c, {})
        s.wait(gid)
        self.assertEqual(self.call("games/" + auto)["status"], "void")
        self.call("ladder/leave", a, {})
        self.call("ladder/leave", b, {})
        self.assertEqual(len(s.wait(gid, "finished")["seats"]), 8)
        s.stop()
        with sqlite3.connect(s.dir / "ar.db") as db:
            db.execute("update accounts set created_at=1")
        partial = s.dir / "replays" / ("a" * 20 + ".part")
        partial.touch()
        with unittest.mock.patch.dict(os.environ, {"AR_REPLAY_MB": "0"}):
            s.start()
        self.assertFalse(partial.exists())
        self.assertEqual(self.call("me", c)["played"], 1)
        self.call("me", a, status=401)
        self.call(f"matches/{gid}/replay", status=404)

    def test_priority_and_limits(self):
        s = self.s
        s.settings(max_matches=1, test_limit=15, socket_limit=1)
        first, normal, waiting, other = [self.signup(k) for k in ("first", "normal", "waiter", "other")]
        vip = self.signup("vip", invite=self.call("admin/invites", body={})["code"])
        for k in [first, normal, vip]:
            self.call("scripts/bot", k, data="long", method="PUT")
        def game(k):
            return self.call("games", k, {"players": 2, "fill_with_bots": True, "start_after_s": 0, **SCRIPT})["id"]
        def cancel(gid):
            self.call(f"admin/games/{gid}/cancel", body={})
        active = game(first)
        s.wait(active)
        self.call("queue", first, TELE, status=409)
        regular, preferred = game(normal), game(vip)
        cancel(active)
        s.wait(preferred)
        self.assertNotEqual(self.call("games/" + regular)["status"], "running")
        self.call("queue", waiting, TELE)
        self.call("queue", other, TELE)
        cancel(preferred)
        self.call("queue", vip, TELE)
        s.wait(regular)
        cancel(regular)
        for _ in range(30):
            gid = self.call("me", vip)["match_id"]
            if gid:
                break
            time.sleep(.05)
        self.assertTrue(gid)
        self.assertTrue(self.call("me", other)["queued"])
        socket = s.socket(gid, vip)
        with self.assertRaises(websocket.WebSocketBadStatusException) as error:
            s.socket(gid)
        self.assertEqual(error.exception.status_code, 429)
        socket.close(timeout=.1)
        cancel(gid)
        s.settings(test_limit=1, api_limit=2)
        ip = "198.51.100.20"
        self.call("test", first, body={"source": "x"}, ip=ip)
        self.call("test", first, body={"source": "x"}, ip=ip, status=429)
        self.call("status", ip="198.51.100.21", status=429)

    def test_delay(self):
        s = self.s
        a, b = self.signup("alpha"), self.signup("bravo")
        s.settings(pow_threshold=1, invite_threshold=2)
        self.assertEqual(self.call("status")["signup_mode"], "invite")
        self.call("queue", a, TELE)
        self.call("queue", b, TELE)
        start = time.monotonic()
        for _ in range(20):
            gid = self.call("me", a)["match_id"]
            if gid:
                break
            time.sleep(.05)
        path = f"matches/{gid}"
        watcher = s.socket(gid)
        play = s.socket(gid, b)
        self.assertEqual(json.loads(play.recv())["type"], "view")
        play.send(json.dumps({"orders": [], "memo": "from ws"}))
        self.assertIn("from ws", json.loads(play.recv())["body"])
        view = self.call(path + "/view?level=field", a)
        beat = view["beat"]
        self.assertEqual(view["level"], "field")
        self.call(path + "/orders", a, {"orders": [], "beat": beat, "memo": "a" * 1600})
        self.call(path + "/orders", a, {"orders": [], "memo": "x" * 600}, status=429)
        self.call(path + "/orders", a, {"orders": [], "memo": "x" * 2050}, status=413)
        self.assertGreater(self.call(path + f"/view?after={beat}", a)["beat"], beat)
        play.close(timeout=.1)
        time.sleep(2)
        self.call(path + "/logs", a, status=409)
        self.call(path + "/replay", status=404)
        # players learn the ending at once, everybody else after the delay
        over = self.call(path + "/view?level=board&after=999999", a)
        self.assertTrue(over["over"])
        self.assertIn("winner", over["result"])
        self.assertIsNone(self.call(path)["result"])
        self.assertEqual(self.call("me", a)["played"], 0)
        watcher.settimeout(130)
        hello = json.loads(watcher.recv())
        self.assertGreaterEqual(time.monotonic() - start, 119.9)
        self.assertEqual(hello["delay_s"], 120)
        self.assertEqual(hello["type"], "hello")
        s.wait(gid, "finished")
        self.assertEqual(self.call("me", a)["played"], 1)
        watcher.close()
        self.assertEqual(self.call("status")["signup_mode"], "open")


if __name__ == "__main__":
    unittest.main(verbosity=2)
