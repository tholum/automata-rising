// Checks around the Arena: home page board, software fallback, loading picture, leaving the page. node pages.mjs OUT URL
import puppeteer from 'puppeteer-core';
const [out, url] = process.argv.slice(2);
const run = async (name, soft, w, h, path, f) => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-gl=angle', `--use-angle=${soft ? 'swiftshader' : 'vulkan'}`, ...(soft ? ['--enable-unsafe-swiftshader'] : ['--ignore-gpu-blocklist']), '--no-sandbox'] });
  try { const p = await b.newPage(); await p.setViewport({ width: w, height: h, deviceScaleFactor: 1 }); p.on('pageerror', (e) => console.log(name, 'PAGE ERROR', e.message)); await p.goto(url + path, { waitUntil: 'domcontentloaded' }); const r = await f(p); await p.screenshot({ path: `${out}/${name}.png` }); console.log(name, JSON.stringify(r)); } catch (e) { console.log(name, 'FAILED', e.message); } finally { await b.close(); }
};
const wait = (s) => new Promise((r) => setTimeout(r, s * 1000));
const board = (p) => p.evaluate(() => { const s = document.querySelector('.arena-scoreboard'), a = document.querySelector('.arena-shell').getBoundingClientRect(), rows = [...s.querySelectorAll('.sb-row')]; return { rows: rows.length, visible: rows.filter((r) => { const b = r.getBoundingClientRect(), c = s.parentElement.getBoundingClientRect(); return b.height > 0 && b.bottom <= Math.min(a.bottom, c.bottom) + 1 && b.right <= innerWidth; }).length, scrolls: s.scrollHeight > s.clientHeight + 1, kind: window.__arena?.renderer?.kind, slot: a.height }; });
const eight = (p) => p.evaluate(() => { const a = window.__arena; a.source = { kind: 'demo', config: { map: 'foundry', players: 8, seed: 7 } }; return a.start(1800); });
await Promise.all([
  run('home-desktop', false, 1440, 900, '/', async (p) => { await p.waitForFunction(() => window.__arena, { timeout: 15000 }); await wait(1.5); await eight(p); await wait(5); return board(p); }),
  run('home-phone', false, 390, 844, '/', async (p) => { await p.waitForFunction(() => window.__arena, { timeout: 15000 }); await wait(1.5); await eight(p); await wait(5); return board(p); }),
  run('software', true, 1024, 700, '/arena?map=causeway&players=8', async (p) => { const t = Date.now(); await p.waitForFunction(() => document.querySelector('.arena-loading-done'), { timeout: 40000 }); return { ...(await board(p)), firstPictureMs: Date.now() - t }; }),
  run('loading', false, 1024, 700, '/arena?map=gearworks&players=8', async (p) => { const early = await p.waitForSelector('.arena-loading').then(() => p.screenshot({ path: `${out}/loading-early.png` })); const t = Date.now(); await p.waitForFunction(() => document.querySelector('.arena-loading-done'), { timeout: 40000 }); const ms = Date.now() - t; await wait(2); await p.evaluate(() => { history.pushState(null, '', '/ladder'); dispatchEvent(new PopStateEvent('popstate')); }); await wait(1); return { early: !!early, afterMs: ms, canvasesAfterLeaving: await p.evaluate(() => document.querySelectorAll('canvas').length) }; }),
]);
