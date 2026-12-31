//! What seats and viewers get to see.
use crate::*;

impl Sim {
    /// Fogged, in the seat's own frame, with its private ids.
    pub fn view(&self, seat: u8) -> View {
        if seat as usize >= self.t.n {
            return View::default();
        }
        let s = seat as usize;
        let n = self.t.n;
        let me = &self.s.players[s];
        let bit = 1u8 << seat;
        let own = |x: f32, y: f32| self.to_own(seat, (x, y));
        let players = (0..n as u8)
            .map(|r| {
                let o = self.seat_of(seat, r);
                let p = &self.s.players[o as usize];
                let b = self.to_own(seat, self.base(o));
                PlayerView {
                    alive: p.alive,
                    points: p.points10 / 10,
                    base_x: b.0,
                    base_y: b.1,
                }
            })
            .collect();
        let (mut units, mut enemy_units) = (vec![], vec![]);
        for (i, u) in self.s.units.iter().enumerate() {
            let mine = u.owner == seat;
            if !mine && self.w.useen[i] & bit == 0 {
                continue;
            }
            let (x, y) = own(u.x, u.y);
            let state = mine.then(|| {
                match u.job {
                    Job::Idle => "idle",
                    Job::Move { .. } => "move",
                    Job::Attack { .. } => "attack",
                    Job::Target { .. } => "target",
                    Job::Hold => "hold",
                    Job::Mine { .. } => "mine",
                    Job::Build { .. } => "build",
                    Job::Repair { .. } => "repair",
                }
                .to_string()
            });
            let v = UnitView {
                id: u.pid[s],
                owner: self.rel(seat, u.owner),
                kind: u.kind,
                x,
                y,
                hp: u.hp,
                max_hp: unit(u.kind).hp,
                state,
                cooldown: mine.then_some(u.cd),
            };
            if mine {
                units.push(v)
            } else {
                enemy_units.push(v)
            }
        }
        enemy_units.sort_by_key(|u| u.id);
        let buildings = self
            .s
            .buildings
            .iter()
            .filter(|b| b.owner == seat)
            .map(|b| self.building_view(b, own(b.x, b.y), b.pid[s], 0, true))
            .collect();
        let mut enemy_buildings: Vec<BuildingView> = me
            .memory
            .iter()
            .map(|m| {
                let (x, y) = own(m.x, m.y);
                BuildingView {
                    id: m.pid,
                    owner: self.rel(seat, m.owner),
                    kind: m.kind,
                    x,
                    y,
                    hp: m.hp,
                    max_hp: building(m.kind).hp,
                    built: m.built,
                    queue: vec![],
                    seen_tick: m.seen,
                }
            })
            .collect();
        enemy_buildings.sort_by_key(|b| b.id);
        let shells = self
            .s
            .shells
            .iter()
            .filter(|h| h.owner == seat || self.sees(s, h.to.0, h.to.1))
            .map(|h| {
                let (x, y) = own(h.to.0, h.to.1);
                let d = unit(h.kind);
                ShellView {
                    owner: self.rel(seat, h.owner),
                    x,
                    y,
                    land_tick: h.land,
                    radius: d.splash,
                    damage: d.dmg,
                }
            })
            .collect();
        let relays = (0..self.s.relays.len())
            .map(|k| {
                // own numbering: centre, then clockwise from the own sector
                let g = if k == 0 {
                    0
                } else {
                    1 + (k - 1 + self.t.sector[s] as usize) % n
                };
                let (r, p) = (&self.s.relays[g], self.t.relays[g]);
                let (x, y) = own(p.0, p.1);
                RelayView {
                    id: k as u8,
                    x,
                    y,
                    owner: r.owner.map(|o| self.rel(seat, o)),
                    capturing: r.taking.map(|o| self.rel(seat, o)),
                    progress: r.progress,
                    worth: if k == 0 { 2 } else { 1 },
                }
            })
            .collect();
        View {
            tick: self.s.tick,
            players,
            brass: me.brass,
            aether: me.aether,
            steam_used: me.steam_used,
            steam_cap: me.steam_cap,
            units,
            buildings,
            enemy_units,
            enemy_buildings,
            shells,
            relays,
            ores: self.own_ores(seat, |g| me.ore_seen[g]),
            events: me.events.iter().cloned().map(Into::into).collect(),
        }
    }
    fn building_view(&self, b: &Building, p: Pt, id: u32, owner: u8, queue: bool) -> BuildingView {
        BuildingView {
            id,
            owner,
            kind: b.kind,
            x: p.0,
            y: p.1,
            hp: b.hp,
            max_hp: building(b.kind).hp,
            built: b.built,
            queue: if queue { b.queue.clone() } else { vec![] },
            seen_tick: self.s.tick,
        }
    }
    /// Piles are numbered from the seat's own sector on, so an id means the same place for everybody.
    fn own_ores(&self, seat: u8, left: impl Fn(usize) -> f32) -> Vec<OreView> {
        let (n, all) = (self.t.n, self.t.ores.len());
        let per = all / n;
        (0..all)
            .filter_map(|k| {
                let g = (k / per + self.t.sector[seat as usize] as usize) % n * per + k % per;
                let amount = left(g);
                if amount <= 0. {
                    return None;
                }
                let p = self.to_own(seat, (self.t.ores[g].0, self.t.ores[g].1));
                Some(OreView {
                    id: k as u32,
                    x: p.0,
                    y: p.1,
                    amount,
                })
            })
            .collect()
    }
    pub fn map_info(&self, seat: u8) -> MapInfo {
        let t = &self.t;
        let seat = seat.min(t.n as u8 - 1);
        let sec = t.sector[seat as usize] as usize;
        let own = |p: Pt| self.to_own(seat, p);
        let pt = |p: Pt| {
            let q = own(p);
            Point { x: q.0, y: q.1 }
        };
        let turned = |k: usize, len: usize| {
            let per = len / t.n;
            (k / per + sec) % t.n * per + k % per
        };
        MapInfo {
            map: self.s.cfg.map,
            players: t.n as u8,
            base_radius: t.base_radius,
            world_radius: t.world_radius,
            walls: (0..t.walls.len())
                .map(|k| {
                    let w = &t.walls[turned(k, t.walls.len())];
                    let (a, b) = (own((w.x1, w.y1)), own((w.x2, w.y2)));
                    Wall {
                        x1: a.0,
                        y1: a.1,
                        x2: b.0,
                        y2: b.1,
                        ..*w
                    }
                })
                .collect(),
            ores: self.own_ores(seat, |g| t.ores[g].2),
            vents: (0..t.vents.len())
                .map(|k| pt(t.vents[turned(k, t.vents.len())]))
                .collect(),
            relays: std::iter::once(pt(t.relays[0]))
                .chain((0..t.n).map(|k| pt(t.relays[1 + (k + sec) % t.n])))
                .collect(),
        }
    }
    /// The map in the frame `render` uses. Ore and relay ids match `render`.
    pub fn world_map(&self) -> MapInfo {
        let t = &self.t;
        let pt = |p: &Pt| Point { x: p.0, y: p.1 };
        MapInfo {
            map: self.s.cfg.map,
            players: t.n as u8,
            base_radius: t.base_radius,
            world_radius: t.world_radius,
            walls: t.walls.clone(),
            ores: t
                .ores
                .iter()
                .enumerate()
                .map(|(i, o)| OreView {
                    id: i as u32,
                    x: o.0,
                    y: o.1,
                    amount: o.2,
                })
                .collect(),
            vents: t.vents.iter().map(pt).collect(),
            relays: t.relays.iter().map(pt).collect(),
        }
    }
    /// World position of every seat's Citadel.
    pub fn bases(&self) -> Vec<Point> {
        (0..self.t.n as u8)
            .map(|s| {
                let p = self.base(s);
                Point { x: p.0, y: p.1 }
            })
            .collect()
    }

