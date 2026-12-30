#!/usr/bin/env python3
"""raw/ -> web/public/audio/*.mp3 + web/src/audio/manifest.ts.

Trims, loudness-matches (K-weighted, ITU-R BS.1770), peak-limits and cuts seamless loops.
Needs ffmpeg, numpy, scipy. Run verify.py afterwards.
"""
import glob, hashlib, os, re, subprocess
import numpy as np
from scipy.ndimage import minimum_filter1d, uniform_filter1d
from scipy.signal import lfilter
from spec import SFX, LINES, MUSIC, AMBIENCE

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, "raw")
OUT = os.path.join(HERE, "../../web/public/audio")
MANIFEST = os.path.join(HERE, "../../web/src/audio/manifest.ts")
SR = 48000
PAD = 0.3  # seconds of wrapped audio on each side of a loop, so MP3 delay can't open a gap
CEILING = 10 ** (-2.0 / 20)  # leaves room for the MP3 encoder's overshoot
LOOP_SFX = {"gyro": 2.4, "boiler": 3.2}
# one-shots whose generation may hold a second event; cut there
MAX_SECONDS = {"rifle": 0.55, "gatling": 0.8, "tower": 0.7, "mining": 0.5, "click": 0.12, "hammer": 0.85, "ready": 0.8}


def decode(name, channels=1):
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", os.path.join(RAW, name + ".mp3"), "-f", "f32le",
                          "-ac", str(channels), "-ar", str(SR), "-"], capture_output=True, check=True).stdout
    return np.frombuffer(pcm, np.float32).astype(np.float64).reshape(-1, channels)


def k_weight(x):
    x = lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585], x, axis=0)
    return lfilter([1.0, -2.0, 1.0], [1, -1.99004745483398, 0.99007225036621], x, axis=0)


def loudness(x, mode):
    """mode 'peak': loudest 400 ms (short sounds); 'mean': gated integrated loudness."""
    y = k_weight(x)
    n, hop = int(.4 * SR), int(.1 * SR)
    if len(y) < n:
        y = np.pad(y, ((0, n - len(y)), (0, 0)))
    power = np.array([np.sum(np.mean(y[i:i + n] ** 2, axis=0)) for i in range(0, len(y) - n + 1, hop)])
    lufs = -0.691 + 10 * np.log10(power + 1e-12)
    if mode == "peak":
        return lufs.max()
    gate = lufs > max(-70, -0.691 + 10 * np.log10(power[lufs > -70].mean() + 1e-12) - 10)
    return -0.691 + 10 * np.log10(power[gate].mean())


def limit(x):
    """Look-ahead peak limiter."""
    peak = np.abs(x).max(axis=1)
    gain = np.minimum(1.0, CEILING / (peak + 1e-12))
    w = int(.006 * SR)
    gain = uniform_filter1d(minimum_filter1d(gain, 2 * w), w)
    return np.clip(x * gain[:, None], -CEILING, CEILING)


def normalise(x, target, mode):
    out = x
    for _ in range(3):  # limiting loses a little level, so correct and limit again
        out = limit(out * 10 ** (min(30, target - loudness(out, mode)) / 20))
    return out


def fade(x, fade_in, fade_out):
    x = x.copy()
    a, b = int(fade_in * SR), min(int(fade_out * SR), len(x))
    if a:
        x[:a] *= np.linspace(0, 1, a)[:, None]
    if b:
        x[-b:] *= (np.linspace(1, 0, b) ** 2)[:, None]
    return x


def trim(x, head_db=-32, tail_db=-42):
    """Cut silence; thresholds are relative to the loudest 10 ms."""
    n = int(.01 * SR)
    env = np.array([np.sqrt(np.mean(x[i:i + n] ** 2)) for i in range(0, len(x), n)])
    top = env.max()
    start = int(np.argmax(env > top * 10 ** (head_db / 20)))
    end = len(env) - int(np.argmax(env[::-1] > top * 10 ** (tail_db / 20)))
    return x[max(0, start * n - int(.004 * SR)):end * n]


def seamless(x, start, length, cross, equal_power=True):
    """A loop of x[start:start+length] whose head is blended with what follows its tail."""
    s, n, c = int(start * SR), int(length * SR), int(cross * SR)
    body = x[s:s + n].copy()
    after = x[s + n:s + n + c]
    t = np.linspace(0, 1, c)[:, None]
    up, down = (np.sin(t * np.pi / 2), np.cos(t * np.pi / 2)) if equal_power else (t, 1 - t)
    body[:c] = after * down + body[:c] * up
    return body


def wrap(loop):
    p = int(PAD * SR)
    return np.concatenate([loop[-p:], loop, loop[:p]]), [PAD, round(PAD + len(loop) / SR, 6)]


def features(x, hop):
    """Log band energies per hop, for finding where a piece of music repeats."""
    mono, n = x.mean(axis=1), 4096
    edges = np.unique(np.geomspace(3, 900, 40).astype(int))
    rows = []
    for i in range(0, len(mono) - n, hop):
        spec = np.abs(np.fft.rfft(mono[i:i + n] * np.hanning(n)))
        rows.append(np.log1p([spec[a:b].sum() for a, b in zip(edges[:-1], edges[1:])]))
    f = np.array(rows)
    return f - f.mean(axis=0)


