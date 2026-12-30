import {
  DOUBLE_DAMAGE_TICK,
  MATCH_TICKS,
  RELAY_PAY_TICK,
  type BuildingKind,
  type BuildingView,
  type Fx,
  type MapInfo,
  type MapKind,
  type MatchConfig,
  type MatchResult,
  type OreView,
  type Point,
  type RelayView,
  type RenderPlayer,
  type RenderShell,
  type RenderState,
  type RenderUnit,
  type SeatOrder,
  type SeatStats,
  type UnitKind,
  type Wall,
} from '../types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface UnitDef {
  costBrass: number;
  costAether: number;
  steam: number;
  hp: number;
  speed: number;
  range: number;
  damage: number;
  cooldown: number;
  flying?: boolean;
  splash?: number;
  value: number;
}

const UNIT_DEFS: Record<UnitKind, UnitDef> = {
  tinker:   { costBrass: 45,  costAether: 0,  steam: 1, hp: 55,  speed: 0.42, range: 2.0, damage: 4,  cooldown: 12, value: 45 },
  rifleman: { costBrass: 55,  costAether: 0,  steam: 1, hp: 70,  speed: 0.45, range: 7.5, damage: 9,  cooldown: 7,  value: 55 },
  furnace:  { costBrass: 85,  costAether: 20, steam: 2, hp: 145, speed: 0.34, range: 4.0, damage: 15, cooldown: 5,  value: 105 },
  tank:     { costBrass: 140, costAether: 45, steam: 3, hp: 220, speed: 0.28, range: 13.5, damage: 34, cooldown: 22, splash: 2.8, value: 185 },
  walker:   { costBrass: 125, costAether: 35, steam: 3, hp: 180, speed: 0.38, range: 9.0, damage: 12, cooldown: 4,  value: 160 },
  gyro:     { costBrass: 110, costAether: 40, steam: 2, hp: 95,  speed: 0.68, range: 7.0, damage: 11, cooldown: 6,  flying: true, value: 150 },
};

const BUILDING_HP: Record<BuildingKind, number> = {
  citadel: 1200,
  boiler: 320,
  pump: 340,
  barracks: 460,
  works: 540,
  skydock: 440,
  tower: 420,
};

interface InternalUnit extends RenderUnit {
  cd: number;
  cargo: number;
  targetX: number;
  targetY: number;
  role: 'mine' | 'army' | 'raid';
}

interface InternalBuilding extends BuildingView {
  cd: number;
  trainTimer: number;
}

interface InternalShell extends RenderShell {
  damage: number;
  splash: number;
}

interface InternalPlayer extends RenderPlayer {
  citadelDamageBy: Map<number, number>;
  stats: SeatStats;
  baseX: number;
  baseY: number;
  aggroSeed: number;
  builtKinds: Set<BuildingKind>;
}

const DEMO_TELEGRAMS = [
  'Advance column to centre relay — watch for flankers.',
  'Shifting two furnaces to screen the northern wall.',
  'Tank salvo lined up on east bastion.',
  'Gyros sweeping ore line; pulling tinkers back.',
  'Hold the bridge! Boiler pressure at maximum.',
  'Citadel taking fire — rallying all walkers home!',
  'Double-damage bell soon. Committing full army.',
  'Relay secured. Pushing south-west sector now.',
];

export interface DemoCallbacks {
  onTelegram?: (seat: number, tick: number, text: string) => void;
}

export class MockSim {
  readonly config: MatchConfig;
  private rng: () => number;
  private _tick = 0;
  private nextId = 1;
  private mapData: MapInfo;
  private units: InternalUnit[] = [];
  private buildings: InternalBuilding[] = [];
  private shells: InternalShell[] = [];
  private relays: RelayView[] = [];
  private ores: OreView[] = [];
  private players: InternalPlayer[] = [];
  private lastFx: Fx[] = [];
  private lastLoad: number[] = [];
  private _result: MatchResult | null = null;
  private demoAutoAi: boolean;
  private callbacks?: DemoCallbacks;

  constructor(config: MatchConfig, demoAutoAi = true, callbacks?: DemoCallbacks) {
    this.config = { ...config, players: Math.max(2, Math.min(8, config.players)) };
    this.demoAutoAi = demoAutoAi;
    this.callbacks = callbacks;
    this.rng = mulberry32((config.seed ^ (config.players * 2654435761)) >>> 0);
    this.mapData = this.generateMap(this.config.map, this.config.players);
    this.initEntities();
  }

