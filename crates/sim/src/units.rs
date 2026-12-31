//! What units and guns do in a tick: fight, walk, mine, build.
use crate::map::on_wall;
use crate::*;

/// An enemy in reach: gap between the edges, position, global id.
#[derive(Clone, Copy)]
struct Foe {
    gap: f32,
    at: Pt,
    id: u32,
}
const FIELDS_PER_SEAT: usize = 24;

impl Sim {
    pub(crate) fn count_crews(&mut self) {
        // miners per pile and hands per building, counted before anybody acts
        let no = self.s.ores.len();
        self.w.crew.clear();
        self.w.crew.resize(no + self.s.buildings.len(), 0);
        for i in 0..self.s.units.len() {
            let u = &self.s.units[i];
            match u.job {
                Job::Mine { ore } if u.dig > 0. => self.w.crew[ore as usize] += 1,
                Job::Repair { id } => {
                    if let Some(b) = self.bix(id) {
                        let b2 = &self.s.buildings[b];
                        if hyp(u.x - b2.x, u.y - b2.y) < building(b2.kind).r + 1.4 {
                            self.w.crew[no + b] += 1
                        }
                    }
                }
                _ => {}
            }
        }
    }

    pub(crate) fn units_act(&mut self) {
        let n = self.s.units.len();
        self.w.vel.clear();
        self.w.vel.resize(n, (0., 0.));
        let mut digs: Vec<(u16, u32)> = vec![];
        let mut sites: Vec<(u32, u32)> = vec![];
        for i in 0..n {
            let u = &mut self.s.units[i];
            if u.cd > 0 {
                u.cd -= 1
            }
            let tinker = u.kind == UnitKind::Tinker;
            let reach = unit(u.kind).range;
            let look = (reach + 2.5).max(8.5);
            match u.job {
                Job::Idle => {
                    if tinker {
                        continue;
                    }
                    let (ax, ay) = (u.ax, u.ay);
                    if !self.fight(i, look, Some((ax, ay))) {
                        let u = &self.s.units[i];
                        if hyp(u.x - ax, u.y - ay) > 1.5 {
                            let c = self.t.open[self.t.cell(ax, ay)];
                            self.go(i, ax, ay, c)
                        }
                    }
                }
                Job::Hold => {
                    if !tinker {
                        self.fight(i, reach, None);
                    }
                }
                Job::Move { x, y, cell } => self.travel(i, x, y, cell),
                Job::Attack { x, y, cell } => {
                    if tinker || !self.fight(i, look, None) {
                        self.travel(i, x, y, cell)
                    }
                }
                Job::Target { id } => self.hunt(i, id),
                Job::Mine { ore } => {
                    if let Some(o) = self.mine(i, ore) {
                        digs.push((o, i as u32))
                    }
                }
                Job::Build { x, y, kind } => {
                    let d = hyp(u.x - x, u.y - y);
                    if d < building(kind).r + 1.3 {
                        sites.push((u.id, i as u32))
                    } else {
                        let c = self.t.open[self.t.cell(x, y)];
                        self.go(i, x, y, c);
                        if self.s.units[i].stuck > 80 {
                            self.refund_site(i);
                            self.reject(i, "could not reach the building site");
                            self.start_mining(i)
                        }
                    }
                }
                Job::Repair { id } => self.repair(i, id),
            }
        }
        // a pile that runs out is shared fairly between those who dig at it in this tick
        digs.sort_unstable();
        let mut a = 0;
        while a < digs.len() {
            let mut b = a;
            while b < digs.len() && digs[b].0 == digs[a].0 {
                b += 1
            }
            let ore = digs[a].0 as usize;
            let k = (self.s.ores[ore] / (b - a) as f32).min(CARRY);
            for d in &digs[a..b] {
                let u = &mut self.s.units[d.1 as usize];
                u.carry = k;
                u.dig = 0.
            }
            self.s.ores[ore] -= k * (b - a) as f32;
            if self.s.ores[ore] < 0.01 {
                self.s.ores[ore] = 0.
            }
            a = b;
        }
        // the order in which sites are claimed is drawn anew every tick
        let salt = self.s.cfg.seed ^ (self.s.tick as u64) << 32;
        sites.sort_by_key(|s| mix(salt ^ s.0 as u64));
        for (_, i) in sites {
            self.found(i as usize)
        }
    }

