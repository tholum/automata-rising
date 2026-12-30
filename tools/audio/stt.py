#!/usr/bin/env python3
"""Transcribe the built announcer files (ElevenLabs Scribe) and compare them with the script."""
import json, os, re, sys, urllib.request, uuid
from concurrent.futures import ThreadPoolExecutor
from spec import LINES

HERE = os.path.dirname(os.path.abspath(__file__))


def transcribe(path):
    boundary = uuid.uuid4().hex
    with open(path, "rb") as f:
        audio = f.read()
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="model_id"\r\n\r\nscribe_v1\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="language_code"\r\n\r\neng\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n'
            ).encode() + audio + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request("https://api.elevenlabs.io/v1/speech-to-text", data=body, headers={
        "xi-api-key": os.environ["ELEVENLABS_API_KEY"], "Content-Type": "multipart/form-data; boundary=" + boundary})
    return json.load(urllib.request.urlopen(req, timeout=200))["text"]


def words(s):
    return re.sub(r"[^a-z ]", "", re.sub(r"\[[^\]]*\]|\([^)]*\)", "", s.lower()).replace("-", " ")).split()


def check(name):
    heard = transcribe(os.path.join(HERE, "../../web/public/audio" if "--built" in sys.argv else "raw", name + ".mp3"))
    want = LINES[name]
    return f"{'ok  ' if words(heard) == words(want) else 'DIFF'} {name}: {heard!r} | {want.split('] ', 1)[1]!r}"


with ThreadPoolExecutor(3) as pool:
    print("\n".join(pool.map(check, LINES)))