  private generateMap(map: MapKind, n: number): MapInfo {
    const baseRadius = 28 + n * 4.2;
    const worldRadius = baseRadius + 14;
    const twist = this.rng() * Math.PI * 2;
    const walls: Wall[] = [];
    const ores: OreView[] = [];
    const vents: Point[] = [];
    const relays: Point[] = [{ x: 0, y: 0 }];

    // Deterministic sector features rotated N times for fairness.
    const oreOffAngle = 0.24 + this.rng() * 0.1;
    const oreDist = baseRadius - 4.5;
    const farOreAngle = -0.34 - this.rng() * 0.08;
    const farOreDist = baseRadius * 0.72;
    const ventAngle = -0.22 - this.rng() * 0.06;
    const ventDist = baseRadius - 2.0;

    let oreId = 1;
    for (let i = 0; i < n; i++) {
      const baseAngle = twist + (i * Math.PI * 2) / n;
      const midAngle = baseAngle + Math.PI / n;

      // Side relays between neighbours (for N=2, place two side relays at +/-90 deg)
      if (n === 2) {
        if (i === 0) {
          relays.push({ x: Math.cos(midAngle) * (baseRadius * 0.58), y: Math.sin(midAngle) * (baseRadius * 0.58) });
          relays.push({ x: Math.cos(midAngle + Math.PI) * (baseRadius * 0.58), y: Math.sin(midAngle + Math.PI) * (baseRadius * 0.58) });
        }
      } else {
        relays.push({
          x: Math.cos(midAngle) * (baseRadius * 0.62),
          y: Math.sin(midAngle) * (baseRadius * 0.62),
        });
      }

      // Close ore + forward ore
      ores.push({
        id: oreId++,
        x: Math.cos(baseAngle + oreOffAngle) * oreDist,
        y: Math.sin(baseAngle + oreOffAngle) * oreDist,
        amount: 2400,
      });
      ores.push({
        id: oreId++,
        x: Math.cos(baseAngle + farOreAngle) * farOreDist,
        y: Math.sin(baseAngle + farOreAngle) * farOreDist,
        amount: 1800,
      });

      // Aether vent
      vents.push({
        x: Math.cos(baseAngle + ventAngle) * ventDist,
        y: Math.sin(baseAngle + ventAngle) * ventDist,
      });

      if (map === 'gearworks') {
        // Bastion walls with a gate opening toward centre
        const rInner = baseRadius * 0.44;
        const a1 = baseAngle - Math.PI / n * 0.62;
        const a2 = baseAngle - Math.PI / n * 0.18;
        const a3 = baseAngle + Math.PI / n * 0.18;
        const a4 = baseAngle + Math.PI / n * 0.62;
        walls.push({
          x1: Math.cos(a1) * rInner,
          y1: Math.sin(a1) * rInner,
          x2: Math.cos(a2) * rInner,
          y2: Math.sin(a2) * rInner,
          r: 1.5,
          chasm: false,
        });
        walls.push({
          x1: Math.cos(a3) * rInner,
          y1: Math.sin(a3) * rInner,
          x2: Math.cos(a4) * rInner,
          y2: Math.sin(a4) * rInner,
          r: 1.5,
          chasm: false,
        });
      } else if (map === 'causeway') {
        // Chasms splitting sectors, leaving bridge gaps
        const r1 = baseRadius * 0.28;
        const r2 = baseRadius * 0.50;
        const r3 = baseRadius * 0.72;
        const r4 = baseRadius * 0.96;
        walls.push({
          x1: Math.cos(midAngle) * r1,
          y1: Math.sin(midAngle) * r1,
          x2: Math.cos(midAngle) * r2,
          y2: Math.sin(midAngle) * r2,
          r: 1.9,
          chasm: true,
        });
        walls.push({
          x1: Math.cos(midAngle) * r3,
          y1: Math.sin(midAngle) * r3,
          x2: Math.cos(midAngle) * r4,
          y2: Math.sin(midAngle) * r4,
          r: 2.1,
          chasm: true,
        });
      } else {
        // Foundry: subtle outer foundry pillars
        const rP = baseRadius * 0.36;
        const ap = midAngle;
        walls.push({
          x1: Math.cos(ap - 0.06) * rP,
          y1: Math.sin(ap - 0.06) * rP,
          x2: Math.cos(ap + 0.06) * rP,
          y2: Math.sin(ap + 0.06) * rP,
          r: 1.4,
          chasm: false,
        });
      }
    }

    return {
      map,
      players: n,
      base_radius: baseRadius,
      world_radius: worldRadius,
      walls,
      ores,
      vents,
      relays,
    };
  }

