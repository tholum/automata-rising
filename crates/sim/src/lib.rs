//! Game simulation of AutomataRising. Deterministic: only + - * / sqrt and `libm` on floats, no hash maps, no clock.
//!
//! One `step`: orders -> units and buildings decide, all looking at the same positions -> movement -> relays ->
//! damage from everybody at once -> deaths, knockouts -> production -> sight. No seat gains from being processed first.
pub mod defs;
pub mod map;
mod orders;
mod state;
mod units;
mod view;

use ar_proto::*;
use defs::*;
use map::{hyp, mix, turn, unturn, Terrain, CELL, VR};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use state::*;
use std::sync::Arc;

pub type Pt = (f32, f32);

/// Transient effect of the last tick, turned into `Fx` when a viewer asks.
#[derive(Clone)]
enum Flash {
    Shot(Pt, Pt, u8, &'static str),
    Flame(Pt, Pt, u8),
    Boom(Pt, f32),
    Death(Pt, u8, &'static str),
    Out(u8, Option<u8>, Pt),
}

#[derive(Clone, Copy)]
struct Hit {
    target: u32,
    by: u8,
    dmg: f32,
}

/// Unit as others see it during a step.
#[derive(Clone, Copy, Default)]
struct Spot {
    x: f32,
    y: f32,
    r: f32,
    ix: u16,
    owner: u8,
    air: bool,
    tinker: bool,
    seen: u8,
    ghost: bool,
    moving: bool,
}

/// Work space and caches; all of it can be rebuilt from `State`.
#[derive(Clone, Default)]
struct Scratch {
    /// rows of visible cells per seat
    vis: Vec<Vec<u128>>,
    useen: Vec<u8>,
    bseen: Vec<u8>,
    hits: Vec<Hit>,
    vel: Vec<Pt>,
    push: Vec<Pt>,
    /// spatial hash of units, HC-tile cells
    head: Vec<u32>,
    spots: Vec<Spot>,
    owners: Vec<u8>,
    /// buildings close to each terrain cell
    bat: Vec<u32>,
    bix: Vec<u16>,
    bdirty: bool,
    paths: Vec<Vec<(u16, Arc<Vec<u8>>)>>,
    flash: Vec<Flash>,
    crew: Vec<u16>,
}
const HC: f32 = 3.;

#[derive(Clone)]
pub struct Sim {
    s: State,
    /// Kept out of the state and its hash: `result` may depend on fuel in a full tie.
    result: Option<MatchResult>,
    fuel: Vec<u64>,
    t: Arc<Terrain>,
    w: Scratch,
}

impl Serialize for Sim {
    fn serialize<S: Serializer>(&self, z: S) -> Result<S::Ok, S::Error> {
        (&self.s, &self.result, &self.fuel).serialize(z)
    }
}
impl<'de> Deserialize<'de> for Sim {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Sim, D::Error> {
        let (s, result, fuel) = <(State, Option<MatchResult>, Vec<u64>)>::deserialize(d)?;
        let t = Arc::new(Terrain::new(&s.cfg));
        let n = t.n;
        if s.players.len() != n
            || fuel.len() != n
            || s.ores.len() != t.ores.len()
            || s.relays.len() != t.relays.len()
        {
            return Err(serde::de::Error::custom("snapshot does not fit its config"));
        }
        let mut sim = Sim {
            s,
            result,
            fuel,
            t,
            w: Scratch::default(),
        };
        sim.w.bdirty = true;
        sim.look();
        Ok(sim)
    }
}

pub(crate) fn uname(k: UnitKind) -> &'static str {
    match k {
        UnitKind::Tinker => "tinker",
        UnitKind::Rifleman => "rifleman",
        UnitKind::Furnace => "furnace",
        UnitKind::Tank => "tank",
        UnitKind::Walker => "walker",
        UnitKind::Gyro => "gyro",
    }
}
pub(crate) fn bname(k: BuildingKind) -> &'static str {
    match k {
        BuildingKind::Citadel => "citadel",
        BuildingKind::Boiler => "boiler",
        BuildingKind::Pump => "pump",
        BuildingKind::Barracks => "barracks",
        BuildingKind::Works => "works",
        BuildingKind::Skydock => "skydock",
        BuildingKind::Tower => "tower",
    }
}

