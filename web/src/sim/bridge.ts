// Bridge to real crates/sim-wasm (web/src/wasm/ar_sim.js) with MockSim fallback for Node tests.

import type {
  BuildingKind,
  BuildingView,
  Fx,
  MapInfo,
  MatchConfig,
  MatchResult,
  OreView,
  RelayView,
  RenderPlayer,
  RenderShell,
  RenderState,
  RenderUnit,
  SeatOrder,
  UnitKind,
} from '../types';
import { generateDemoOrdersForSeat } from './demoDriver';
import { MockSim, type DemoCallbacks } from './mockSim';

export interface SimHandle {
  readonly isWasm: boolean;
  step(orders?: SeatOrder[]): void;
  stepMany(n: number): void;
  tick(): number;
  render(): RenderState;
  mapInfo(): MapInfo;
  result(): MatchResult | null;
  hash(): string | null;
  snapshot(): Uint8Array | null;
  latestLoad(): number[];
  free(): void;
}

const UNIT_KINDS: UnitKind[] = ['tinker', 'rifleman', 'furnace', 'tank', 'walker', 'gyro'];
const BUILDING_KINDS: BuildingKind[] = ['citadel', 'boiler', 'pump', 'barracks', 'works', 'skydock', 'tower'];

function decodeKind(code: number): string {
  const n = Math.round(code);
  if (n >= 0 && n < UNIT_KINDS.length) return UNIT_KINDS[n];
  if (n >= 10 && n - 10 < BUILDING_KINDS.length) return BUILDING_KINDS[n - 10];
  return 'unit';
}

interface RawRenderArrays {
  tick: number;
  units: Float32Array;
  buildings: Float32Array;
  shells: Float32Array;
  relays: Float32Array;
  ores: Float32Array;
  players: Float32Array;
  fx: Float32Array;
}