  private initEntities(): void {
    const n = this.config.players;
    this.ores = this.mapData.ores.map((o) => ({ ...o }));
    this.relays = this.mapData.relays.map((pt, idx) => ({
      id: idx,
      x: pt.x,
      y: pt.y,
      owner: null,
      capturing: null,
      progress: 0,
      worth: idx === 0 ? 2 : 1,
    }));

    // Reconstruct base angles from the first ore per player or directly via base_radius
    const twist = Math.atan2(this.mapData.vents[0].y, this.mapData.vents[0].x) + 0.25;
    for (let seat = 0; seat < n; seat++) {
      const angle = twist + (seat * Math.PI * 2) / n;
      const bx = Math.cos(angle) * this.mapData.base_radius;
      const by = Math.sin(angle) * this.mapData.base_radius;

      this.players.push({
        alive: true,
        points: 0,
        brass: 200,
        aether: 0,
        steam_used: 5,
        steam_cap: 10,
        army_value: 225,
        citadelDamageBy: new Map(),
        baseX: bx,
        baseY: by,
        aggroSeed: this.rng(),
        builtKinds: new Set<BuildingKind>(['citadel']),
        stats: {
          points: 0,
          knockouts: 0,
          out_tick: null,
          value_destroyed: 0,
          value_lost: 0,
          brass_mined: 0,
          units_made: 5,
          fuel: 0,
        },
      });

      this.buildings.push({
        id: this.nextId++,
        owner: seat,
        kind: 'citadel',
        x: bx,
        y: by,
        hp: BUILDING_HP.citadel,
        max_hp: BUILDING_HP.citadel,
        built: 1,
        queue: [],
        seen_tick: 0,
        cd: 0,
        trainTimer: 0,
      });

      // 5 starting Tinkers around the Citadel
      for (let t = 0; t < 5; t++) {
        const a = angle + Math.PI + (t - 2) * 0.42;
        this.units.push({
          id: this.nextId++,
          owner: seat,
          kind: 'tinker',
          x: bx + Math.cos(a) * 3.4,
          y: by + Math.sin(a) * 3.4,
          dir: a,
          hp: UNIT_DEFS.tinker.hp,
          max_hp: UNIT_DEFS.tinker.hp,
          carrying: false,
          cd: 0,
          cargo: 0,
          targetX: bx,
          targetY: by,
          role: 'mine',
        });
      }
      this.lastLoad.push(0.12);
    }
  }

  tick(): number {
    return this._tick;
  }

  mapInfo(): MapInfo {
    return this.mapData;
  }

  result(): MatchResult | null {
    return this._result;
  }

  latestLoad(): number[] {
    return this.lastLoad;
  }

  step(_orders: SeatOrder[] = []): void {
    if (this._result) return;
    this._tick++;
    this.lastFx = [];

    if (this.demoAutoAi) {
      this.runDemoBotEconomyAndTactics();
    }

    this.stepProduction();
    this.stepUnits();
    this.stepBuildings();
    this.stepShells();
    this.stepRelays();
    this.checkKnockoutsAndEnd();
    this.refreshPlayerAggregates();
  }

  private runDemoBotEconomyAndTactics(): void {
    const t = this._tick;
    for (let seat = 0; seat < this.players.length; seat++) {
      const p = this.players[seat];
      if (!p.alive) {
        this.lastLoad[seat] = 0;
        continue;
      }

      // Simulated script thinking fuel load (spikes mildly during big engagements)
      const baseLoad = 0.14 + 0.18 * Math.abs(Math.sin(t * 0.04 + seat * 1.7));
      const spike = (t + seat * 17) % 113 < 6 ? 0.85 : 0;
      this.lastLoad[seat] = Math.min(1.4, baseLoad + spike);
      p.stats.fuel += Math.round(this.lastLoad[seat] * 500_000);

      // Passive trickle from pumps + mining assist so demo matches stay action-packed
      const pumps = this.buildings.filter((b) => b.owner === seat && b.kind === 'pump' && b.built >= 1).length;
      p.aether += pumps * 0.65 + (t > 120 ? 0.25 : 0);
      p.brass += 0.9;

      // Build progression every ~25 ticks
      if ((t + seat * 7) % 24 === 0) {
        this.demoTryBuild(seat, p);
      }

      // Train combat units
      if ((t + seat * 5) % 12 === 0 && p.steam_used < p.steam_cap - 1) {
        this.demoTryTrain(seat, p);
      }

      // Issue squad movement & attacks every 18 ticks
      if ((t + seat * 9) % 18 === 0) {
        this.demoCommandArmy(seat, p);
      }

      // Occasional entertaining telegrams
      if (t > 80 && (t + seat * 53) % 290 === 0 && this.callbacks?.onTelegram) {
        const msg = DEMO_TELEGRAMS[(Math.floor(t / 17) + seat) % DEMO_TELEGRAMS.length];
        this.callbacks.onTelegram(seat, t, msg);
      }
    }
  }

