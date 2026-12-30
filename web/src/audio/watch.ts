// Turns successive RenderStates into the things worth hearing that the Fx list doesn't say.

import { DOUBLE_DAMAGE_TICK, MATCH_TICKS, TPS, type Point, type RenderState } from '../types';

export type Cue =
  | { type: 'reset' }
  | { type: 'match_start' | 'first_blood' | 'last_two' | 'overtime' | 'final_minute' | 'bell' | 'comeback' }
  | { type: 'winner'; how: 'ko' | 'points' }
  | { type: 'relay'; lost: boolean; at: Point }
  | { type: 'shell'; to: Point; flightTicks: number }
  | { type: 'ready' | 'mining' | 'hammer' | 'steam'; at: Point };

const FINAL_MINUTE_TICK = MATCH_TICKS - 60 * TPS;
const MAX_STEP = 20;
const COMEBACK_POINTS = 150;

export class MatchWatch {
  private tick: number | null = null;
  private relays: Array<number | null> = [];
  private units = new Map<number, boolean>(); // id -> carrying
  private built = new Map<number, boolean>();
  private shells = new Set<string>();
  private alive = 0;
  private bloodDrawn = false;
  private deficit: number[] = [];
  private leader: number | null = null;
  private comebackCalled = false;

  reset(): void {
    this.tick = null;
  }

  observe(st: RenderState): Cue[] {
    const prev = this.tick;
    const jumped = prev === null || st.tick < prev || st.tick - prev > MAX_STEP;
    this.tick = st.tick;
    const alive = st.players.filter((p) => p.alive).length;
    const cues: Cue[] = [];

    if (jumped) {
      cues.push({ type: 'reset' });
      if (st.tick <= 20) cues.push({ type: 'match_start' });
      this.bloodDrawn = st.tick > 300;
      this.deficit = st.players.map(() => 0);
      this.leader = null;
      this.comebackCalled = false;
      this.remember(st, alive);
      return cues;
    }

    if (!this.bloodDrawn && st.fx.some((f) => f.type === 'death')) {
      this.bloodDrawn = true;
      cues.push({ type: 'first_blood' });
    }

    st.relays.forEach((r, i) => {
      const was = this.relays[i] ?? null;
      if (r.owner !== was) cues.push({ type: 'relay', lost: was !== null, at: { x: r.x, y: r.y } });
    });

    const crossed = (t: number) => prev < t && st.tick >= t;
    if (crossed(DOUBLE_DAMAGE_TICK)) cues.push({ type: 'overtime' });
    if (crossed(FINAL_MINUTE_TICK)) cues.push({ type: 'final_minute' });

    const knockoutWin = alive === 1 && this.alive > 1;
    if (crossed(MATCH_TICKS) && !knockoutWin) cues.push({ type: 'bell' }, { type: 'winner', how: 'points' });
    if (knockoutWin) cues.push({ type: 'bell' }, { type: 'winner', how: 'ko' });
    if (alive === 2 && this.alive > 2) cues.push({ type: 'last_two' });

    if (this.trackComeback(st)) cues.push({ type: 'comeback' });

    for (const u of st.units) {
      const carried = this.units.get(u.id);
      if (carried === undefined) cues.push({ type: 'ready', at: { x: u.x, y: u.y } });
      else if (u.carrying && !carried) cues.push({ type: 'mining', at: { x: u.x, y: u.y } });
    }

    for (const b of st.buildings) {
      const at = { x: b.x, y: b.y };
      if (b.built < 1) {
        if ((st.tick + b.id * 7) % 14 === 0) cues.push({ type: 'hammer', at });
      } else if (this.built.get(b.id) === false) {
        cues.push({ type: 'steam', at });
      } else if ((b.kind === 'boiler' || b.kind === 'pump') && (st.tick + b.id * 37) % 90 === 0) {
        cues.push({ type: 'steam', at });
      }
    }

    for (const s of st.shells) {
      if (!this.shells.has(shellKey(s))) cues.push({ type: 'shell', to: s.to, flightTicks: s.land_tick - st.tick });
    }

    this.remember(st, alive);
    return cues;
  }

  private remember(st: RenderState, alive: number): void {
    this.alive = alive;
    this.relays = st.relays.map((r) => r.owner);
    this.units = new Map(st.units.map((u) => [u.id, u.carrying]));
    this.built = new Map(st.buildings.map((b) => [b.id, b.built >= 1]));
    this.shells = new Set(st.shells.map(shellKey));
  }

  /** True once per match: someone who was far behind takes the lead late on. */
  private trackComeback(st: RenderState): boolean {
    let best = -1;
    let leader: number | null = null;
    st.players.forEach((p, seat) => {
      if (!p.alive) return;
      if (p.points > best) {
        best = p.points;
        leader = seat;
      } else if (p.points === best) leader = null;
    });
    const changed = leader !== null && this.leader !== null && leader !== this.leader;
    if (leader !== null) this.leader = leader;
    const comeback = changed && !this.comebackCalled && st.tick > 2400 && this.deficit[leader!] >= COMEBACK_POINTS;
    st.players.forEach((p, seat) => {
      this.deficit[seat] = Math.max(this.deficit[seat] ?? 0, best - p.points);
    });
    if (comeback) this.comebackCalled = true;
    return comeback;
  }
}

const shellKey = (s: RenderState['shells'][number]) => `${s.start_tick}:${s.from.x.toFixed(1)}:${s.from.y.toFixed(1)}`;
