# ar-sim-wasm: the simulation in the browser

`./build.sh` (needs `wasm-pack` and the `wasm32-unknown-unknown` target) writes `ar_sim.js`, `ar_sim.d.ts` and `ar_sim_bg.wasm`
to `web/src/wasm/`. The output is ignored by git: run it before building the web part.

```ts
import init, { WasmSim, rulesVersion } from './wasm/ar_sim.js';
await init();                                    // Vite resolves the .wasm by itself

const sim = new WasmSim('{"rules":1,"seed":7,"map":"foundry","players":4}');
// or, from SpectateMsg.hello:
const sim2 = WasmSim.fromSnapshot(Uint8Array.from(atob(hello.sim), c => c.charCodeAt(0)));

const map = JSON.parse(sim.mapInfo());           // MapInfo in the world frame + `bases`: [{x,y}] per seat
sim.step(JSON.stringify(frame.orders));          // one tick; '' when there are no orders
sim.stepMany(10);                                // ten ticks without orders
const r = sim.render();                          // see below
if (frame.hash && sim.hash() !== frame.hash) console.warn('out of sync');
const result = sim.resultJson();                 // undefined until the match is over
sim.free();
```

A frame holds the orders for the step from `frame.tick` to `frame.tick + 1`; ticks without a frame have no orders, but must be
stepped as well. So before applying a frame: `while (sim.tick() < frame.tick) sim.step('')`. After the match is over `step` does nothing.

Seeds are 64 bit. `JSON.parse` in JS rounds above 2^53, so pass the config text through untouched, keep seeds below 2^53, or start from a snapshot.

## `render()`
`{tick: number, ...}` plus one flat `Float32Array` per kind of thing. They are copies, safe to keep for interpolation between two ticks.
World frame: x to the right, y up, the centre at (0,0). Owners are seats. -1 = nobody.

| Array | Stride | Fields |
|---|---|---|
| `units` | 9 | id, owner, kind, x, y, dir (radians, 0 = +x, counterclockwise), hp, max_hp, carrying (0/1) |
| `buildings` | 10 | id, owner, kind, x, y, hp, max_hp, built (0..1), queue length, first in queue (unit kind or -1) |
| `shells` | 7 | owner, from x, from y, to x, to y, start_tick, land_tick |
| `relays` | 7 | id, x, y, owner, capturing, progress (0..1), worth |
| `ores` | 4 | id, x, y, amount (0 = dug out) |
| `players` | 7 | alive (0/1), points, brass, aether, steam_used, steam_cap, army_value; one row per seat |
| `fx` | 7 | type, x1, y1, x2, y2, owner, extra; only what happened in the last tick |

Unit kinds: 0 tinker, 1 rifleman, 2 furnace, 3 tank, 4 walker, 5 gyro.
Building kinds: 0 citadel, 1 boiler, 2 pump, 3 barracks, 4 works, 5 skydock, 6 tower.
Fx types: 0 shot (extra = shooter), 1 flame, 2 explosion (extra = radius), 3 death (extra = what died), 4 knockout (owner = seat, extra = by or -1).
In `extra`, unit kinds are 0..5 and building kinds are 10 + kind.

The same data as readable JSON (`RenderState`): `renderJson()`, for debugging.
For the lab, what a script sees: `viewJson(seat)`, `seatMapInfo(seat)`, `suggestPlace(seat, "barracks")` -> `[x, y]`.
`snapshot()` returns the bytes that `fromSnapshot` takes; handy for seeking backwards in a replay.

## Check
`./check.sh` plays three recorded matches in node, partly from a snapshot, and compares all hashes and the result with the native run.
`wasm-opt` stays off: the version in Debian and Ubuntu breaks the module.