  private demoTryBuild(seat: number, p: InternalPlayer): void {
    const owned = this.buildings.filter((b) => b.owner === seat);
    const countKind = (k: BuildingKind) => owned.filter((b) => b.kind === k).length;
    const towardCenter = Math.atan2(-p.baseY, -p.baseX);

    const placeNear = (kind: BuildingKind, dist: number, angleOffset: number, cost: number): boolean => {
      if (p.brass < cost) return false;
      p.brass -= cost;
      const a = towardCenter + angleOffset;
      const x = p.baseX + Math.cos(a) * dist;
      const y = p.baseY + Math.sin(a) * dist;
      this.buildings.push({
        id: this.nextId++,
        owner: seat,
        kind,
        x,
        y,
        hp: BUILDING_HP[kind] * 0.25,
        max_hp: BUILDING_HP[kind],
        built: 0.2,
        queue: [],
        seen_tick: this._tick,
        cd: 0,
        trainTimer: 0,
      });
      p.builtKinds.add(kind);
      return true;
    };

    if (countKind('barracks') === 0) {
      placeNear('barracks', 6.8, 0.35, 110);
    } else if (countKind('boiler') < 4 && p.steam_cap - p.steam_used <= 4) {
      const idx = countKind('boiler');
      placeNear('boiler', 6.4, -0.55 - idx * 0.42, 80);
    } else if (countKind('pump') === 0 && p.brass >= 100) {
      const vent = this.mapData.vents[seat];
      if (vent) {
        p.brass -= 100;
        this.buildings.push({
          id: this.nextId++,
          owner: seat,
          kind: 'pump',
          x: vent.x,
          y: vent.y,
          hp: BUILDING_HP.pump * 0.3,
          max_hp: BUILDING_HP.pump,
          built: 0.25,
          queue: [],
          seen_tick: this._tick,
          cd: 0,
          trainTimer: 0,
        });
      }
    } else if (countKind('works') === 0) {
      placeNear('works', 7.8, -0.25, 160);
    } else if (countKind('tower') < 2) {
      const idx = countKind('tower');
      placeNear('tower', 9.2, idx === 0 ? 0.55 : -0.55, 120);
    } else if (countKind('skydock') === 0) {
      placeNear('skydock', 8.2, 0.85, 150);
    }
  }

  private demoTryTrain(seat: number, p: InternalPlayer): void {
    const prod = this.buildings.filter((b) => b.owner === seat && b.built >= 1 && b.queue.length < 2);
    const roll = this.rng();

    const tryQueue = (bKind: BuildingKind, uKind: UnitKind): boolean => {
      const b = prod.find((x) => x.kind === bKind);
      if (!b) return false;
      const def = UNIT_DEFS[uKind];
      if (p.brass < def.costBrass || p.aether < def.costAether) return false;
      if (p.steam_used + def.steam > p.steam_cap) return false;
      p.brass -= def.costBrass;
      p.aether -= def.costAether;
      b.queue.push(uKind);
      return true;
    };

    const tinkers = this.units.filter((u) => u.owner === seat && u.kind === 'tinker').length;
    if (tinkers < 6 && tryQueue('citadel', 'tinker')) return;

    if (roll < 0.25 && tryQueue('works', 'tank')) return;
    if (roll < 0.48 && tryQueue('works', 'walker')) return;
    if (roll < 0.68 && tryQueue('skydock', 'gyro')) return;
    if (roll < 0.84 && tryQueue('barracks', 'furnace')) return;
    tryQueue('barracks', 'rifleman');
  }

  private demoCommandArmy(seat: number, p: InternalPlayer): void {
    const army = this.units.filter((u) => u.owner === seat && u.kind !== 'tinker');
    if (army.length === 0) return;

    // Pick objective: centre relay, nearest unowned relay, or weakest enemy Citadel!
    const lateGame = this._tick > 900 || army.length >= 9;
    let targetX = 0;
    let targetY = 0;

    if (lateGame) {
      // Find a live opponent citadel to assault
      const enemyCitadels = this.buildings.filter((b) => b.kind === 'citadel' && b.owner !== seat);
      if (enemyCitadels.length > 0) {
        enemyCitadels.sort((a, b) => {
          const scoreA = a.hp + Math.hypot(a.x - p.baseX, a.y - p.baseY) * 8;
          const scoreB = b.hp + Math.hypot(b.x - p.baseX, b.y - p.baseY) * 8;
          return scoreA - scoreB;
        });
        const pick = enemyCitadels[0];
        targetX = pick.x;
        targetY = pick.y;
      }
    } else {
      // Contest unowned relays or centre
      const wanted = this.relays
        .filter((r) => r.owner !== seat)
        .sort((a, b) => Math.hypot(a.x - p.baseX, a.y - p.baseY) - Math.hypot(b.x - p.baseX, b.y - p.baseY));
      if (wanted.length > 0) {
        const pick = this.rng() < 0.5 ? this.relays[0] : wanted[0];
        targetX = pick.x;
        targetY = pick.y;
      }
    }

    for (let i = 0; i < army.length; i++) {
      const u = army[i];
      if (u.kind === 'gyro') {
        // Gyros raid enemy bases or harass flanks
        const enemyCitadels = this.buildings.filter((b) => b.kind === 'citadel' && b.owner !== seat);
        if (enemyCitadels.length > 0) {
          const pick = enemyCitadels[(seat + i) % enemyCitadels.length];
          u.targetX = pick.x + Math.cos(this._tick * 0.05 + i) * 5;
          u.targetY = pick.y + Math.sin(this._tick * 0.05 + i) * 5;
          continue;
        }
      }
      const spread = (i % 5 - 2) * 1.6;
      const spreadY = (Math.floor(i / 5) - 1) * 1.6;
      u.targetX = targetX + spread;
      u.targetY = targetY + spreadY;
    }
  }