    pub(crate) fn guns_act(&mut self) {
        for i in 0..self.s.buildings.len() {
            let b = &mut self.s.buildings[i];
            let d = building(b.kind);
            if d.dmg == 0. || b.built < 1. {
                continue;
            }
            if b.cd > 0 {
                b.cd -= 1;
                if b.cd > 0 {
                    continue;
                }
            }
            let (x, y, owner, id, old) = (b.x, b.y, b.owner, b.id, b.target);
            let mut t = if old != 0 {
                self.foe(owner, x, y, d.r, true, old)
                    .filter(|f| f.gap <= d.range)
            } else {
                None
            };
            if t.is_none() && self.turn_of(id, 2) {
                t = self.nearest(owner, x, y, d.r, d.range, true, false)
            }
            let b = &mut self.s.buildings[i];
            b.target = t.map_or(0, |f| f.id);
            if let Some(f) = t {
                b.cd = d.cd;
                self.w.hits.push(Hit {
                    target: f.id,
                    by: owner,
                    dmg: d.dmg,
                });
                self.w.flash.push(Flash::Shot(
                    (x, y),
                    f.at,
                    owner,
                    if b.kind == BuildingKind::Tower {
                        "tower"
                    } else {
                        "citadel"
                    },
                ))
            }
        }
    }

    /// The enemy with this id, if the owner sees it and the weapon can hit it.
    fn foe(&self, owner: u8, x: f32, y: f32, r: f32, air: bool, id: u32) -> Option<Foe> {
        let bit = 1u8 << owner;
        if let Some(t) = self.uix(id) {
            let (u, d) = (&self.s.units[t], unit(self.s.units[t].kind));
            if u.owner == owner || self.w.useen[t] & bit == 0 || d.air && !air {
                return None;
            }
            return Some(Foe {
                gap: hyp(u.x - x, u.y - y) - r - d.r,
                at: (u.x, u.y),
                id,
            });
        }
        let b = self.bix(id)?;
        let t = &self.s.buildings[b];
        if t.owner == owner || self.w.bseen.get(b).copied().unwrap_or(0) & bit == 0 {
            return None;
        }
        Some(Foe {
            gap: hyp(t.x - x, t.y - y) - r - building(t.kind).r,
            at: (t.x, t.y),
            id,
        })
    }
    /// Closest enemy, armed ones first.
    fn nearest(
        &self,
        owner: u8,
        x: f32,
        y: f32,
        r: f32,
        rad: f32,
        air: bool,
        buildings: bool,
    ) -> Option<Foe> {
        let bit = 1u8 << owner;
        let (mut best, mut bs) = (None, f32::MAX);
        self.around(x, y, rad + r + 1., bit, |t| {
            if t.owner == owner || t.seen & bit == 0 || t.air && !air {
                return;
            }
            let g = hyp(t.x - x, t.y - y) - r - t.r;
            if g > rad {
                return;
            }
            let s = if t.tinker { g + 3. } else { g };
            if s < bs {
                bs = s;
                best = Some(Foe {
                    gap: g,
                    at: (t.x, t.y),
                    id: t.ix as u32,
                })
            }
        });
        if let Some(f) = &mut best {
            f.id = self.s.units[f.id as usize].id
        }
        if buildings {
            for (i, b) in self.s.buildings.iter().enumerate() {
                if b.owner == owner || self.w.bseen[i] & bit == 0 {
                    continue;
                }
                let d = building(b.kind);
                let g = hyp(b.x - x, b.y - y) - r - d.r;
                if g > rad {
                    continue;
                }
                let s = g + if b.built < 1. {
                    8.
                } else {
                    match b.kind {
                        BuildingKind::Tower => 0.,
                        BuildingKind::Citadel => 4.,
                        _ => 8.,
                    }
                };
                if s < bs {
                    bs = s;
                    best = Some(Foe {
                        gap: g,
                        at: (b.x, b.y),
                        id: b.id,
                    })
                }
            }
        }
        best
    }

