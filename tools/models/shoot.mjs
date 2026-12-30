// Screenshots of the Arena in headless Chrome, for looking at.
// node shoot.mjs OUTDIR URL "map,players,tick[,x,y,zoom[,yaw]][@WxH][#seed][~wait]" ...
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
const [out, base, ...shots] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const soft = process.env.SOFT === '1', q = process.env.Q ?? 'auto';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: soft ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] : ['--use-gl=angle', `--use-angle=${process.env.ANGLE ?? 'gl-egl'}`, '--ignore-gpu-blocklist', '--no-sandbox'], protocolTimeout: 240000 });
for (const spec of shots) {
  const m = /^([^@#~]+)(?:@(\d+)x(\d+))?(?:#(\d+))?(?:~([\d.]+))?$/.exec(spec), [map, players, tick, x, y, zoom, yaw] = m[1].split(','), w = +(m[2] ?? 1440), h = +(m[3] ?? 900);
  const p = await b.newPage(), t0 = Date.now(); await p.setViewport({ width: w, height: h, deviceScaleFactor: w < 500 ? 2 : 1 });
  p.on('pageerror', (e) => console.log('PAGE ERROR', e.message)); p.on('console', (c) => { if (['error', 'warn'].includes(c.type())) console.log(c.type(), c.text().slice(0, 1500)); });
  await p.goto(`${base}/arena?map=${map}&players=${players}&seed=${m[4] ?? 7}&t=${tick}&quality=${q}`, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => window.__arena?.renderer3d?.stats().models === 16, { timeout: 90000, polling: 200 }).catch(() => console.log('models not loaded'));
  const cam = x ? [+x, +y, +zoom, yaw ? +yaw : 0.25] : null;
  await p.evaluate((c) => { const a = window.__arena; if (c) { a.camera.setMode('free', null); a.camera.jump(...c); } else a.camera.settle(); }, cam);
  await new Promise((r) => setTimeout(r, 1000 * +(m[5] ?? 4)));
  const fps = await p.evaluate(() => new Promise((r) => { let n = 0; const t = performance.now(), f = () => { n++; performance.now() - t > 1500 ? r(Math.round(n / (performance.now() - t) * 1000)) : requestAnimationFrame(f); }; requestAnimationFrame(f); }));
  const st = await p.evaluate(() => JSON.stringify({ ...window.__arena.renderer3d.stats(), tick: window.__arena.currState?.tick, cam: [window.__arena.camera.x, window.__arena.camera.y, window.__arena.camera.zoom].map((v) => +v.toFixed(1)) }));
  const name = `${out}/${map}-${players}-${tick}${w < 500 ? '-phone' : ''}${x ? `-${x}_${y}` : ''}.png`; await p.screenshot({ path: name }); console.log(name, `${fps} fps`, st, `${Date.now() - t0} ms`); await p.close();
}
await b.close();
