// Plays a whole match fast and watches for errors, growing memory and downloads. node soak.mjs URL MAP PLAYERS [reduced]
import puppeteer from 'puppeteer-core';
const [url, map, players, reduced] = process.argv.slice(2);
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-gl=angle', `--use-angle=${process.env.ANGLE ?? 'vulkan'}`, '--ignore-gpu-blocklist', '--no-sandbox'] });
const p = await b.newPage(); await p.setViewport({ width: 1440, height: 900 }); let bad = 0, bytes = 0, art = 0;
if (reduced) await p.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
p.on('pageerror', (e) => { bad++; console.log('PAGE ERROR', e.message); }); p.on('console', (c) => { if (c.type() === 'error' && !/401|502|500/.test(c.text())) { bad++; console.log(c.text().slice(0, 400)); } });
p.on('response', async (r) => { const n = Number(r.headers()['content-length'] ?? 0); if (/\/models\//.test(r.url())) bytes += n; if (/\/art\//.test(r.url())) art += n; });
await p.goto(`${url}/arena?map=${map}&players=${players}&seed=11&t=300&quality=auto`, { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => window.__arena?.renderer3d?.stats().models === 16, { timeout: 30000 }).catch(() => console.log('models missing'));
await p.evaluate(() => { window.__arena.speed = 8; window.__worst = 0; let l = performance.now(), n = 0; const t0 = l; const f = (t) => { window.__worst = Math.max(window.__worst, t - l); l = t; n++; window.__fps = n / (t - t0) * 1000; requestAnimationFrame(f); }; requestAnimationFrame(f); });
const info = () => p.evaluate(() => { const r = window.__arena.renderer3d; return { tick: window.__arena.currState.tick, fps: Math.round(window.__fps), worstMs: Math.round(window.__worst), geo: r?.r.info.memory.geometries, tex: r?.r.info.memory.textures, heapMB: Math.round(performance.memory.usedJSHeapSize / 1e6), ...r?.stats() }; });
await new Promise((r) => setTimeout(r, 5000)); console.log(JSON.stringify(await info())); await new Promise((r) => setTimeout(r, 38000)); console.log(map, players, reduced ?? '', JSON.stringify(await info()), `models ${(bytes / 1e6).toFixed(2)} MB, art ${(art / 1e6).toFixed(2)} MB, errors ${bad}`);
await b.close();