    /// Returns true while busy. `post`: don't stray far from here.
    fn fight(&mut self, i: usize, look: f32, post: Option<Pt>) -> bool {
        let u = &self.s.units[i];
        let d = unit(u.kind);
        let (x, y, owner, id, old) = (u.x, u.y, u.owner, u.id, u.target);
        let mut t = if old != 0 {
            self.foe(owner, x, y, d.r, d.hits_air, old)
                .filter(|f| f.gap <= look + 1.)
        } else {
            None
        };
        let out = t.map_or(true, |f| f.gap > d.range);
        if self.turn_of(id, if out { 3 } else { 10 }) {
            if let Some(f) = self.nearest(owner, x, y, d.r, look, d.hits_air, true) {
                t = Some(f)
            }
        }
        if let (Some(f), Some(p)) = (t, post) {
            if f.gap > d.range && hyp(f.at.0 - p.0, f.at.1 - p.1) > look + 2. {
                t = None
            }
        }
        self.s.units[i].target = t.map_or(0, |f| f.id);
        let Some(f) = t else { return false };
        if f.gap <= d.range {
            self.fire(i, f);
            return true;
        }
        if look <= d.range {
            return false;
        }
        let c = self.t.open[self.t.cell(f.at.0, f.at.1)];
        self.go(i, f.at.0, f.at.1, c);
        true
    }
    fn fire(&mut self, i: usize, f: Foe) {
        let u = &mut self.s.units[i];
        let d = unit(u.kind);
        let (dx, dy) = (f.at.0 - u.x, f.at.1 - u.y);
        let l = hyp(dx, dy);
        if l > 0.01 {
            u.dx = dx / l;
            u.dy = dy / l
        }
        if u.cd > 0 {
            return;
        }
        u.cd = d.cd;
        let (from, by, kind) = ((u.x, u.y), u.owner, u.kind);
        if d.shell {
            let start = self.s.tick + 1;
            self.s.shells.push(Shell {
                owner: by,
                from,
                to: f.at,
                start,
                land: start + flight(l),
                kind,
            });
            self.w.flash.push(Flash::Shot(from, f.at, by, uname(kind)));
            return;
        }
        if d.splash > 0. {
            self.w.flash.push(Flash::Flame(from, f.at, by));
            self.w.hits.push(Hit {
                target: f.id,
                by,
                dmg: d.dmg,
            });
            self.burn(by, f, d.splash, d.dmg);
            return;
        }
        let m = if self.bix(f.id).is_some() { d.vs_b } else { 1. };
        self.w.hits.push(Hit {
            target: f.id,
            by,
            dmg: d.dmg * m,
        });
        self.w.flash.push(Flash::Shot(from, f.at, by, uname(kind)));
    }
    /// Flames also catch units next to the target.
    fn burn(&mut self, by: u8, f: Foe, r: f32, dmg: f32) {
        let mut near: Vec<u16> = vec![];
        self.around(f.at.0, f.at.1, r + 1., 1 << by, |t| {
            if t.owner != by && !t.air && hyp(t.x - f.at.0, t.y - f.at.1) - t.r < r {
                near.push(t.ix)
            }
        });
        for t in near {
            let id = self.s.units[t as usize].id;
            if id != f.id {
                self.w.hits.push(Hit {
                    target: id,
                    by,
                    dmg: dmg * 0.55,
                })
            }
        }
    }

    fn hunt(&mut self, i: usize, id: u32) {
        let u = &self.s.units[i];
        let d = unit(u.kind);
        let (x, y, owner) = (u.x, u.y, u.owner);
        if let Some(f) = self.foe(owner, x, y, d.r, d.hits_air, id) {
            self.s.units[i].target = id;
            if f.gap <= d.range {
                self.fire(i, f)
            } else {
                let c = self.t.open[self.t.cell(f.at.0, f.at.1)];
                self.go(i, f.at.0, f.at.1, c)
            }
            return;
        }
        // a building seen before is still a place to go to
        if let Some(m) = self.s.players[owner as usize]
            .memory
            .iter()
            .find(|m| m.id == id)
        {
            let (mx, my) = (m.x, m.y);
            let c = self.t.open[self.t.cell(mx, my)];
            self.go(i, mx, my, c);
            return;
        }
        self.rest(i);
    }

