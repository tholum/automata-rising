import { readFileSync, readdirSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { initSync, WasmSim } from './wasm/ar_sim.js';
const dir = process.argv[2];
initSync({ module: readFileSync(`${dir}/wasm/ar_sim_bg.wasm`) });
let bad = 0;
for (const f of readdirSync(dir).filter(f => /^\d+\.json$/.test(f))) {
  const t = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
  let sim = new WasmSim(JSON.stringify(t.config));
  const at = new Map(t.frames.map(x => [x.tick, JSON.stringify(x.orders)])), marks = new Map(t.hashes ?? []);
  let step = 0, render = 0, n = 0, marked = 0;
  while (!sim.resultJson()) {
    const tick = sim.tick();
    if (tick === 1500) { const s = WasmSim.fromSnapshot(sim.snapshot()); sim.free(); sim = s; } // half way through a snapshot
    let a = performance.now(); sim.step(at.get(tick) ?? ''); let b = performance.now(); step += b - a;
    sim.render(); render += performance.now() - b; n++;
    if (marks.has(tick + 1)) { marked++; if (marks.get(tick + 1) !== sim.hash()) { console.log(`${f}: different at tick ${tick + 1}`); bad++; break; } }
  }
  const same = sim.hash() === t.hash && isDeepStrictEqual(JSON.parse(sim.resultJson() ?? 'null'), t.result);
  if (!same) bad++;
  console.log(`${t.config.map} ${t.config.players}p: ${n} ticks, ${marked} hashes on the way, final ${sim.hash()} native ${t.hash} ${same ? 'same' : 'DIFFERENT'}; wasm step ${(step / n).toFixed(3)} ms, render ${(render / n).toFixed(3)} ms`);
}
process.exit(bad ? 1 : 0);
