#!/usr/bin/env python3
"""Measure the built files with ffmpeg (ebur128, astats), check loop seams, draw spectrograms into report/."""
import glob, os, re, subprocess
import numpy as np
from build import OUT, HERE, SR, PAD


def stats(path):
    log = subprocess.run(["ffmpeg", "-hide_banner", "-i", path, "-af",
                          "astats=measure_perchannel=none,apad=whole_dur=0.5,ebur128=peak=true:framelog=verbose",
                          "-f", "null", "-", "-v", "verbose"], capture_output=True, text=True).stderr
    m = [float(v) for v in re.findall(r" M:\s*(-?[\d.]+)", log)]
    integrated = float(re.findall(r"I:\s+(-?[\d.]+) LUFS", log)[-1])
    peak = float(re.findall(r"Peak:\s+(-?[\d.]+|-inf) dBFS", log)[-1])
    clipped = re.findall(r"Peak count:\s+([\d.]+)", log)
    return max(m or [-70]), integrated, peak, float(clipped[-1]) if clipped else 0


def pcm(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)


if __name__ == "__main__":
    report = os.path.join(HERE, "report")
    os.makedirs(report, exist_ok=True)
    files = sorted(glob.glob(os.path.join(OUT, "*.mp3")))
    total, bad = 0, []
    print(f"{'file':22}{'sec':>7}{'KB':>6}{'maxM':>7}{'I':>7}{'peak':>7}")
    for path in files:
        name = os.path.basename(path)[:-4]
        x = pcm(path)
        m, i, peak, _ = stats(path)
        size = os.path.getsize(path)
        total += size
        print(f"{name:22}{len(x) / SR:7.2f}{size / 1024:6.0f}{m:7.1f}{i:7.1f}{peak:7.1f}")
        if peak > -0.3:
            bad.append(f"{name}: peak {peak} dBTP")
    print(f"total {len(files)} files, {total / 1024 / 1024:.2f} MB")

    # a loop is clean if the jump at the seam is no bigger than ordinary sample-to-sample movement
    manifest = open(os.path.join(HERE, "../../web/src/audio/manifest.ts")).read()
    for name, a, b in re.findall(r"  (\w+): \[([\d.]+), ([\d.]+)\],", manifest):
        x = pcm(os.path.join(OUT, name + ".mp3"))
        s, e, w = int(float(a) * SR), int(float(b) * SR), int(.05 * SR)
        seam = np.concatenate([x[e - w:e], x[s:s + w]])
        jump = abs(float(x[s] - x[e - 1]))
        usual = float(np.percentile(np.abs(np.diff(x)), 99.5))
        rms = lambda v: 20 * np.log10(np.sqrt(np.mean(v ** 2)) + 1e-9)
        step = rms(x[s:s + 4 * w]) - rms(x[e - 4 * w:e])
        print(f"seam {name:16} jump {jump:.4f} (99.5% of steps {usual:.4f}) level step {step:+.1f} dB")
        if jump > usual * 2:
            bad.append(f"{name}: click at the loop seam")
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-",
                        "-lavfi", "showspectrumpic=s=800x300:legend=0", os.path.join(report, f"seam_{name}.png")],
                       input=np.concatenate([x[max(0, e - 4 * SR):e], x[s:s + 4 * SR]]).tobytes(), check=True)

    for k, path in enumerate(files):
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", path, "-lavfi",
                        "showspectrumpic=s=260x130:legend=0", "-frames:v", "1", os.path.join(report, f"cell_{k:03}.png")], check=True)
        name = os.path.basename(path)[:-4]
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", os.path.join(report, f"cell_{k:03}.png"), "-vf",
                        f"drawtext=text='{name}':fontcolor=white:fontsize=14:box=1:boxcolor=black:x=3:y=3",
                        os.path.join(report, f"named_{k:03}.png")], check=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", os.path.join(report, "named_%03d.png"), "-vf",
                    f"tile=5x{(len(files) + 4) // 5}:padding=4", "-frames:v", "1", os.path.join(report, "sheet.png")], check=True)
    for f in glob.glob(os.path.join(report, "cell_*.png")) + glob.glob(os.path.join(report, "named_*.png")):
        os.remove(f)
    print("PROBLEMS:\n" + "\n".join(bad) if bad else "no problems")