    pub(crate) fn rest(&mut self, i: usize) {
        let u = &mut self.s.units[i];
        u.job = Job::Idle;
        u.ax = u.x;
        u.ay = u.y;
        u.target = 0;
        u.stuck = 0;
        u.way = false
    }

    fn travel(&mut self, i: usize, x: f32, y: f32, cell: u16) {
        let u = &self.s.units[i];
        let l = hyp(x - u.x, y - u.y);
        if l < 0.3 || l < 4. && u.stuck > 12 || u.stuck > 100 {
            self.rest(i);
            return;
        }
        self.go(i, x, y, cell);
    }

    /// Steers towards a point for this tick, straight if the way is clear, else along the path field.
    fn go(&mut self, i: usize, x: f32, y: f32, cell: u16) {
        let u = &self.s.units[i];
        let d = unit(u.kind);
        let step = d.speed / TPS as f32;
        let (px, py, id, owner) = (u.x, u.y, u.id, u.owner as usize);
        let l = hyp(x - px, y - py);
        if l < 0.01 {
            return;
        }
        if d.air {
            self.w.vel[i] = ((x - px) / l * step.min(l), (y - py) / l * step.min(l));
            return;
        }
        if !u.way || u.gx != x || u.gy != y || self.turn_of(id, 3) {
            let mut w = (x, y);
            if !(l < 24. && self.t.clear(px, py, x, y)) {
                if let Some(f) = self.path(owner, cell) {
                    let mut c = self.t.cell(px, py);
                    for k in 0..9 {
                        if f[c] >= 8 {
                            break;
                        }
                        let Some(m) = self.t.step_cell(c, map::DIRS[f[c] as usize]) else {
                            break;
                        };
                        let q = self.t.centre(m);
                        if k > 0 && !self.t.clear(px, py, q.0, q.1) {
                            break;
                        }
                        c = m;
                        w = q;
                    }
                }
            }
            let u = &mut self.s.units[i];
            u.way = true;
            u.gx = x;
            u.gy = y;
            u.wx = w.0;
            u.wy = w.1;
        }
        let u = &mut self.s.units[i];
        let (dx, dy) = (u.wx - px, u.wy - py);
        let a = hyp(dx, dy);
        if a < 0.15 {
            u.way = false
        }
        if a > 0.001 {
            let s = step.min(l);
            self.w.vel[i] = (dx / a * s, dy / a * s)
        }
    }

    /// Path field to a cell. Each seat may open one new one per tick; until then units walk straight.
    fn path(&mut self, seat: usize, goal: u16) -> Option<Arc<Vec<u8>>> {
        if goal == u16::MAX {
            return None;
        }
        let tick = self.s.tick + 1;
        self.w.paths.resize(self.t.n, vec![]);
        let p = &mut self.s.players[seat];
        match p.fields.iter_mut().find(|f| f.0 == goal) {
            Some(f) => f.1 = tick,
            None => {
                if p.field_tick == tick {
                    return None;
                }
                p.field_tick = tick;
                if p.fields.len() >= FIELDS_PER_SEAT {
                    let k = (0..p.fields.len()).min_by_key(|&k| p.fields[k].1).unwrap();
                    let g = p.fields.swap_remove(k).0;
                    self.w.paths[seat].retain(|f| f.0 != g)
                }
                p.fields.push((goal, tick));
            }
        }
        if let Some(f) = self.w.paths[seat].iter().find(|f| f.0 == goal) {
            return Some(f.1.clone());
        }
        // the content depends on the map alone, so another seat's copy or a fresh one after a restore is the same
        let f = self
            .w
            .paths
            .iter()
            .flatten()
            .find(|f| f.0 == goal)
            .map(|f| f.1.clone())
            .unwrap_or_else(|| Arc::new(self.t.field(goal as usize)));
        self.w.paths[seat].push((goal, f.clone()));
        Some(f)
    }