def music_loop(x):
    """Pick (start, length) so that what follows the end sounds like the start."""
    hop = SR // 50
    f = features(x, hop)
    win, cross = 150, 1.5  # compare 3 s of material
    env = np.sqrt(uniform_filter1d(x.mean(axis=1) ** 2, SR))
    loud = np.where(env > np.median(env) * .45)[0]
    end = loud[-1] / SR
    best = (-2.0, 0.5, 36.0)
    for s in range(25, 300, 5):  # start 0.5 .. 6 s
        a = f[s:s + win].ravel()
        for n in range(34 * 50, int((end - 3.2) * 50) - s):
            b = f[s + n:s + n + win].ravel()
            if len(b) < len(a):
                break
            score = a @ b / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9) + 0.002 * (n / 50 - 34)
            if score > best[0]:
                best = (score, s / 50, n / 50)
    score, start, length = best
    # sample-accurate alignment of the seam
    mono, c = x.mean(axis=1), int(cross * SR)
    a = mono[int(start * SR):int(start * SR) + c]
    lags = range(-960, 961, 4)
    at = int((start + length) * SR)
    lag = max(lags, key=lambda d: float(a @ mono[at + d:at + d + c]) / (np.linalg.norm(mono[at + d:at + d + c]) + 1e-9))
    length += lag / SR
    print(f"   loop start {start:.2f}s length {length:.3f}s similarity {score:.2f}")
    return start, length, cross


def encode(name, x, kbps):
    path = os.path.join(OUT, name + ".mp3")
    gain = 1.0
    for _ in range(4):  # MP3 overshoots sharp transients: measure the result and back off
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ar", str(SR), "-ac", str(x.shape[1]), "-i", "-",
                        "-c:a", "libmp3lame", "-b:a", f"{kbps}k", "-ar", "44100", "-map_metadata", "-1", path],
                       input=(x * gain).astype(np.float32).tobytes(), check=True)
        pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ar", "192000", "-f", "f32le", "-"],
                             capture_output=True, check=True).stdout
        peak = float(np.abs(np.frombuffer(pcm, np.float32)).max())
        if peak <= 10 ** (-1 / 20):
            break
        gain *= 10 ** (-1.3 / 20) / peak


def main():
    os.makedirs(OUT, exist_ok=True)
    for old in glob.glob(os.path.join(OUT, "*.mp3")):
        os.remove(old)
    sounds, loops = {}, {}

    for key, (variants, _, _) in SFX.items():
        for i in range(1, variants + 1):
            name = f"{key}_{i}"
            x = decode(name)
            if key in LOOP_SFX:
                length = LOOP_SFX[key]
                start = 0.3
                cross = min(0.5, len(x) / SR - start - length - 0.05)
                x, loops[name] = wrap(normalise(seamless(x, start, length, cross), -20, "mean"))
            else:
                x = trim(x)
                cap = MAX_SECONDS.get(key)
                if cap:
                    x = x[:int(cap * SR)]
                x = normalise(fade(x, .002, min(.25, len(x) / SR * .3)), -16, "peak")
            encode(name, x, 64)
            sounds.setdefault(key, []).append(name)

    for name in LINES:
        x = trim(decode(name), -36, -40)
        # even out the performance a little, then match loudness
        env = np.sqrt(uniform_filter1d(x[:, 0] ** 2, int(.05 * SR)) + 1e-9)
        x = x * np.minimum(1.0, (np.percentile(env, 75) / env) ** 0.35)[:, None]
        encode(name, normalise(fade(x, .005, .08), -16, "peak"), 64)
        sounds.setdefault(re.sub(r"_\d+$", "", name), []).append(name)

    for name, (seconds, _) in AMBIENCE.items():
        x = decode(name)
        x, loops[name] = wrap(normalise(seamless(x, 0.2, seconds - 3.0, 2.5), -24, "mean"))
        encode(name, x, 56)
        sounds[name] = [name]

    for name in MUSIC:
        print(name)
        x = decode(name, 2)
        x, loops[name] = wrap(normalise(seamless(x, *music_loop(x), equal_power=False), -18, "mean"))
        encode(name, x, 96)
        sounds[name] = [name]

    digest = hashlib.sha1()
    for path in sorted(glob.glob(os.path.join(OUT, "*.mp3"))):
        with open(path, "rb") as f:
            digest.update(f.read())
    os.makedirs(os.path.dirname(MANIFEST), exist_ok=True)
    with open(MANIFEST, "w") as f:
        f.write("// Written by tools/audio/build.py. Do not edit.\n\n")
        f.write(f"export const AUDIO_VERSION = '{digest.hexdigest()[:8]}';\n\n")
        f.write("/** Sound name -> variant files in /audio (without .mp3). */\nexport const SOUNDS = {\n")
        for key, files in sounds.items():
            f.write(f"  {key}: [{', '.join(repr(v) for v in files)}],\n")
        f.write("} as const;\n\nexport type SoundName = keyof typeof SOUNDS;\n\n")
        f.write("/** Loop points in seconds; the files carry wrapped audio outside them. */\n")
        f.write("export const LOOPS: Record<string, readonly [number, number]> = {\n")
        for key, (a, b) in loops.items():
            f.write(f"  {key}: [{a}, {b}],\n")
        f.write("};\n")


if __name__ == "__main__":
    main()