impl Sim {
    pub fn new(cfg: &MatchConfig) -> Sim {
        let mut cfg = cfg.clone();
        cfg.players = cfg.players.clamp(2, MAX_PLAYERS);
        let t = Arc::new(Terrain::new(&cfg));
        let n = t.n;
        let players = (0..n)
            .map(|_| Player {
                alive: true,
                resign: false,
                brass: START_BRASS,
                aether: 0.,
                points10: 0,
                steam_used: 0,
                steam_cap: STEAM_BASE,
                ids: vec![],
                memory: vec![],
                ore_seen: t.ores.iter().map(|o| o.2).collect(),
                events: vec![],
                citadel_dmg: vec![[0.; 8]; CREDIT_SECS],
                fields: vec![],
                field_tick: 0,
                value_destroyed: 0.,
                value_lost: 0.,
                mined: 0.,
                units_made: 0,
                knockouts: 0,
                out_tick: None,
            })
            .collect();
        let s = State {
            tick: 0,
            next_id: 1,
            units: vec![],
            buildings: vec![],
            shells: vec![],
            ores: t.ores.iter().map(|o| o.2).collect(),
            relays: vec![Relay::default(); t.relays.len()],
            players,
            cfg,
        };
        let mut sim = Sim {
            s,
            result: None,
            fuel: vec![0; n],
            t,
            w: Scratch::default(),
        };
        for seat in 0..n as u8 {
            let p = sim.base(seat);
            sim.add_building(seat, BuildingKind::Citadel, p, true);
        }
        for i in 0..START_TINKERS {
            for seat in 0..n as u8 {
                let p = sim.to_world(seat, ((i as f32 - 2.) * 1.1, -sim.t.base_radius - 3.6));
                sim.add_unit(seat, UnitKind::Tinker, p);
            }
        }
        // Citadels are common knowledge
        for seat in 0..n {
            for b in sim.s.buildings.clone() {
                if b.owner != seat as u8 {
                    sim.s.players[seat].memory.push(Memory {
                        id: b.id,
                        pid: 0,
                        owner: b.owner,
                        kind: b.kind,
                        x: b.x,
                        y: b.y,
                        hp: b.hp,
                        built: 1.,
                        seen: 0,
                    })
                }
            }
        }
        for rel in 1..n {
            for seat in 0..n {
                let o = sim.seat_of(seat as u8, rel as u8);
                sim.name_building(seat, o as usize);
            }
        }
        for seat in 0..n {
            for k in 0..n - 1 {
                let id = sim.s.players[seat].memory[k].id;
                let b = sim.bix(id).unwrap();
                sim.s.players[seat].memory[k].pid = sim.s.buildings[b].pid[seat];
            }
        }
        for i in 0..sim.s.units.len() {
            sim.start_mining(i);
        }
        sim.count_steam();
        sim.look();
        sim
    }

    pub fn tick(&self) -> u32 {
        self.s.tick
    }
    pub fn config(&self) -> &MatchConfig {
        &self.s.cfg
    }
    pub fn result(&self) -> Option<MatchResult> {
        self.result.clone().map(|mut r| {
            for (s, f) in r.stats.iter_mut().zip(&self.fuel) {
                s.fuel = *f
            }
            r
        })
    }
    /// Total fuel used so far per seat. Only for the last tie-break and the statistics; not part of `hash`.
    pub fn set_fuel(&mut self, totals: &[u64]) {
        for (a, b) in self.fuel.iter_mut().zip(totals) {
            *a = *b
        }
    }
    /// Takes effect in the next `step`. Replays need `Order::Resign` in the frame instead.
    pub fn resign(&mut self, seat: u8) {
        if let Some(p) = self.s.players.get_mut(seat as usize) {
            p.resign = true
        }
    }

    pub fn hash(&self) -> u64 {
        let v = postcard::to_allocvec(&self.s).expect("state serialises");
        let mut h = 0x9E37_79B9_7F4A_7C15u64 ^ v.len() as u64;
        for c in v.chunks(8) {
            let mut b = [0u8; 8];
            b[..c.len()].copy_from_slice(c);
            h = mix(h ^ u64::from_le_bytes(b)).wrapping_add(0x1234_5678_9ABC_DEF1)
        }
        h
    }