    // ---- tinkers ----
    pub(crate) fn start_mining(&mut self, i: usize) {
        let u = &self.s.units[i];
        if u.kind != UnitKind::Tinker {
            self.rest(i);
            return;
        }
        match self.pick_ore(u.owner, u.x, u.y, 1e9) {
            Some(o) => {
                let u = &mut self.s.units[i];
                u.job = Job::Mine { ore: o };
                u.dig = 0.;
                u.stuck = 0;
                u.way = false
            }
            None => self.rest(i),
        }
    }
    /// Nearest pile with room, as far as the seat knows.
    pub(crate) fn pick_ore(&self, seat: u8, x: f32, y: f32, max: f32) -> Option<u16> {
        let p = &self.s.players[seat as usize];
        let base = self.base(seat);
        let mut busy = vec![0u8; self.s.ores.len()];
        for u in &self.s.units {
            if u.owner == seat {
                if let Job::Mine { ore } = u.job {
                    busy[ore as usize] = busy[ore as usize].saturating_add(1)
                }
            }
        }
        let (mut best, mut bs) = (None, max);
        for (k, o) in self.t.ores.iter().enumerate() {
            if p.ore_seen[k] <= 0. {
                continue;
            }
            // the way home counts as well; a full pile looks further away
            let d = hyp(o.0 - x, o.1 - y) * 0.3
                + hyp(o.0 - base.0, o.1 - base.1)
                + (busy[k] as usize / (ORE_ROOM + 1)) as f32 * 12.
                + busy[k] as f32 * 0.6;
            if d < bs {
                bs = d;
                best = Some(k as u16)
            }
        }
        best
    }
    /// Returns the pile when a load is dug out in this tick.
    fn mine(&mut self, i: usize, ore: u16) -> Option<u16> {
        let u = &self.s.units[i];
        let (x, y, r, owner) = (u.x, u.y, unit(u.kind).r, u.owner);
        if u.carry > 0. {
            let b = self.base(owner);
            if hyp(b.0 - x, b.1 - y) - r - building(BuildingKind::Citadel).r > 0.5 {
                let c = self.t.open[self.t.cell(b.0, b.1)];
                self.go(i, b.0, b.1, c);
                return None;
            }
            let u = &mut self.s.units[i];
            let k = std::mem::take(&mut u.carry);
            let p = &mut self.s.players[owner as usize];
            p.brass += k;
            p.mined += k;
            return None;
        }
        let o = self.t.ores[ore as usize];
        let g = hyp(o.0 - x, o.1 - y) - r - ORE_R;
        if self.s.ores[ore as usize] <= 0.
            && (g < 4. || self.s.players[owner as usize].ore_seen[ore as usize] <= 0.)
        {
            match self.pick_ore(owner, x, y, 1e9) {
                Some(k) => {
                    let u = &mut self.s.units[i];
                    u.job = Job::Mine { ore: k };
                    u.dig = 0.
                }
                None => self.rest(i),
            }
            return None;
        }
        if g > 0.6 {
            self.s.units[i].dig = 0.;
            let c = self.t.open[self.t.cell(o.0, o.1)];
            self.go(i, o.0, o.1, c);
            return None;
        }
        let n = self.w.crew[ore as usize] as f32;
        let u = &mut self.s.units[i];
        u.dig += if n > ORE_ROOM as f32 {
            ORE_ROOM as f32 / n
        } else {
            1.
        };
        let l = hyp(o.0 - x, o.1 - y).max(0.01);
        u.dx = (o.0 - x) / l;
        u.dy = (o.1 - y) / l;
        (u.dig >= DIG_TICKS).then_some(ore)
    }
    fn repair(&mut self, i: usize, id: u32) {
        let Some(b) = self.bix(id) else {
            self.start_mining(i);
            return;
        };
        let t = &self.s.buildings[b];
        let d = building(t.kind);
        let (tx, ty, done, full) = (t.x, t.y, t.built >= 1., t.hp >= d.hp);
        if done && full {
            self.start_mining(i);
            return;
        }
        let u = &self.s.units[i];
        let l = hyp(tx - u.x, ty - u.y);
        if l > d.r + 1.3 {
            let c = self.t.open[self.t.cell(tx, ty)];
            self.go(i, tx, ty, c);
            return;
        }
        let owner = u.owner;
        let u = &mut self.s.units[i];
        if l > 0.01 {
            u.dx = (tx - u.x) / l;
            u.dy = (ty - u.y) / l
        }
        // up to three pairs of hands help
        let n = self
            .w
            .crew
            .get(self.s.ores.len() + b)
            .copied()
            .unwrap_or(1)
            .max(1) as f32;
        let k = if n > 3. { 3. / n } else { 1. };
        let t = &mut self.s.buildings[b];
        if !done {
            let part = k / (d.time * TPS as f32);
            t.built += part;
            t.hp = (t.hp + d.hp * 0.9 * part).min(d.hp);
            if t.built > 0.9999 {
                t.built = 1.;
                let e = Ev::BuildingReady {
                    id: t.pid[owner as usize],
                    kind: t.kind,
                };
                self.s.players[owner as usize].events.push(e);
                self.start_mining(i)
            }
        } else {
            let p = &mut self.s.players[owner as usize];
            let part = 0.02 * k / TPS as f32;
            let cost = d.brass * part * 0.4;
            if p.brass >= cost {
                p.brass -= cost;
                t.hp = (t.hp + d.hp * part).min(d.hp)
            }
        }
    }
    pub(crate) fn refund_site(&mut self, i: usize) {
        let u = &self.s.units[i];
        if let Job::Build { kind, .. } = u.job {
            let d = building(kind);
            let p = &mut self.s.players[u.owner as usize];
            p.brass += d.brass;
            p.aether += d.aether
        }
    }
    fn reject(&mut self, i: usize, why: &str) {
        let u = &self.s.units[i];
        if let Job::Build { kind, .. } = u.job {
            self.s.players[u.owner as usize].events.push(Ev::Rejected {
                order: format!("build {}", bname(kind)),
                reason: why.into(),
            })
        }
    }
    /// The tinker has arrived: lay the foundation, unless something is in the way after all.
    fn found(&mut self, i: usize) {
        let u = &self.s.units[i];
        let Job::Build { kind, x, y } = u.job else {
            return;
        };
        let (owner, d) = (u.owner, building(kind));
        if self
            .s
            .buildings
            .iter()
            .any(|b| hyp(b.x - x, b.y - y) < d.r + building(b.kind).r + GAP - 0.01)
        {
            self.refund_site(i);
            self.reject(
                i,
                "something is already standing there; the cost was returned",
            );
            self.start_mining(i);
            return;
        }
        let b = self.add_building(owner, kind, (x, y), false);
        self.w.bseen.push(1 << owner);
        self.w.crew.push(1);
        let id = self.s.buildings[b].id;
        let u = &mut self.s.units[i];
        u.job = Job::Repair { id };
        u.way = false;
        u.stuck = 0;
    }