  private stepProduction(): void {
    for (const b of this.buildings) {
      if (b.built < 1) {
        b.built = Math.min(1, b.built + 0.025);
        b.hp = Math.min(b.max_hp, b.hp + b.max_hp * 0.022);
        continue;
      }
      if (b.queue.length > 0) {
        b.trainTimer++;
        if (b.trainTimer >= 22) {
          b.trainTimer = 0;
          const kind = b.queue.shift()!;
          const def = UNIT_DEFS[kind];
          const p = this.players[b.owner];
          if (p && p.alive && this.units.length < 475) {
            const a = Math.atan2(-b.y, -b.x) + (this.rng() - 0.5) * 1.2;
            this.units.push({
              id: this.nextId++,
              owner: b.owner,
              kind,
              x: b.x + Math.cos(a) * 2.6,
              y: b.y + Math.sin(a) * 2.6,
              dir: a,
              hp: def.hp,
              max_hp: def.hp,
              carrying: false,
              cd: 0,
              cargo: 0,
              targetX: kind === 'tinker' ? b.x : 0,
              targetY: kind === 'tinker' ? b.y : 0,
              role: kind === 'tinker' ? 'mine' : 'army',
            });
            p.stats.units_made++;
          }
        }
      }
    }
  }

  private stepUnits(): void {
    const buildingMult = this._tick >= DOUBLE_DAMAGE_TICK ? 2 : 1;

    for (const u of this.units) {
      const def = UNIT_DEFS[u.kind];
      if (u.cd > 0) u.cd--;

      if (u.kind === 'tinker') {
        this.stepTinker(u, def);
        continue;
      }

      // Find nearest enemy unit or building within sight/weapon range
      let bestTargetUnit: InternalUnit | null = null;
      let bestUnitDist = def.range + 4.5;
      for (const other of this.units) {
        if (other.owner === u.owner || other.hp <= 0) continue;
        // Furnace can't hit flying gyros
        if (u.kind === 'furnace' && UNIT_DEFS[other.kind].flying) continue;
        if (u.kind === 'tank' && UNIT_DEFS[other.kind].flying) continue;
        const d = Math.hypot(other.x - u.x, other.y - u.y);
        if (d < bestUnitDist) {
          bestUnitDist = d;
          bestTargetUnit = other;
        }
      }

      let bestTargetBldg: InternalBuilding | null = null;
      let bestBldgDist = def.range + 5.5;
      if (!bestTargetUnit || bestUnitDist > def.range) {
        for (const b of this.buildings) {
          if (b.owner === u.owner || b.hp <= 0) continue;
          const d = Math.hypot(b.x - u.x, b.y - u.y);
          if (d < bestBldgDist) {
            bestBldgDist = d;
            bestTargetBldg = b;
          }
        }
      }

      const target = bestTargetUnit ?? bestTargetBldg;
      const dist = bestTargetUnit ? bestUnitDist : bestBldgDist;

      if (target && dist <= def.range) {
        u.dir = Math.atan2(target.y - u.y, target.x - u.x);
        if (u.cd === 0) {
          u.cd = def.cooldown;
          if (u.kind === 'tank') {
            const flightTicks = Math.max(4, Math.round((0.6 + 0.05 * dist) * 10));
            this.shells.push({
              owner: u.owner,
              from: { x: u.x, y: u.y },
              to: { x: target.x, y: target.y },
              start_tick: this._tick,
              land_tick: this._tick + flightTicks,
              damage: def.damage,
              splash: def.splash ?? 2.5,
            });
            this.lastFx.push({
              type: 'shot',
              from: { x: u.x, y: u.y },
              to: { x: u.x + Math.cos(u.dir) * 2.5, y: u.y + Math.sin(u.dir) * 2.5 },
              owner: u.owner,
              kind: 'tank',
            });
          } else if (u.kind === 'furnace') {
            this.lastFx.push({
              type: 'flame',
              from: { x: u.x, y: u.y },
              to: { x: target.x, y: target.y },
              owner: u.owner,
            });
            // Splash burn cone
            for (const other of this.units) {
              if (other.owner === u.owner || UNIT_DEFS[other.kind].flying) continue;
              if (Math.hypot(other.x - target.x, other.y - target.y) <= 2.4) {
                other.hp -= def.damage;
              }
            }
            if (bestTargetBldg && !bestTargetUnit) {
              this.damageBuilding(bestTargetBldg, def.damage * buildingMult, u.owner);
            }
          } else {
            this.lastFx.push({
              type: 'shot',
              from: { x: u.x, y: u.y },
              to: { x: target.x, y: target.y },
              owner: u.owner,
              kind: u.kind,
            });
            if (bestTargetUnit) {
              bestTargetUnit.hp -= def.damage;
            } else if (bestTargetBldg) {
              this.damageBuilding(bestTargetBldg, def.damage * buildingMult, u.owner);
            }
          }
        }
      } else {
        // Move toward combat target or rally point
        const gx = target ? target.x : u.targetX;
        const gy = target ? target.y : u.targetY;
        const dx = gx - u.x;
        const dy = gy - u.y;
        const d = Math.hypot(dx, dy);
        if (d > 0.4) {
          const vx = (dx / d) * def.speed;
          const vy = (dy / d) * def.speed;
          u.dir = Math.atan2(vy, vx);
          const nx = u.x + vx;
          const ny = u.y + vy;
          const clamped = this.clampMove(nx, ny, Boolean(def.flying));
          u.x = clamped.x;
          u.y = clamped.y;
        }
      }
    }

    // Soft separation so units form readable squads instead of stacking
    for (let i = 0; i < this.units.length; i++) {
      const a = this.units[i];
      for (let j = i + 1; j < this.units.length; j++) {
        const b = this.units[j];
        if (Boolean(UNIT_DEFS[a.kind].flying) !== Boolean(UNIT_DEFS[b.kind].flying)) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0.0001 && d2 < 1.35) {
          const d = Math.sqrt(d2);
          const push = (1.16 - d) * 0.16;
          const px = (dx / d) * push;
          const py = (dy / d) * push;
          a.x -= px;
          a.y -= py;
          b.x += px;
          b.y += py;
        }
      }
    }