    // ---- frames and ids ----
    fn rot(&self, seat: u8) -> Pt {
        self.t.rot[self.t.sector[seat as usize] as usize]
    }
    fn to_world(&self, seat: u8, p: Pt) -> Pt {
        turn(self.rot(seat), p)
    }
    fn to_own(&self, seat: u8, p: Pt) -> Pt {
        unturn(self.rot(seat), p)
    }
    fn base(&self, seat: u8) -> Pt {
        self.to_world(seat, (0., -self.t.base_radius))
    }
    /// how `seat` numbers `other`: 0 = itself, then clockwise
    fn rel(&self, seat: u8, other: u8) -> u8 {
        let n = self.t.n as u8;
        (self.t.sector[other as usize] + n - self.t.sector[seat as usize]) % n
    }
    fn seat_of(&self, seat: u8, rel: u8) -> u8 {
        (0..self.t.n as u8)
            .find(|&o| self.rel(seat, o) == rel)
            .unwrap_or(seat)
    }
    fn uix(&self, id: u32) -> Option<usize> {
        self.s.units.binary_search_by_key(&id, |u| u.id).ok()
    }
    fn bix(&self, id: u32) -> Option<usize> {
        self.s.buildings.binary_search_by_key(&id, |b| b.id).ok()
    }
    fn new_id(&mut self) -> u32 {
        self.s.next_id += 1;
        self.s.next_id - 1
    }
    fn name_unit(&mut self, seat: usize, i: usize) {
        let p = &mut self.s.players[seat];
        let u = &mut self.s.units[i];
        if u.pid[seat] == 0 {
            p.ids.push(u.id);
            u.pid[seat] = p.ids.len() as u32
        }
    }
    fn name_building(&mut self, seat: usize, i: usize) {
        let p = &mut self.s.players[seat];
        let b = &mut self.s.buildings[i];
        if b.pid[seat] == 0 {
            p.ids.push(b.id);
            b.pid[seat] = p.ids.len() as u32
        }
    }
    /// Spreads periodic work over ticks without favouring early ids.
    fn turn_of(&self, id: u32, every: u32) -> bool {
        (self.s.tick + (mix(self.s.cfg.seed ^ id as u64) >> 40) as u32) % every == 0
    }

    fn add_unit(&mut self, seat: u8, kind: UnitKind, p: Pt) -> usize {
        let id = self.new_id();
        let d = self.rot(seat);
        self.s.units.push(Unit {
            id,
            owner: seat,
            kind,
            x: p.0,
            y: p.1,
            dx: -d.1,
            dy: d.0,
            hp: unit(kind).hp,
            cd: 0,
            job: Job::Idle,
            target: 0,
            carry: 0.,
            dig: 0.,
            wx: 0.,
            wy: 0.,
            gx: 0.,
            gy: 0.,
            way: false,
            stuck: 0,
            ax: p.0,
            ay: p.1,
            hit: 0,
            pid: [0; 8],
        });
        let i = self.s.units.len() - 1;
        self.name_unit(seat as usize, i);
        i
    }
    fn add_building(&mut self, seat: u8, kind: BuildingKind, p: Pt, done: bool) -> usize {
        let id = self.new_id();
        let d = building(kind);
        self.s.buildings.push(Building {
            id,
            owner: seat,
            kind,
            x: p.0,
            y: p.1,
            hp: if done { d.hp } else { d.hp * 0.1 },
            built: if done { 1. } else { 0. },
            queue: vec![],
            prog: 0.,
            cd: 0,
            target: 0,
            rally: None,
            hit: 0,
            pid: [0; 8],
        });
        let i = self.s.buildings.len() - 1;
        self.name_building(seat as usize, i);
        self.w.bdirty = true;
        i
    }

    // ---- one tick ----
    pub fn step(&mut self, orders: &[SeatOrder]) {
        if self.result.is_some() {
            return;
        }
        self.w.flash.clear();
        for p in &mut self.s.players {
            p.events.clear()
        }
        self.take_orders(orders);
        self.index_units();
        self.index_buildings();
        self.w.hits.clear();
        self.count_crews();
        self.units_act();
        self.guns_act();
        self.move_units();
        self.shells_land();
        self.relays();
        self.produce();
        self.damage();
        self.s.tick += 1;
        self.count_steam();
        self.look();
        self.remember();
        self.finish();
    }