    // ---- movement ----
    pub(crate) fn move_units(&mut self) {
        let n = self.s.units.len();
        let mut spots = std::mem::take(&mut self.w.spots);
        for s in &mut spots {
            let v = self.w.vel[s.ix as usize];
            s.moving = v.0 != 0. || v.1 != 0.
        }
        self.w.spots = spots;
        let mut push = std::mem::take(&mut self.w.push);
        push.clear();
        push.resize(n, (0., 0.));
        for a in &self.w.spots {
            let (mut px, mut py) = (0., 0.);
            self.around(a.x, a.y, a.r + 0.95, 0, |b| {
                if a.air != b.air || a.ix == b.ix || (a.ghost || b.ghost) && a.owner == b.owner {
                    return;
                }
                let (mut dx, mut dy) = (a.x - b.x, a.y - b.y);
                let m = (a.r + b.r) * 0.92;
                let q = dx * dx + dy * dy;
                if q >= m * m {
                    return;
                }
                let mut l = q.sqrt();
                if l < 0.01 {
                    let s = if a.ix < b.ix { 0.1 } else { -0.1 };
                    dx = s;
                    dy = s * 0.5;
                    l = 0.112
                }
                let heavy = b.r * b.r / (a.r * a.r + b.r * b.r);
                let give = if a.moving == b.moving {
                    1.
                } else if a.moving {
                    0.75
                } else {
                    1.2
                };
                let f = (m - l) * 0.6 * heavy * give / l;
                px += dx * f;
                py += dy * f;
                // step aside for a friend who wants to pass
                if !a.moving && b.moving && a.owner == b.owner {
                    let v = self.w.vel[b.ix as usize];
                    px -= v.1 * 0.35;
                    py += v.0 * 0.35
                }
            });
            let l = hyp(px, py);
            if l > 0.35 {
                px *= 0.35 / l;
                py *= 0.35 / l
            }
            push[a.ix as usize] = (px, py);
        }
        for i in 0..n {
            let u = &self.s.units[i];
            let d = unit(u.kind);
            let (x0, y0) = (u.x, u.y);
            let (mut vx, mut vy) = self.w.vel[i];
            let want = hyp(vx, vy);
            let c = self.t.cell(x0, y0);
            if !d.air && want > 0. {
                // slide around buildings and piles instead of running against them
                let mut slide = |ox: f32, oy: f32, r: f32| {
                    let (nx, ny) = (x0 - ox, y0 - oy);
                    let l = hyp(nx, ny);
                    if l > r + d.r + 0.2 || l < 0.01 {
                        return;
                    }
                    let (nx, ny) = (nx / l, ny / l);
                    let into = vx * nx + vy * ny;
                    if into >= 0. {
                        return;
                    }
                    let side = if vy * nx - vx * ny >= 0. { 1. } else { -1. };
                    vx = -ny * side * want;
                    vy = nx * side * want;
                };
                for &b in self.buildings_near(c) {
                    let b = &self.s.buildings[b as usize];
                    slide(b.x, b.y, building(b.kind).r)
                }
                for &o in self.t.ores_near(c) {
                    if self.s.ores[o as usize] > 0. {
                        let o = self.t.ores[o as usize];
                        slide(o.0, o.1, ORE_R)
                    }
                }
            }
            let (mut x, mut y) = (x0 + vx + push[i].0, y0 + vy + push[i].1);
            if !d.air {
                let c = self.t.cell(x, y);
                let out = |x: &mut f32, y: &mut f32, ox: f32, oy: f32, r: f32| {
                    let (nx, ny) = (*x - ox, *y - oy);
                    let l = hyp(nx, ny);
                    if l < r {
                        if l > 0.01 {
                            *x = ox + nx / l * r;
                            *y = oy + ny / l * r
                        } else {
                            *x = ox + r
                        }
                    }
                };
                for &b in self.buildings_near(c) {
                    let b = &self.s.buildings[b as usize];
                    out(&mut x, &mut y, b.x, b.y, building(b.kind).r + d.r)
                }
                for &o in self.t.ores_near(c) {
                    if self.s.ores[o as usize] > 0. {
                        let o = self.t.ores[o as usize];
                        out(&mut x, &mut y, o.0, o.1, ORE_R + d.r * 0.8)
                    }
                }
                for w in self.t.walls_near(c) {
                    let p = on_wall(w, x, y);
                    out(&mut x, &mut y, p.0, p.1, w.r + d.r.min(0.7))
                }
            }
            let l = hyp(x, y);
            let lim = self.t.world_radius - d.r;
            if l > lim {
                x *= lim / l;
                y *= lim / l
            }
            let u = &mut self.s.units[i];
            u.x = x;
            u.y = y;
            if want > 0. {
                let l = hyp(vx, vy).max(1e-6);
                let k = if d.r > 0.8 { 0.25 } else { 0.5 };
                let (fx, fy) = (u.dx + (vx / l - u.dx) * k, u.dy + (vy / l - u.dy) * k);
                let f = hyp(fx, fy);
                if f > 0.05 {
                    u.dx = fx / f;
                    u.dy = fy / f
                } else {
                    u.dx = -u.dy;
                    u.dy = vx / l
                }
                if hyp(x - x0, y - y0) < want * 0.35 {
                    u.stuck += 1
                } else if u.stuck > 0 {
                    u.stuck -= 1
                }
            }
        }
        self.w.push = push;
    }
}