export function decodeWasmRender(raw: RawRenderArrays): RenderState {
  const tick = raw.tick;

  const units: RenderUnit[] = [];
  const uArr = raw.units;
  for (let i = 0; i + 8 < uArr.length; i += 9) {
    units.push({
      id: uArr[i],
      owner: uArr[i + 1],
      kind: UNIT_KINDS[uArr[i + 2]] ?? 'rifleman',
      x: uArr[i + 3],
      y: uArr[i + 4],
      dir: uArr[i + 5],
      hp: uArr[i + 6],
      max_hp: uArr[i + 7],
      carrying: uArr[i + 8] > 0.5,
    });
  }

  const buildings: BuildingView[] = [];
  const bArr = raw.buildings;
  for (let i = 0; i + 9 < bArr.length; i += 10) {
    const qLen = Math.max(0, Math.round(bArr[i + 8]));
    const firstKindIdx = Math.round(bArr[i + 9]);
    const queue: UnitKind[] = [];
    if (qLen > 0 && firstKindIdx >= 0 && firstKindIdx < UNIT_KINDS.length) {
      queue.push(UNIT_KINDS[firstKindIdx]);
    }
    buildings.push({
      id: bArr[i],
      owner: bArr[i + 1],
      kind: BUILDING_KINDS[bArr[i + 2]] ?? 'citadel',
      x: bArr[i + 3],
      y: bArr[i + 4],
      hp: bArr[i + 5],
      max_hp: bArr[i + 6],
      built: bArr[i + 7],
      queue,
      seen_tick: tick,
    });
  }

  const shells: RenderShell[] = [];
  const sArr = raw.shells;
  for (let i = 0; i + 6 < sArr.length; i += 7) {
    shells.push({
      owner: sArr[i],
      from: { x: sArr[i + 1], y: sArr[i + 2] },
      to: { x: sArr[i + 3], y: sArr[i + 4] },
      start_tick: sArr[i + 5],
      land_tick: sArr[i + 6],
    });
  }

  const relays: RelayView[] = [];
  const rArr = raw.relays;
  for (let i = 0; i + 6 < rArr.length; i += 7) {
    relays.push({
      id: rArr[i],
      x: rArr[i + 1],
      y: rArr[i + 2],
      owner: rArr[i + 3] >= 0 ? Math.round(rArr[i + 3]) : null,
      capturing: rArr[i + 4] >= 0 ? Math.round(rArr[i + 4]) : null,
      progress: rArr[i + 5],
      worth: rArr[i + 6],
    });
  }

  const ores: OreView[] = [];
  const oArr = raw.ores;
  for (let i = 0; i + 3 < oArr.length; i += 4) {
    ores.push({
      id: oArr[i],
      x: oArr[i + 1],
      y: oArr[i + 2],
      amount: oArr[i + 3],
    });
  }

  const players: RenderPlayer[] = [];
  const pArr = raw.players;
  for (let i = 0; i + 6 < pArr.length; i += 7) {
    players.push({
      alive: pArr[i] > 0.5,
      points: Math.round(pArr[i + 1]),
      brass: Math.round(pArr[i + 2]),
      aether: Math.round(pArr[i + 3]),
      steam_used: Math.round(pArr[i + 4]),
      steam_cap: Math.round(pArr[i + 5]),
      army_value: Math.round(pArr[i + 6]),
    });
  }

  const fx: Fx[] = [];
  const fArr = raw.fx;
  for (let i = 0; i + 6 < fArr.length; i += 7) {
    const kind = Math.round(fArr[i]);
    const x1 = fArr[i + 1];
    const y1 = fArr[i + 2];
    const x2 = fArr[i + 3];
    const y2 = fArr[i + 4];
    const owner = Math.round(fArr[i + 5]);
    const extra = fArr[i + 6];

    if (kind === 0) {
      fx.push({ type: 'shot', from: { x: x1, y: y1 }, to: { x: x2, y: y2 }, owner, kind: decodeKind(extra) });
    } else if (kind === 1) {
      fx.push({ type: 'flame', from: { x: x1, y: y1 }, to: { x: x2, y: y2 }, owner });
    } else if (kind === 2) {
      fx.push({ type: 'boom', at: { x: x1, y: y1 }, size: Math.max(1.0, extra) });
    } else if (kind === 3) {
      fx.push({ type: 'death', at: { x: x1, y: y1 }, owner, kind: decodeKind(extra) });
    } else if (kind === 4) {
      fx.push({ type: 'knockout', seat: owner, by: extra >= 0 ? Math.round(extra) : null, at: { x: x1, y: y1 } });
    }
  }

  return { tick, units, buildings, shells, relays, ores, players, fx };
}

interface WasmSimRaw {
  step(ordersJson: string): void;
  stepMany(n: number): void;
  tick(): number;
  render(): RawRenderArrays;
  mapInfo(): string;
  resultJson(): string | undefined;
  hash(): string;
  snapshot(): Uint8Array;
  viewJson(seat: number): string;
  free(): void;
}

interface WasmModule {
  default: (input?: unknown) => Promise<unknown>;
  rulesVersion?: () => number;
  WasmSim: {
    new (configJson: string): WasmSimRaw;
    fromSnapshot(bytes: Uint8Array): WasmSimRaw;
  };
}

const wasmModules = import.meta.glob('../wasm/ar_sim.js');
let cachedWasm: WasmModule | null | undefined = undefined;

export async function loadWasmSimModule(): Promise<WasmModule | null> {
  if (cachedWasm !== undefined) return cachedWasm;
  const keys = Object.keys(wasmModules);
  if (keys.length === 0) {
    cachedWasm = null;
    return null;
  }
  try {
    const mod = (await wasmModules[keys[0]]()) as WasmModule;
    if (typeof mod.default === 'function') {
      await mod.default();
    }
    if (mod.WasmSim) {
      cachedWasm = mod;
      return mod;
    }
  } catch (err) {
    console.warn('Could not initialize sim-wasm, falling back to MockSim:', err);
  }
  cachedWasm = null;
  return null;
}