    fn index_units(&mut self) {
        let w = (self.t.w as f32 * CELL / HC) as usize + 1;
        let o = self.t.w as f32;
        let (s, sc) = (&self.s, &mut self.w);
        sc.head.clear();
        sc.head.resize(w * w + 1, 0);
        sc.owners.clear();
        sc.owners.resize(w * w, 0);
        let cell = |x: f32, y: f32| {
            (((y + o) / HC) as usize).min(w - 1) * w + (((x + o) / HC) as usize).min(w - 1)
        };
        for u in &s.units {
            let c = cell(u.x, u.y);
            sc.head[c + 1] += 1;
            sc.owners[c] |= 1 << u.owner
        }
        for c in 0..w * w {
            sc.head[c + 1] += sc.head[c]
        }
        sc.spots.clear();
        sc.spots.resize(s.units.len(), Spot::default());
        let mut at: Vec<u32> = sc.head.clone();
        for (i, u) in s.units.iter().enumerate() {
            let d = unit(u.kind);
            let c = cell(u.x, u.y);
            sc.spots[at[c] as usize] = Spot {
                x: u.x,
                y: u.y,
                r: d.r,
                ix: i as u16,
                owner: u.owner,
                air: d.air,
                tinker: u.kind == UnitKind::Tinker,
                seen: sc.useen.get(i).copied().unwrap_or(1 << u.owner),
                ghost: matches!(u.job, Job::Mine { .. }),
                moving: false,
            };
            at[c] += 1;
        }
    }
    /// Visits the hash cells around a point as slices.
    fn around(&self, x: f32, y: f32, rad: f32, skip: u8, mut f: impl FnMut(&Spot)) {
        let w = (self.t.w as f32 * CELL / HC) as usize + 1;
        let o = self.t.w as f32;
        let lo = |v: f32| (((v - rad + o) / HC) as i32).max(0) as usize;
        let hi = |v: f32| (((v + rad + o) / HC) as usize).min(w - 1);
        for cy in lo(y)..=hi(y) {
            for cx in lo(x)..=hi(x) {
                let c = cy * w + cx;
                if self.w.owners[c] & !skip == 0 {
                    continue;
                }
                for s in &self.w.spots[self.w.head[c] as usize..self.w.head[c + 1] as usize] {
                    f(s)
                }
            }
        }
    }

    fn index_buildings(&mut self) {
        if !self.w.bdirty {
            return;
        }
        self.w.bdirty = false;
        let t = &self.t;
        let mut pairs: Vec<(u32, u16)> = vec![];
        for (i, b) in self.s.buildings.iter().enumerate() {
            let k = (building(b.kind).r + 3.) as i32 / 2 + 1;
            let c = t.cell(b.x, b.y);
            for dy in -k..=k {
                for dx in -k..=k {
                    if let Some(m) = t.step_cell(c, (dx, dy)) {
                        pairs.push((m as u32, i as u16))
                    }
                }
            }
        }
        pairs.sort_unstable();
        self.w.bat.clear();
        self.w.bat.resize(t.w * t.w + 1, 0);
        for p in &pairs {
            self.w.bat[p.0 as usize + 1] += 1
        }
        for c in 0..t.w * t.w {
            self.w.bat[c + 1] += self.w.bat[c]
        }
        self.w.bix = pairs.into_iter().map(|p| p.1).collect();
    }
    fn buildings_near(&self, c: usize) -> &[u16] {
        &self.w.bix[self.w.bat[c] as usize..self.w.bat[c + 1] as usize]
    }

    fn shells_land(&mut self) {
        let now = self.s.tick + 1;
        if !self.s.shells.iter().any(|s| s.land <= now) {
            return;
        }
        let shells = std::mem::take(&mut self.s.shells);
        for sh in shells {
            if sh.land > now {
                self.s.shells.push(sh);
                continue;
            }
            let d = unit(sh.kind);
            self.w.flash.push(Flash::Boom(sh.to, d.splash));
            self.splash(sh.owner, sh.to, d.splash, d.dmg, d.vs_b);
        }
    }
    /// Centre of a unit inside the radius counts, for buildings their edge. Full damage in the inner 40 %.
    fn splash(&mut self, by: u8, at: Pt, r: f32, dmg: f32, vs_b: f32) {
        for u in &self.s.units {
            if u.owner == by || unit(u.kind).air {
                continue;
            }
            let (dx, dy) = (u.x - at.0, u.y - at.1);
            let q = dx * dx + dy * dy;
            if q < r * r {
                let k = if q < r * r * 0.16 { 1. } else { 0.55 };
                self.w.hits.push(Hit {
                    target: u.id,
                    by,
                    dmg: dmg * k,
                })
            }
        }
        for b in &self.s.buildings {
            if b.owner == by {
                continue;
            }
            let d = hyp(b.x - at.0, b.y - at.1) - building(b.kind).r;
            if d < r {
                let k = if d < r * 0.4 { 1. } else { 0.55 };
                self.w.hits.push(Hit {
                    target: b.id,
                    by,
                    dmg: dmg * k * vs_b,
                })
            }
        }
    }

