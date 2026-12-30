// Lightweight bot order generator that drives browser demo matches on top of the REAL WasmSim.
// Uses only the public View JSON returned by WasmSim.viewJson(seat) — zero hard-coded game stats.

import type { SeatOrder, UnitKind } from '../types';

interface SimpleUnit {
  id: number;
  kind: string;
  x: number;
  y: number;
  state?: string | null;
}

interface SimpleBuilding {
  id: number;
  kind: string;
  x: number;
  y: number;
  built: number;
  queue: string[];
}

interface SimpleRelay {
  id: number;
  x: number;
  y: number;
  owner: number | null;
  worth: number;
}

interface SimplePlayer {
  alive: boolean;
  points: number;
  base_x: number;
  base_y: number;
}

interface SimpleView {
  tick: number;
  players: SimplePlayer[];
  brass: number;
  aether: number;
  steam_used: number;
  steam_cap: number;
  units: SimpleUnit[];
  buildings: SimpleBuilding[];
  enemy_units: SimpleUnit[];
  enemy_buildings: SimpleBuilding[];
  relays: SimpleRelay[];
}

const DEMO_TELEGRAMS = [
  'Column advancing on centre relay.',
  'Expanding boiler capacity and bringing works online.',
  'Tank battery rolling out toward neighbour flank.',
  'Gyros sweeping enemy ore line.',
  'Contesting side relay — hold ground!',
  'Pushing nearest enemy Citadel with full force.',
  'Reinforcements queued at barracks and works.',
  'Double-damage bell approaching — committing reserves.',
];

export function generateDemoOrdersForSeat(
  seat: number,
  viewJson: string,
  onTelegram?: (seat: number, tick: number, text: string) => void
): SeatOrder[] {
  let v: SimpleView;
  try {
    v = JSON.parse(viewJson) as SimpleView;
  } catch {
    return [];
  }
  if (!v.players[0]?.alive) return [];

  const orders: SeatOrder[] = [];
  const push = (order: Record<string, unknown>) => {
    if (orders.length < 28) orders.push({ seat, order });
  };

  // 1. Send idle tinkers to mine
  const idleTinkers = v.units.filter((u) => u.kind === 'tinker' && (!u.state || u.state === 'idle'));
  if (idleTinkers.length > 0) {
    push({ do: 'mine', units: idleTinkers.map((u) => u.id) });
  }

  // 2. Build progression (sim handles placement & cost validation cleanly)
  const countB = (k: string) => v.buildings.filter((b) => b.kind === k).length;
  const boilers = countB('boiler');
  const barracks = countB('barracks');
  const pumps = countB('pump');
  const works = countB('works');
  const skydocks = countB('skydock');
  const towers = countB('tower');

  if (v.steam_cap - v.steam_used <= 3 && boilers < 6) {
    push({ do: 'build', kind: 'boiler' });
  } else if (barracks === 0) {
    push({ do: 'build', kind: 'barracks' });
  } else if (pumps === 0) {
    push({ do: 'build', kind: 'pump' });
  } else if (works === 0) {
    push({ do: 'build', kind: 'works' });
  } else if (towers < 1) {
    push({ do: 'build', kind: 'tower' });
  } else if (skydocks === 0) {
    push({ do: 'build', kind: 'skydock' });
  } else if (barracks < 2 && v.brass > 350) {
    push({ do: 'build', kind: 'barracks' });
  }

  // 3. Train economy + diverse army mix
  const tinkers = v.units.filter((u) => u.kind === 'tinker').length;
  if (tinkers < 7) {
    push({ do: 'train', kind: 'tinker', count: 1 });
  }

  if (v.steam_used < v.steam_cap) {
    const phase = (Math.floor(v.tick / 10) + seat) % 6;
    const mix: UnitKind[] = ['rifleman', 'furnace', 'tank', 'walker', 'gyro', 'rifleman'];
    push({ do: 'train', kind: mix[phase], count: 1 });
    if (v.brass > 220) {
      push({ do: 'train', kind: 'rifleman', count: 1 });
    }
  }

  // 4. Tactical army commands
  const army = v.units.filter((u) => u.kind !== 'tinker');
  if (army.length >= 3) {
    // Check for immediate threats near our base
    const baseX = v.players[0].base_x;
    const baseY = v.players[0].base_y;
    const threat = v.enemy_units.find((e) => Math.hypot(e.x - baseX, e.y - baseY) < 18);

    if (threat) {
      push({ do: 'attack', units: army.map((u) => u.id), x: threat.x, y: threat.y });
    } else {
      // Gyros harass an alive enemy base
      const gyros = army.filter((u) => u.kind === 'gyro');
      const ground = army.filter((u) => u.kind !== 'gyro');
      const aliveEnemies = v.players
        .map((p, idx) => ({ p, idx }))
        .filter((x) => x.idx > 0 && x.p.alive);

      if (gyros.length > 0 && aliveEnemies.length > 0) {
        const pick = aliveEnemies[(seat + Math.floor(v.tick / 300)) % aliveEnemies.length].p;
        push({ do: 'attack', units: gyros.map((u) => u.id), x: pick.base_x, y: pick.base_y });
      }

      if (ground.length > 0) {
        const pushBase = (ground.length >= 10 || v.tick > 1600) && aliveEnemies.length > 0;
        if (pushBase) {
          // Pick closest alive enemy base (or one with known enemy buildings)
          aliveEnemies.sort(
            (a, b) =>
              Math.hypot(a.p.base_x - baseX, a.p.base_y - baseY) -
              Math.hypot(b.p.base_x - baseX, b.p.base_y - baseY)
          );
          const target = aliveEnemies[0].p;
          push({ do: 'attack', units: ground.map((u) => u.id), x: target.base_x, y: target.base_y });
        } else if (v.relays.length > 0) {
          // Contest nearest unowned relay or centre relay
          const wanted = v.relays
            .filter((r) => r.owner !== 0)
            .sort((a, b) => Math.hypot(a.x - baseX, a.y - baseY) - Math.hypot(b.x - baseX, b.y - baseY));
          const targetRelay = wanted[0] ?? v.relays[0];
          push({ do: 'attack', units: ground.map((u) => u.id), x: targetRelay.x, y: targetRelay.y });
        }
      }
    }
  }

  // Periodic spectator telegram
  if (onTelegram && v.tick > 60 && (v.tick + seat * 45) % 280 === 0) {
    const text = DEMO_TELEGRAMS[(Math.floor(v.tick / 25) + seat) % DEMO_TELEGRAMS.length];
    onTelegram(seat, v.tick, text);
  }

  return orders;
}
