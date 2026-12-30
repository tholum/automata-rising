#!/usr/bin/env python3
"""Fetch raw sounds from ElevenLabs into tools/audio/raw/ (git-ignored). Existing files are
skipped, so a re-run only pays for what is missing. Key: $ELEVENLABS_API_KEY.

  python3 gen.py sfx|voice|music|ambience [name-prefix ...]
"""
import json, os, sys, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor
from spec import SFX, VOICE, LINES, MUSIC, AMBIENCE

RAW = os.path.join(os.path.dirname(os.path.abspath(__file__)), "raw")
API = "https://api.elevenlabs.io/v1/"


def post(path, body):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode(),
                                 headers={"xi-api-key": os.environ["ELEVENLABS_API_KEY"], "Content-Type": "application/json"})
    return urllib.request.urlopen(req, timeout=500).read()


def jobs(kind):
    if kind == "sfx":
        for name, (variants, seconds, text) in SFX.items():
            for i in range(variants):
                yield f"{name}_{i + 1}", "sound-generation", dict(text=text, duration_seconds=seconds, prompt_influence=0.5)
    elif kind == "ambience":
        for name, (seconds, text) in AMBIENCE.items():
            yield name, "sound-generation", dict(text=text, duration_seconds=seconds, prompt_influence=0.4)
    elif kind == "voice":
        for name, text in LINES.items():
            yield name, "text-to-speech/" + VOICE["id"], dict(text=text, model_id=VOICE["model"], voice_settings=VOICE["settings"])
    elif kind == "music":
        for name, (ms, text) in MUSIC.items():
            yield name, "music", dict(prompt=text, music_length_ms=ms)


def run(job):
    name, path, body = job
    out = os.path.join(RAW, name + ".mp3")
    if os.path.exists(out):
        return f"{name} exists"
    try:
        data = post(path, body)
    except urllib.error.HTTPError as e:
        return f"{name} FAILED {e.code} {e.read()[:300]}"
    except Exception as e:
        return f"{name} FAILED {e}"
    with open(out, "wb") as f:
        f.write(data)
    return f"{name} ok {len(data)}"


if __name__ == "__main__":
    os.makedirs(RAW, exist_ok=True)
    kind, prefixes = sys.argv[1], tuple(sys.argv[2:])
    todo = [j for j in jobs(kind) if not prefixes or j[0].startswith(prefixes)]
    with ThreadPoolExecutor(3) as pool:
        for line in pool.map(run, todo):
            print(line, flush=True)