    fn relays(&mut self) {
        let n = self.s.relays.len();
        let mut here = vec![0u8; n];
        for u in &self.s.units {
            if u.kind == UnitKind::Tinker || unit(u.kind).air {
                continue;
            }
            for (k, r) in self.t.relays.iter().enumerate() {
                let (dx, dy) = (u.x - r.0, u.y - r.1);
                if dx * dx + dy * dy < RELAY_R * RELAY_R {
                    here[k] |= 1 << u.owner
                }
            }
        }
        for k in 0..n {
            let r = &mut self.s.relays[k];
            if here[k].count_ones() == 1 {
                let who = here[k].trailing_zeros() as u8;
                if r.owner == Some(who) {
                    r.taking = None;
                    r.progress = 0.
                } else {
                    if r.taking != Some(who) {
                        r.taking = Some(who);
                        r.progress = 0.
                    }
                    r.progress += 1. / CAPTURE_TICKS;
                    if r.progress > 0.999 {
                        r.owner = Some(who);
                        r.taking = None;
                        r.progress = 0.;
                        for s in 0..self.t.n as u8 {
                            let e = Ev::RelayTaken {
                                relay: self.own_relay(s, k),
                                owner: self.rel(s, who),
                            };
                            self.s.players[s as usize].events.push(e)
                        }
                    }
                }
            } else if here[k] == 0 && r.taking.is_some() {
                r.progress -= 1. / CAPTURE_TICKS;
                if r.progress <= 0. {
                    r.progress = 0.;
                    r.taking = None
                }
            }
            if self.s.tick >= POINTS_FROM {
                if let Some(o) = self.s.relays[k].owner {
                    self.s.players[o as usize].points10 += if k == 0 { 2 } else { 1 }
                }
            }
        }
    }
    /// Relay numbers are counted clockwise from the seat's own sector, like opponents.
    fn own_relay(&self, seat: u8, k: usize) -> u8 {
        if k == 0 {
            0
        } else {
            let n = self.t.n;
            (1 + (k - 1 + n - self.t.sector[seat as usize] as usize) % n) as u8
        }
    }

    fn count_steam(&mut self) {
        for p in &mut self.s.players {
            p.steam_used = 0;
            p.steam_cap = STEAM_BASE
        }
        for u in &self.s.units {
            self.s.players[u.owner as usize].steam_used += unit(u.kind).steam
        }
        for b in &self.s.buildings {
            let p = &mut self.s.players[b.owner as usize];
            if b.kind == BuildingKind::Boiler && b.built >= 1. {
                p.steam_cap = (p.steam_cap + STEAM_BOILER).min(STEAM_MAX)
            }
            if b.prog > 0. {
                if let Some(k) = b.queue.first() {
                    p.steam_used += unit(*k).steam
                }
            }
        }
    }

    fn produce(&mut self) {
        for i in 0..self.s.buildings.len() {
            let b = &mut self.s.buildings[i];
            if b.built < 1. {
                continue;
            }
            let (seat, kind) = (b.owner, b.kind);
            if kind == BuildingKind::Pump {
                self.s.players[seat as usize].aether += PUMP_RATE / TPS as f32;
                continue;
            }
            let Some(&k) = b.queue.first() else { continue };
            let d = unit(k);
            let p = &mut self.s.players[seat as usize];
            if b.prog == 0. {
                if p.steam_used + d.steam > p.steam_cap {
                    continue;
                }
                p.steam_used += d.steam
            }
            b.prog += 1.;
            if b.prog < d.time * TPS as f32 {
                continue;
            }
            b.prog = 0.;
            b.queue.remove(0);
            p.units_made += 1;
            let at = (b.x, b.y);
            let rally = b.rally;
            // leave on the side facing the rally point, by default towards the centre
            let c = rally.unwrap_or((0., 0.));
            let (dx, dy) = (c.0 - at.0, c.1 - at.1);
            let l = hyp(dx, dy).max(0.01);
            let out = building(kind).r + d.r + 0.2;
            let pos = if l > 0.1 {
                (at.0 + dx / l * out, at.1 + dy / l * out)
            } else {
                (at.0 + out, at.1)
            };
            let u = self.add_unit(seat, k, pos);
            self.w.vel.push((0., 0.));
            let pid = self.s.units[u].pid[seat as usize];
            self.s.players[seat as usize]
                .events
                .push(Ev::UnitReady { id: pid, kind: k });
            match rally {
                Some(g) => {
                    let cell = self.t.open[self.t.cell(g.0, g.1)];
                    self.s.units[u].job = if k == UnitKind::Tinker {
                        Job::Move {
                            x: g.0,
                            y: g.1,
                            cell,
                        }
                    } else {
                        Job::Attack {
                            x: g.0,
                            y: g.1,
                            cell,
                        }
                    }
                }
                None if k == UnitKind::Tinker => self.start_mining(u),
                None => {
                    let g = (at.0 + dx / l * (out + 3.), at.1 + dy / l * (out + 3.));
                    let cell = self.t.open[self.t.cell(g.0, g.1)];
                    self.s.units[u].job = Job::Attack {
                        x: g.0,
                        y: g.1,
                        cell,
                    }
                }
            }
        }
    }

