// Who is winning? A small model of each player's chance to win the match, fitted on 560 simulated
// matches (2-8 players, all maps, 14 different bots; tools/win-chance). It weighs army, workers,
// points to come from relays, and the Citadel's health. Points alone name the wrong player in most duels.
import type { RenderState } from '../types';

const COST: Record<string, number> = { rifleman: 50, furnace: 100, tank: 225, walker: 220, gyro: 170 };
const W = [1.282, 0.078, 3.854, -3.612, 0.86, 0.127, 0.879, -0.127];
const PRODUCERS = ['barracks', 'works', 'skydock'];

/** One chance per seat, together 1. Players who are out have 0. */
export function winChances(st: RenderState): number[] {
  const f = st.players.map(() => ({ army: 0, tinkers: 0, relays: 0, hp: 0, prod: 0 }));
  for (const u of st.units) {
    const p = f[u.owner];
    if (!p) continue;
    if (u.kind === 'tinker') p.tinkers++;
    else p.army += (COST[u.kind] ?? 0) * (0.35 + (0.65 * u.hp) / u.max_hp);
  }
  for (const b of st.buildings) {
    const p = f[b.owner];
    if (!p) continue;
    if (b.kind === 'citadel') p.hp = b.hp / b.max_hp;
    else if (b.built >= 1 && PRODUCERS.includes(b.kind)) p.prod++;
  }
  for (const r of st.relays) if (r.owner !== null && f[r.owner]) f[r.owner].relays += r.worth;

  const phase = st.tick / 6000;
  const left = Math.max(0, 6000 - Math.max(st.tick, 900)) / 10;
  const score = f.map((p, i) => {
    if (!st.players[i].alive) return -Infinity;
    const army = Math.log(p.army + 150);
    const tinkers = Math.log(p.tinkers + 2);
    const pts = st.players[i].points / 300;
    const x = [army, army * phase, tinkers, tinkers * phase, pts * phase ** 4 * 4, pts + (p.relays * left * 0.5) / 300, p.hp, Math.log(p.prod + 1)];
    return x.reduce((s, v, k) => s + v * W[k], 0);
  });
  const top = Math.max(...score);
  if (top === -Infinity) return score.map(() => 0);
  const e = score.map((s) => Math.exp(s - top));
  const sum = e.reduce((a, b) => a + b, 0);
  const alive = e.filter((v) => v > 0).length;
  // never certain while somebody else still stands
  return e.map((v) => (alive > 1 && v > 0 ? (0.96 * v) / sum + 0.04 / alive : v / sum));
}

/** The seat clearly ahead, or null while it is close. */
export function favourite(ch: number[]): number | null {
  const order = ch.map((c, i) => ({ c, i })).sort((a, b) => b.c - a.c);
  if (!order.length) return null;
  const gap = order[0].c - (order[1]?.c ?? 0);
  return gap >= 0.08 ? order[0].i : null;
}
