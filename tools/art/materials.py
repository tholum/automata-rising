"""Run from repo root with the directory of untracked source images as argument."""
from pathlib import Path
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

src = Path(sys.argv[1])
out = Path('web/public/art/textures')
out.mkdir(parents=True, exist_ok=True)


def quilt(a):
    """Overlap rock edges along a low-error path through the two strips."""
    n = 128
    left, right = a[:, :n], a[:, -n:]
    cost = gaussian_filter(((left-right)**2).mean(2), 2)
    cost[:, :4] = cost[:, -4:] = 1e9
    for row in range(1, len(cost)):
        prev = cost[row-1]
        cost[row] += np.minimum.reduce([prev, np.roll(prev, 1), np.roll(prev, -1)])
    path = [cost[-1].argmin()]
    for row in cost[-2::-1]:
        x = path[-1]
        path.append(x - 1 + row[x-1:x+2].argmin())
    mask = gaussian_filter((np.arange(n) > np.array(path[::-1])[:, None]).astype(float), 2)
    strip = right + (left-right)*mask[..., None]
    return np.roll(np.concatenate([strip, a[:, n:-n]], axis=1), -n//2, axis=1)


def save(a, name):
    image = Image.fromarray(np.uint8(a.clip(0, 255)))
    path = out / (name + '.webp')
    for quality in range(86, 20, -4):
        image.save(path, quality=quality, method=5)
        if path.stat().st_size < 350000:
            return
    raise ValueError(name)


def material(im, name, kind):
    side = 1152 if kind == 'cliff' else 1024
    a = np.asarray(im.resize((side, side), Image.Resampling.LANCZOS), dtype=float)
    for axis in range(2):
        if kind == 'cliff':
            a = quilt(a)
        # Equalize opposite edge colors without disturbing the plate layout.
        delta = (a[:, -1:] - a[:, :1]) / 2
        fade = np.linspace(1, 0, 10)[None, :, None]**2
        a[:, :10] += delta*fade
        a[:, -10:] -= delta*fade[:, ::-1]
        a = a.swapaxes(0, 1)
    target = dict(ground=114, wall=96, cliff=81)[kind]
    a = (a-a.mean()) * (0.84 if kind == 'ground' else 0.95) + target
    save(a, name)
    height = gaussian_filter(a.mean(2), 1.45, mode='wrap')
    y, x = [np.roll(height, 1, i)-np.roll(height, -1, i) for i in range(2)]
    normal = np.stack([x, -y, np.full_like(x, 38)], axis=2)
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)
    save(127.5 + normal*127.5, name+'-normal')


for world in ['foundry', 'gearworks', 'causeway']:
    material(Image.open(src/world/'source.png').convert('RGB'), world, 'ground')
    atlas = Image.open(src/(world+'-side')/'source.png').convert('RGB')
    w, h = atlas.size
    material(atlas.crop((0, 0, w//2-5, h)), world+'-wall', 'wall')
    material(atlas.crop((w//2+5, 0, w, h)), world+'-cliff', 'cliff')