    fn damage(&mut self) {
        let tick = self.s.tick;
        let mut hits = std::mem::take(&mut self.w.hits);
        hits.sort_by_key(|h| h.target);
        let sec = (tick / TPS) as usize % CREDIT_SECS;
        if tick % TPS == 0 {
            for p in &mut self.s.players {
                p.citadel_dmg[sec] = [0.; 8]
            }
        }
        let (mut dead_u, mut dead_b, mut out) = (vec![], vec![], vec![]);
        let mut i = 0;
        while i < hits.len() {
            let id = hits[i].target;
            let mut by = [0f32; 8];
            let (ui, bi) = (self.uix(id), self.bix(id));
            let armor = match (ui, bi) {
                (Some(u), _) => unit(self.s.units[u].kind).armor,
                (_, Some(b)) => building(self.s.buildings[b].kind).armor,
                _ => 0.,
            };
            let mult = if bi.is_some() && tick >= DOUBLE_FROM {
                2.
            } else {
                1.
            };
            while i < hits.len() && hits[i].target == id {
                by[hits[i].by as usize] += after_armor(hits[i].dmg, armor) * mult;
                i += 1
            }
            let sum: f32 = by.iter().sum();
            let (owner, pid, last, x, y, left) = if let Some(u) = ui {
                let u = &mut self.s.units[u];
                u.hp -= sum;
                let l = u.hit;
                u.hit = tick + 1;
                (u.owner, u.pid, l, u.x, u.y, u.hp)
            } else if let Some(b) = bi {
                let b = &mut self.s.buildings[b];
                b.hp -= sum;
                let l = b.hit;
                b.hit = tick + 1;
                (b.owner, b.pid, l, b.x, b.y, b.hp)
            } else {
                continue;
            };
            if last == 0 || tick + 1 - last > 2 * TPS {
                let p = self.to_own(owner, (x, y));
                self.s.players[owner as usize].events.push(Ev::UnderAttack {
                    id: pid[owner as usize],
                    x: p.0,
                    y: p.1,
                })
            }
            if let Some(b) = bi {
                if self.s.buildings[b].kind == BuildingKind::Citadel {
                    for (a, v) in self.s.players[owner as usize].citadel_dmg[sec]
                        .iter_mut()
                        .zip(&by)
                    {
                        *a += v
                    }
                }
            }
            if left > 0. {
                continue;
            }
            // the kill counts for whoever did most of the final damage
            let mut k = 0;
            for s in 1..8 {
                if by[s] > by[k] {
                    k = s
                }
            }
            if let Some(u) = ui {
                dead_u.push(u);
                let d = unit(self.s.units[u].kind);
                self.s.players[k].value_destroyed += d.brass + d.aether
            }
            if let Some(b) = bi {
                dead_b.push(b);
                let d = building(self.s.buildings[b].kind);
                self.s.players[k].value_destroyed += d.brass + d.aether;
                if self.s.buildings[b].kind == BuildingKind::Citadel {
                    out.push(owner)
                }
            }
        }
        self.w.hits = hits;
        for &u in &dead_u {
            self.unit_dies(u)
        }
        for &b in &dead_b {
            self.building_dies(b)
        }
        for s in 0..self.t.n {
            if self.s.players[s].resign && self.s.players[s].alive && !out.contains(&(s as u8)) {
                out.push(s as u8)
            }
        }
        out.sort_unstable();
        for &s in &out {
            self.knock_out(s)
        }
        if !dead_u.is_empty() || !out.is_empty() {
            self.s.units.retain(|u| u.hp > 0.)
        }
        if !dead_b.is_empty() || !out.is_empty() {
            self.s.buildings.retain(|b| b.hp > 0.);
            self.w.bdirty = true
        }
    }
    fn unit_dies(&mut self, i: usize) {
        let u = self.s.units[i].clone();
        let d = unit(u.kind);
        self.w
            .flash
            .push(Flash::Death((u.x, u.y), u.owner, uname(u.kind)));
        let p = self.to_own(u.owner, (u.x, u.y));
        let pl = &mut self.s.players[u.owner as usize];
        if let Job::Build { kind, .. } = u.job {
            let b = building(kind);
            pl.brass += b.brass;
            pl.aether += b.aether
        }
        pl.value_lost += d.brass + d.aether;
        pl.events.push(Ev::UnitLost {
            id: u.pid[u.owner as usize],
            kind: u.kind,
            x: p.0,
            y: p.1,
        });
    }
    fn building_dies(&mut self, i: usize) {
        let b = self.s.buildings[i].clone();
        let d = building(b.kind);
        self.w
            .flash
            .push(Flash::Death((b.x, b.y), b.owner, bname(b.kind)));
        let pl = &mut self.s.players[b.owner as usize];
        for q in &b.queue {
            let u = unit(*q);
            pl.brass += u.brass;
            pl.aether += u.aether
        }
        pl.value_lost += d.brass + d.aether;
        pl.events.push(Ev::BuildingLost {
            id: b.pid[b.owner as usize],
            kind: b.kind,
        });
    }
    fn knock_out(&mut self, seat: u8) {
        let s = seat as usize;
        let mut by = [0f32; 8];
        for row in &self.s.players[s].citadel_dmg {
            for k in 0..8 {
                by[k] += row[k]
            }
        }
        let mut k = 0;
        for j in 1..8 {
            if by[j] > by[k] {
                k = j
            }
        }
        let by = (by[k] > 0.).then_some(k as u8);
        if let Some(k) = by {
            let p = &mut self.s.players[k as usize];
            p.points10 += KNOCKOUT_POINTS * 10;
            p.knockouts += 1
        }
        let at = self.base(seat);
        self.w.flash.push(Flash::Out(seat, by, at));
        let p = &mut self.s.players[s];
        p.alive = false;
        p.resign = false;
        p.out_tick = Some(self.s.tick + 1);
        p.fields.clear();
        for u in &mut self.s.units {
            if u.owner == seat {
                u.hp = 0.
            }
        }
        for b in &mut self.s.buildings {
            if b.owner == seat {
                b.hp = 0.
            }
        }
        self.s.shells.retain(|x| x.owner != seat);
        for r in &mut self.s.relays {
            if r.owner == Some(seat) {
                r.owner = None
            }
            if r.taking == Some(seat) {
                r.taking = None;
                r.progress = 0.
            }
        }
        for v in 0..self.t.n as u8 {
            let e = Ev::KnockedOut {
                player: self.rel(v, seat),
                by: by.map(|k| self.rel(v, k)),
            };
            let p = &mut self.s.players[v as usize];
            p.memory.retain(|m| m.owner != seat);
            p.events.push(e);
        }
    }