    // Remove dead units & emit death FX
    const survivors: InternalUnit[] = [];
    for (const u of this.units) {
      if (u.hp <= 0) {
        this.lastFx.push({ type: 'death', at: { x: u.x, y: u.y }, owner: u.owner, kind: u.kind });
        const p = this.players[u.owner];
        if (p) p.stats.value_lost += UNIT_DEFS[u.kind].value;
      } else {
        survivors.push(u);
      }
    }
    this.units = survivors;
  }

  private stepTinker(u: InternalUnit, def: UnitDef): void {
    const p = this.players[u.owner];
    if (!p || !p.alive) return;

    if (u.carrying) {
      const dx = p.baseX - u.x;
      const dy = p.baseY - u.y;
      const d = Math.hypot(dx, dy);
      if (d < 2.6) {
        p.brass += u.cargo;
        p.stats.brass_mined += Math.round(u.cargo);
        u.cargo = 0;
        u.carrying = false;
      } else {
        u.dir = Math.atan2(dy, dx);
        u.x += (dx / d) * def.speed;
        u.y += (dy / d) * def.speed;
      }
      return;
    }

    // Find nearest ore with remaining amount
    let bestOre: OreView | null = null;
    let bestDist = Infinity;
    for (const ore of this.ores) {
      if (ore.amount <= 0) continue;
      const d = Math.hypot(ore.x - u.x, ore.y - u.y);
      if (d < bestDist) {
        bestDist = d;
        bestOre = ore;
      }
    }
    if (!bestOre) return;
    if (bestDist < 2.1) {
      const take = Math.min(14, bestOre.amount);
      bestOre.amount -= take;
      u.cargo = take;
      u.carrying = true;
    } else {
      const dx = bestOre.x - u.x;
      const dy = bestOre.y - u.y;
      u.dir = Math.atan2(dy, dx);
      u.x += (dx / bestDist) * def.speed;
      u.y += (dy / bestDist) * def.speed;
    }
  }

  private stepBuildings(): void {
    for (const b of this.buildings) {
      if (b.built < 1 || (b.kind !== 'citadel' && b.kind !== 'tower')) continue;
      if (b.cd > 0) {
        b.cd--;
        continue;
      }
      const range = b.kind === 'citadel' ? 11 : 10;
      const dmg = b.kind === 'citadel' ? 16 : 13;
      let target: InternalUnit | null = null;
      let best = range;
      for (const u of this.units) {
        if (u.owner === b.owner || u.hp <= 0) continue;
        const d = Math.hypot(u.x - b.x, u.y - b.y);
        if (d < best) {
          best = d;
          target = u;
        }
      }
      if (target) {
        b.cd = 9;
        target.hp -= dmg;
        this.lastFx.push({
          type: 'shot',
          from: { x: b.x, y: b.y },
          to: { x: target.x, y: target.y },
          owner: b.owner,
          kind: b.kind,
        });
      }
    }
  }

  private stepShells(): void {
    const buildingMult = this._tick >= DOUBLE_DAMAGE_TICK ? 2 : 1;
    const active: InternalShell[] = [];
    for (const s of this.shells) {
      if (this._tick >= s.land_tick) {
        this.lastFx.push({ type: 'boom', at: { x: s.to.x, y: s.to.y }, size: s.splash });
        for (const u of this.units) {
          if (UNIT_DEFS[u.kind].flying) continue;
          const d = Math.hypot(u.x - s.to.x, u.y - s.to.y);
          if (d <= s.splash) {
            const falloff = 1 - (d / s.splash) * 0.55;
            u.hp -= s.damage * falloff;
          }
        }
        for (const b of this.buildings) {
          if (b.owner === s.owner) continue;
          const d = Math.hypot(b.x - s.to.x, b.y - s.to.y);
          if (d <= s.splash + 1.8) {
            this.damageBuilding(b, s.damage * 1.15 * buildingMult, s.owner);
          }
        }
      } else {
        active.push(s);
      }
    }
    this.shells = active;
  }

  private damageBuilding(b: InternalBuilding, dmg: number, attacker: number): void {
    b.hp -= dmg;
    if (b.kind === 'citadel' && attacker !== b.owner) {
      const victim = this.players[b.owner];
      if (victim) {
        victim.citadelDamageBy.set(attacker, (victim.citadelDamageBy.get(attacker) ?? 0) + dmg);
      }
    }
    const atkPlayer = this.players[attacker];
    if (atkPlayer) {
      atkPlayer.stats.value_destroyed += Math.round(dmg * 0.5);
    }
  }

  private stepRelays(): void {
    for (const relay of this.relays) {
      const present = new Set<number>();
      for (const u of this.units) {
        if (u.kind === 'tinker' || UNIT_DEFS[u.kind].flying) continue;
        if (Math.hypot(u.x - relay.x, u.y - relay.y) <= 5.2) {
          present.add(u.owner);
        }
      }

      if (present.size === 1) {
        const seat = [...present][0];
        if (relay.owner !== seat) {
          if (relay.capturing === seat) {
            relay.progress = Math.min(1, relay.progress + 0.02); // 5 seconds at 10 tps
            if (relay.progress >= 1) {
              relay.owner = seat;
              relay.capturing = null;
              relay.progress = 1;
            }
          } else {
            relay.capturing = seat;
            relay.progress = 0.02;
          }
        }
      } else {
        relay.capturing = null;
        if (relay.owner === null) relay.progress = Math.max(0, relay.progress - 0.01);
      }

      // Pay points from 1:30 (tick 900) every 10 ticks (1s)
      if (this._tick >= RELAY_PAY_TICK && this._tick % 10 === 0 && relay.owner !== null) {
        const p = this.players[relay.owner];
        if (p && p.alive) {
          p.points += relay.worth;
          p.stats.points = p.points;
        }
      }
    }
  }

  private checkKnockoutsAndEnd(): void {
    const knockedSeats: number[] = [];
    const aliveBuildings: InternalBuilding[] = [];

    for (const b of this.buildings) {
      if (b.hp <= 0) {
        this.lastFx.push({ type: 'boom', at: { x: b.x, y: b.y }, size: b.kind === 'citadel' ? 6.5 : 3.2 });
        if (b.kind === 'citadel') {
          knockedSeats.push(b.owner);
        }
      } else {
        aliveBuildings.push(b);
      }
    }
    this.buildings = aliveBuildings;

    for (const seat of knockedSeats) {
      const p = this.players[seat];
      if (!p || !p.alive) continue;
      p.alive = false;
      p.stats.out_tick = this._tick;

      // Award 150 pts to whoever dealt most Citadel damage
      let killer: number | null = null;
      let topDmg = 0;
      for (const [atk, dmg] of p.citadelDamageBy.entries()) {
        if (dmg > topDmg && this.players[atk]?.alive) {
          topDmg = dmg;
          killer = atk;
        }
      }
      if (killer !== null) {
        this.players[killer].points += 150;
        this.players[killer].stats.points = this.players[killer].points;
        this.players[killer].stats.knockouts += 1;
      }

      this.lastFx.push({
        type: 'knockout',
        seat,
        by: killer,
        at: { x: p.baseX, y: p.baseY },
      });

      // Remove all remaining units and buildings of knocked-out seat
      this.units = this.units.filter((u) => u.owner !== seat);
      this.buildings = this.buildings.filter((b) => b.owner !== seat);
      for (const r of this.relays) {
        if (r.owner === seat) {
          r.owner = null;
          r.progress = 0;
        }
      }
    }

    const alive = this.players
      .map((p, idx) => ({ p, idx }))
      .filter((x) => x.p.alive);

    if (alive.length <= 1 || this._tick >= MATCH_TICKS) {
      const placing = this.players
        .map((p, idx) => ({ p, idx }))
        .sort((a, b) => {
          if (a.p.alive !== b.p.alive) return a.p.alive ? -1 : 1;
          if (a.p.alive && b.p.alive) {
            if (b.p.points !== a.p.points) return b.p.points - a.p.points;
            return b.p.stats.value_destroyed - a.p.stats.value_destroyed;
          }
          return (b.p.stats.out_tick ?? 0) - (a.p.stats.out_tick ?? 0);
        })
        .map((x) => x.idx);

      this._result = {
        end_tick: this._tick,
        winner: placing[0] ?? 0,
        how: alive.length <= 1 ? 'knockout' : 'points',
        placing,
        stats: this.players.map((p) => ({ ...p.stats, points: p.points })),
      };
    }
  }

  private refreshPlayerAggregates(): void {
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      if (!p.alive) {
        p.steam_used = 0;
        p.army_value = 0;
        continue;
      }
      const boilers = this.buildings.filter((b) => b.owner === i && b.kind === 'boiler' && b.built >= 1).length;
      p.steam_cap = Math.min(60, 10 + boilers * 8);
      let used = 0;
      let val = 0;
      for (const u of this.units) {
        if (u.owner === i) {
          used += UNIT_DEFS[u.kind].steam;
          val += UNIT_DEFS[u.kind].value;
        }
      }
      p.steam_used = used;
      p.army_value = val;
    }
  }

  private clampMove(x: number, y: number, flying: boolean): Point {
    const r = Math.hypot(x, y);
    const maxR = this.mapData.world_radius - 1.5;
    if (r > maxR) {
      x = (x / r) * maxR;
      y = (y / r) * maxR;
    }
    if (!flying) {
      // Push gently outside walls/chasms
      for (const w of this.mapData.walls) {
        const vx = w.x2 - w.x1;
        const vy = w.y2 - w.y1;
        const len2 = vx * vx + vy * vy || 1;
        const t = Math.max(0, Math.min(1, ((x - w.x1) * vx + (y - w.y1) * vy) / len2));
        const cx = w.x1 + t * vx;
        const cy = w.y1 + t * vy;
        const dx = x - cx;
        const dy = y - cy;
        const d = Math.hypot(dx, dy);
        const minDist = w.r + 0.65;
        if (d < minDist && d > 0.0001) {
          x = cx + (dx / d) * minDist;
          y = cy + (dy / d) * minDist;
        }
      }
    }
    return { x, y };
  }

  render(): RenderState {
    return {
      tick: this._tick,
      units: this.units.map((u) => ({
        id: u.id,
        owner: u.owner,
        kind: u.kind,
        x: u.x,
        y: u.y,
        dir: u.dir,
        hp: u.hp,
        max_hp: u.max_hp,
        carrying: u.carrying,
      })),
      buildings: this.buildings.map((b) => ({
        id: b.id,
        owner: b.owner,
        kind: b.kind,
        x: b.x,
        y: b.y,
        hp: b.hp,
        max_hp: b.max_hp,
        built: b.built,
        queue: [...b.queue],
        seen_tick: b.seen_tick,
      })),
      shells: this.shells.map((s) => ({
        owner: s.owner,
        from: s.from,
        to: s.to,
        start_tick: s.start_tick,
        land_tick: s.land_tick,
      })),
      relays: this.relays.map((r) => ({ ...r })),
      ores: this.ores.map((o) => ({ ...o })),
      players: this.players.map((p) => ({
        alive: p.alive,
        points: p.points,
        brass: Math.round(p.brass),
        aether: Math.round(p.aether),
        steam_used: p.steam_used,
        steam_cap: p.steam_cap,
        army_value: p.army_value,
      })),
      fx: [...this.lastFx],
    };
  }

  free(): void {
    // Nothing to release in JS mock.
  }
}