function wrapWasmSim(
  raw: WasmSimRaw,
  players: number,
  demoAutoAi: boolean,
  callbacks?: DemoCallbacks
): SimHandle {
  let cachedMap: MapInfo | null = null;
  const demoLoads = new Array<number>(players).fill(0.18);

  return {
    isWasm: true,
    step(orders: SeatOrder[] = []) {
      let stepOrders = orders;
      if (demoAutoAi && orders.length === 0) {
        const t = raw.tick();
        if (t % 5 === 0) {
          const all: SeatOrder[] = [];
          for (let s = 0; s < players; s++) {
            const seatOrders = generateDemoOrdersForSeat(s, raw.viewJson(s), callbacks?.onTelegram);
            for (const o of seatOrders) all.push(o);
            demoLoads[s] = Math.min(1.25, 0.14 + seatOrders.length * 0.045 + Math.abs(Math.sin(t * 0.03 + s)) * 0.18);
          }
          stepOrders = all;
        }
      }
      raw.step(stepOrders.length > 0 ? JSON.stringify(stepOrders) : '');
    },
    stepMany(n: number) {
      if (demoAutoAi) {
        for (let i = 0; i < n; i++) this.step([]);
      } else {
        raw.stepMany(n);
      }
    },
    tick() {
      return raw.tick();
    },
    render() {
      return decodeWasmRender(raw.render());
    },
    mapInfo() {
      if (!cachedMap) {
        cachedMap = JSON.parse(raw.mapInfo()) as MapInfo;
      }
      return cachedMap;
    },
    result() {
      const str = raw.resultJson();
      return str ? (JSON.parse(str) as MatchResult) : null;
    },
    hash() {
      return raw.hash();
    },
    snapshot() {
      return raw.snapshot();
    },
    latestLoad() {
      return demoLoads;
    },
    free() {
      raw.free();
    },
  };
}

export async function createSimFromConfig(
  config: MatchConfig,
  opts: { demoAutoAi?: boolean; callbacks?: DemoCallbacks; rawConfigJson?: string } = {}
): Promise<SimHandle> {
  const mod = await loadWasmSimModule();
  if (mod) {
    const cfgStr = opts.rawConfigJson ?? JSON.stringify(config);
    const raw = new mod.WasmSim(cfgStr);
    return wrapWasmSim(raw, config.players, Boolean(opts.demoAutoAi), opts.callbacks);
  }
  const mock = new MockSim(config, Boolean(opts.demoAutoAi), opts.callbacks);
  return {
    isWasm: false,
    step: (orders) => mock.step(orders),
    stepMany: (n) => {
      for (let i = 0; i < n; i++) mock.step([]);
    },
    tick: () => mock.tick(),
    render: () => mock.render(),
    mapInfo: () => mock.mapInfo(),
    result: () => mock.result(),
    hash: () => null,
    snapshot: () => null,
    latestLoad: () => mock.latestLoad(),
    free: () => mock.free(),
  };
}

export async function createSimFromSnapshot(
  snapshotBytesOrBase64: Uint8Array | string,
  fallbackConfig: MatchConfig,
  opts: { demoAutoAi?: boolean; callbacks?: DemoCallbacks } = {}
): Promise<SimHandle> {
  const mod = await loadWasmSimModule();
  if (mod) {
    const bytes =
      typeof snapshotBytesOrBase64 === 'string'
        ? Uint8Array.from(atob(snapshotBytesOrBase64), (c) => c.charCodeAt(0))
        : snapshotBytesOrBase64;
    const raw = mod.WasmSim.fromSnapshot(bytes);
    return wrapWasmSim(raw, fallbackConfig.players, Boolean(opts.demoAutoAi), opts.callbacks);
  }
  return createSimFromConfig(fallbackConfig, opts);
}