    /// Recomputes who sees what from the positions alone.
    fn look(&mut self) {
        let w = self.t.w;
        let (s, sc, t) = (&self.s, &mut self.w, &self.t);
        sc.vis.resize(t.n, vec![]);
        for v in &mut sc.vis {
            v.clear();
            v.resize(w, 0)
        }
        let mut stamp = |seat: u8, x: f32, y: f32, r: f32, air: bool| {
            let c = t.cell(x, y);
            let (cx, cy) = (c % w, c / w);
            let rows = &mut sc.vis[seat as usize];
            for (j, bits) in t.sight(c, r, air).into_iter().enumerate() {
                let y = (cy + j) as i32 - VR as i32;
                if y < 0 || y >= w as i32 {
                    continue;
                }
                let b = bits as u128;
                rows[y as usize] |= if cx >= VR {
                    b << (cx - VR)
                } else {
                    b >> (VR - cx)
                };
            }
        };
        for u in &s.units {
            let d = unit(u.kind);
            stamp(u.owner, u.x, u.y, d.sight, d.air)
        }
        // buildings look out from above
        for b in &s.buildings {
            let d = building(b.kind);
            stamp(
                b.owner,
                b.x,
                b.y,
                if b.built < 1. { 4. } else { d.sight },
                true,
            )
        }
        let sees = |x: f32, y: f32| {
            let c = t.cell(x, y);
            let mut m = 0u8;
            for (k, v) in sc.vis.iter().enumerate() {
                m |= ((v[c / w] >> (c % w)) as u8 & 1) << k
            }
            m
        };
        sc.useen.clear();
        sc.useen
            .extend(s.units.iter().map(|u| sees(u.x, u.y) | 1 << u.owner));
        sc.bseen.clear();
        sc.bseen.extend(s.buildings.iter().map(|b| {
            let r = building(b.kind).r * 0.7;
            sees(b.x, b.y)
                | sees(b.x + r, b.y + r)
                | sees(b.x - r, b.y + r)
                | sees(b.x + r, b.y - r)
                | sees(b.x - r, b.y - r)
                | 1 << b.owner
        }));
    }
    fn sees(&self, seat: usize, x: f32, y: f32) -> bool {
        let c = self.t.cell(x, y);
        self.w.vis[seat][c / self.t.w] >> (c % self.t.w) & 1 == 1
    }