    pub fn render(&self) -> RenderState {
        let s = &self.s;
        let pt = |p: Pt| Point { x: p.0, y: p.1 };
        let mut army = vec![0f32; self.t.n];
        for u in &s.units {
            if u.kind != UnitKind::Tinker {
                let d = unit(u.kind);
                army[u.owner as usize] += d.brass + d.aether
            }
        }
        RenderState {
            tick: s.tick,
            units: s
                .units
                .iter()
                .map(|u| RenderUnit {
                    id: u.id,
                    owner: u.owner,
                    kind: u.kind,
                    x: u.x,
                    y: u.y,
                    dir: libm::atan2f(u.dy, u.dx),
                    hp: u.hp,
                    max_hp: unit(u.kind).hp,
                    carrying: u.carry > 0.,
                })
                .collect(),
            buildings: s
                .buildings
                .iter()
                .map(|b| self.building_view(b, (b.x, b.y), b.id, b.owner, true))
                .collect(),
            shells: s
                .shells
                .iter()
                .map(|h| RenderShell {
                    owner: h.owner,
                    from: pt(h.from),
                    to: pt(h.to),
                    start_tick: h.start,
                    land_tick: h.land,
                })
                .collect(),
            relays: s
                .relays
                .iter()
                .enumerate()
                .map(|(k, r)| RelayView {
                    id: k as u8,
                    x: self.t.relays[k].0,
                    y: self.t.relays[k].1,
                    owner: r.owner,
                    capturing: r.taking,
                    progress: r.progress,
                    worth: if k == 0 { 2 } else { 1 },
                })
                .collect(),
            ores: s
                .ores
                .iter()
                .enumerate()
                .map(|(k, &a)| OreView {
                    id: k as u32,
                    x: self.t.ores[k].0,
                    y: self.t.ores[k].1,
                    amount: a,
                })
                .collect(),
            players: s
                .players
                .iter()
                .zip(&army)
                .map(|(p, &a)| RenderPlayer {
                    alive: p.alive,
                    points: p.points10 / 10,
                    brass: p.brass,
                    aether: p.aether,
                    steam_used: p.steam_used,
                    steam_cap: p.steam_cap,
                    army_value: a as u32,
                })
                .collect(),
            fx: self
                .w
                .flash
                .iter()
                .map(|f| match f {
                    Flash::Shot(a, b, o, k) => Fx::Shot {
                        from: pt(*a),
                        to: pt(*b),
                        owner: *o,
                        kind: k.to_string(),
                    },
                    Flash::Flame(a, b, o) => Fx::Flame {
                        from: pt(*a),
                        to: pt(*b),
                        owner: *o,
                    },
                    Flash::Boom(a, r) => Fx::Boom {
                        at: pt(*a),
                        size: *r,
                    },
                    Flash::Death(a, o, k) => Fx::Death {
                        at: pt(*a),
                        owner: *o,
                        kind: k.to_string(),
                    },
                    Flash::Out(s, by, a) => Fx::Knockout {
                        seat: *s,
                        by: *by,
                        at: pt(*a),
                    },
                })
                .collect(),
        }
    }
}

impl Sim {
    /// Which copy of the map's sector a seat got (seats are shuffled). For statistics.
    pub fn sector(&self, seat: u8) -> u8 {
        self.t.sector[seat as usize]
    }
}

impl Sim {
    /// Puts a unit on the map, own frame. Only for benchmarks and tests.
    #[doc(hidden)]
    pub fn debug_spawn(&mut self, seat: u8, kind: UnitKind, x: f32, y: f32) {
        let p = self.to_world(seat, (x, y));
        self.add_unit(seat, kind, p);
        self.look()
    }
}