    /// Private ids for what came into view, and what each seat remembers.
    fn remember(&mut self) {
        let tick = self.s.tick;
        for seat in 0..self.t.n {
            if !self.s.players[seat].alive {
                continue;
            }
            let bit = 1u8 << seat;
            let mut new: Vec<(f32, bool, usize)> = vec![];
            let base = self.base(seat as u8);
            for (i, u) in self.s.units.iter().enumerate() {
                if u.pid[seat] == 0 && self.w.useen[i] & bit != 0 {
                    new.push((hyp(u.x - base.0, u.y - base.1), true, i))
                }
            }
            for (i, b) in self.s.buildings.iter().enumerate() {
                if b.pid[seat] == 0 && self.w.bseen[i] & bit != 0 {
                    new.push((hyp(b.x - base.0, b.y - base.1), false, i))
                }
            }
            // numbered by distance, so that the order says nothing about age
            new.sort_by(|a, b| a.0.total_cmp(&b.0));
            for (_, u, i) in new {
                if u {
                    self.name_unit(seat, i)
                } else {
                    self.name_building(seat, i)
                }
            }
            let mut mem = std::mem::take(&mut self.s.players[seat].memory);
            mem.retain(|m| self.bix(m.id).is_some() || !self.sees(seat, m.x, m.y));
            for (i, b) in self.s.buildings.iter().enumerate() {
                if b.owner as usize == seat || self.w.bseen[i] & bit == 0 {
                    continue;
                }
                let m = Memory {
                    id: b.id,
                    pid: b.pid[seat],
                    owner: b.owner,
                    kind: b.kind,
                    x: b.x,
                    y: b.y,
                    hp: b.hp,
                    built: b.built,
                    seen: tick,
                };
                match mem.iter_mut().find(|m| m.id == b.id) {
                    Some(o) => *o = m,
                    None => mem.push(m),
                }
            }
            self.s.players[seat].memory = mem;
            for k in 0..self.t.ores.len() {
                let o = self.t.ores[k];
                if self.sees(seat, o.0, o.1) {
                    self.s.players[seat].ore_seen[k] = self.s.ores[k]
                }
            }
        }
    }

    fn finish(&mut self) {
        let alive = self.s.players.iter().filter(|p| p.alive).count();
        if alive > 1 && self.s.tick < MATCH_TICKS {
            return;
        }
        let coin = |s: u8| mix(self.s.cfg.seed ^ 0xC01 ^ (s as u64) << 32);
        let p = |s: u8| &self.s.players[s as usize];
        let mut placing: Vec<u8> = (0..self.t.n as u8).collect();
        placing.sort_by(|&a, &b| {
            let (x, y) = (p(a), p(b));
            y.out_tick
                .unwrap_or(u32::MAX)
                .cmp(&x.out_tick.unwrap_or(u32::MAX))
                .then((y.points10 / 10).cmp(&(x.points10 / 10)))
                .then((y.value_destroyed as u32).cmp(&(x.value_destroyed as u32)))
                .then((y.mined as u32).cmp(&(x.mined as u32)))
                .then(self.fuel[a as usize].cmp(&self.fuel[b as usize]))
                .then(coin(a).cmp(&coin(b)))
        });
        let (a, b) = (p(placing[0]), p(placing[1]));
        let how = if alive == 1 {
            WinKind::Knockout
        } else if a.out_tick == b.out_tick && a.points10 / 10 == b.points10 / 10 {
            WinKind::Tiebreak
        } else {
            WinKind::Points
        };
        let stats = self
            .s
            .players
            .iter()
            .map(|p| SeatStats {
                points: p.points10 / 10,
                knockouts: p.knockouts,
                out_tick: p.out_tick,
                value_destroyed: p.value_destroyed as u32,
                value_lost: p.value_lost as u32,
                brass_mined: p.mined as u32,
                units_made: p.units_made,
                fuel: 0,
            })
            .collect();
        self.result = Some(MatchResult {
            end_tick: self.s.tick,
            winner: placing[0],
            how,
            placing,
            stats,
        });
    }
}
