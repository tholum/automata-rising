//! Orders from bots: untrusted. Anything invalid is refused with a plain reason that never tells about unseen things.
use crate::*;

const MAX_IDS: usize = 200;
type No = Result<(), String>;

impl Sim {
    pub(crate) fn take_orders(&mut self, orders: &[SeatOrder]) {
        let mut used = [0usize; 8];
        for o in orders {
            let s = o.seat as usize;
            if s >= self.t.n || !self.s.players[s].alive {
                continue;
            }
            used[s] += 1;
            if used[s] > MAX_ORDERS_PER_TICK {
                if used[s] == MAX_ORDERS_PER_TICK + 1 {
                    self.refuse(
                        o.seat,
                        "orders".into(),
                        format!("only {MAX_ORDERS_PER_TICK} orders per tick; the rest was dropped"),
                    )
                }
                continue;
            }
            if let Err(why) = self.obey(o.seat, &o.order) {
                self.refuse(o.seat, describe(&o.order), why)
            }
        }
    }
    fn refuse(&mut self, seat: u8, order: String, reason: String) {
        self.s.players[seat as usize]
            .events
            .push(Ev::Rejected { order, reason })
    }

    /// Own frame -> world, pulled into the playable disc.
    fn point(&self, seat: u8, x: f32, y: f32) -> Result<Pt, String> {
        if !x.is_finite() || !y.is_finite() {
            return Err("x and y must be numbers".into());
        }
        let m = 1000.;
        // whole 1/64 tiles: a detour through JSON text can't change the match
        let q = |v: f32| (v.clamp(-m, m) * 64.).floor() / 64. + 0.; // + 0: JavaScript turns -0 into 0 on the way
        let p = self.to_world(seat, (q(x), q(y)));
        let (l, lim) = (hyp(p.0, p.1), self.t.world_radius - 1.);
        Ok(if l > lim {
            (p.0 * lim / l, p.1 * lim / l)
        } else {
            p
        })
    }
    /// Own units among the private ids, without repeats.
    fn squad(&self, seat: u8, ids: &[u32]) -> Result<Vec<usize>, String> {
        let p = &self.s.players[seat as usize];
        let mut v: Vec<usize> = ids
            .iter()
            .take(MAX_IDS)
            .filter_map(|&k| {
                let g = *p.ids.get((k as usize).checked_sub(1)?)?;
                self.uix(g).filter(|&i| self.s.units[i].owner == seat)
            })
            .collect();
        v.sort_unstable();
        v.dedup();
        if v.is_empty() {
            Err("none of these ids is a living unit of yours".into())
        } else {
            Ok(v)
        }
    }
    fn tinkers(&self, seat: u8, ids: &[u32]) -> Result<Vec<usize>, String> {
        let v: Vec<usize> = self
            .squad(seat, ids)?
            .into_iter()
            .filter(|&i| self.s.units[i].kind == UnitKind::Tinker)
            .collect();
        if v.is_empty() {
            Err("only tinkers can do that".into())
        } else {
            Ok(v)
        }
    }
    fn own_building(&self, seat: u8, id: u32) -> Result<usize, String> {
        let p = &self.s.players[seat as usize];
        (id as usize)
            .checked_sub(1)
            .and_then(|k| p.ids.get(k))
            .and_then(|&g| self.bix(g))
            .filter(|&b| self.s.buildings[b].owner == seat)
            .ok_or_else(|| "that id is not a building of yours".into())
    }
    fn assign(&mut self, i: usize, job: Job) {
        self.refund_site(i);
        let u = &mut self.s.units[i];
        if !matches!((u.job, job), (Job::Mine { ore: a }, Job::Mine { ore: b }) if a == b) {
            u.dig = 0.
        }
        u.job = job;
        u.target = 0;
        u.stuck = 0;
        u.way = false;
        u.ax = u.x;
        u.ay = u.y;
    }

    fn obey(&mut self, seat: u8, o: &Order) -> No {
        match o {
            Order::Move { units, x, y } => {
                let v = self.squad(seat, units)?;
                let p = self.point(seat, *x, *y)?;
                self.send(seat, v, p, false)
            }
            Order::Attack { units, x, y } => {
                let v = self.squad(seat, units)?;
                let p = self.point(seat, *x, *y)?;
                self.send(seat, v, p, true)
            }
            Order::Hold { units } => {
                for i in self.squad(seat, units)? {
                    self.assign(i, Job::Hold)
                }
            }
            Order::Target { units, target } => {
                let v = self.squad(seat, units)?;
                let s = seat as usize;
                let no = || "you can't see a target with that id".to_string();
                let g = *(*target as usize)
                    .checked_sub(1)
                    .and_then(|k| self.s.players[s].ids.get(k))
                    .ok_or_else(no)?;
                let mut air = false;
                if let Some(t) = self.uix(g) {
                    if self.s.units[t].owner == seat {
                        return Err("that is your own unit".into());
                    }
                    if self.w.useen[t] >> seat & 1 == 0 {
                        return Err(no());
                    }
                    air = unit(self.s.units[t].kind).air;
                } else if self
                    .bix(g)
                    .is_some_and(|b| self.s.buildings[b].owner == seat)
                {
                    return Err("that is your own building".into());
                } else if !self.s.players[s].memory.iter().any(|m| m.id == g) {
                    return Err(no());
                }
                let mut any = false;
                for i in v {
                    if air && !unit(self.s.units[i].kind).hits_air {
                        continue;
                    }
                    any = true;
                    self.assign(i, Job::Target { id: g })
                }
                if !any {
                    return Err("none of these units can shoot at flyers".into());
                }
            }
            Order::Mine { units, ore } => {
                let v = self.tinkers(seat, units)?;
                if let Some(k) = ore {
                    let (n, k) = (self.t.n, *k as usize);
                    let per = self.t.ores.len() / n;
                    if k >= self.t.ores.len() {
                        return Err("there is no ore pile with that id".into());
                    }
                    let g = (k / per + self.t.sector[seat as usize] as usize) % n * per + k % per;
                    if self.s.players[seat as usize].ore_seen[g] <= 0. {
                        return Err("that pile is empty".into());
                    }
                    for i in v {
                        self.assign(i, Job::Mine { ore: g as u16 })
                    }
                } else {
                    for i in v {
                        self.assign(i, Job::Idle);
                        self.start_mining(i)
                    }
                }
            }
            Order::Repair { units, target } => {
                let v = self.tinkers(seat, units)?;
                let b = self.own_building(seat, *target)?;
                let b = &self.s.buildings[b];
                if b.built >= 1. && b.hp >= building(b.kind).hp {
                    return Err("that building is not damaged".into());
                }
                let id = b.id;
                for i in v {
                    self.assign(i, Job::Repair { id })
                }
            }
            Order::Build { kind, x, y, unit } => self.build(seat, *kind, *x, *y, *unit)?,
            Order::Train {
                kind,
                count,
                building: at,
            } => self.train(seat, *kind, *count, *at)?,
            Order::Cancel { building: id } => {
                let b = self.own_building(seat, *id)?;
                let t = &mut self.s.buildings[b];
                let p = &mut self.s.players[seat as usize];
                if t.built < 1. {
                    let d = building(t.kind);
                    p.brass += d.brass * 0.75;
                    p.aether += d.aether * 0.75;
                    self.s.buildings.remove(b);
                    self.w.bseen.remove(b);
                    self.w.bdirty = true
                } else if let Some(k) = t.queue.pop() {
                    let d = unit(k);
                    p.brass += d.brass;
                    p.aether += d.aether;
                    if t.queue.is_empty() {
                        t.prog = 0.
                    }
                } else {
                    return Err("nothing to cancel there".into());
                }
            }
            Order::Rally { building: at, x, y } => {
                let p = self.point(seat, *x, *y)?;
                match at {
                    Some(id) => {
                        let b = self.own_building(seat, *id)?;
                        self.s.buildings[b].rally = Some(p)
                    }
                    None => {
                        for b in &mut self.s.buildings {
                            if b.owner == seat && b.kind != BuildingKind::Citadel {
                                b.rally = Some(p)
                            }
                        }
                    }
                }
            }
            Order::Resign => self.s.players[seat as usize].resign = true,
        }
        Ok(())
    }

    /// Gives every unit its own spot around the goal, the closest one it can get.
    fn send(&mut self, seat: u8, mut v: Vec<usize>, p: Pt, fight: bool) {
        let cell = self.t.open[self.t.cell(p.0, p.1)];
        let ground = v.iter().any(|&i| !unit(self.s.units[i].kind).air);
        // a goal inside a wall moves to the closest open ground
        let p = if ground && !self.t.wall_clear(p.0, p.1, 0.7) && cell != u16::MAX {
            self.t.centre(cell as usize)
        } else {
            p
        };
        let r: f32 = v.iter().map(|&i| unit(self.s.units[i].kind).r).sum::<f32>() / v.len() as f32;
        let s = r * 2.1;
        let mut spots = vec![p];
        let mut k = 1;
        while spots.len() < v.len() && k < 9 {
            // hexagonal rings in the seat's own frame
            for side in 0..6 {
                for j in 0..k {
                    let c = |a: usize| {
                        [
                            (1., 0.),
                            (0.5, 0.866_025_4),
                            (-0.5, 0.866_025_4),
                            (-1., 0.),
                            (-0.5, -0.866_025_4),
                            (0.5, -0.866_025_4),
                        ][a % 6]
                    };
                    let (a, b) = (c(side), c(side + 1));
                    let f = j as f32;
                    let g = k as f32;
                    let q = self.to_world(
                        seat,
                        ((a.0 * (g - f) + b.0 * f) * s, (a.1 * (g - f) + b.1 * f) * s),
                    );
                    let q = (p.0 + q.0, p.1 + q.1);
                    if spots.len() < v.len()
                        && hyp(q.0, q.1) < self.t.world_radius - 1.
                        && (!ground || self.t.clear(p.0, p.1, q.0, q.1))
                    {
                        spots.push(q)
                    }
                }
            }
            k += 1;
        }
        while spots.len() < v.len() {
            spots.push(p)
        }
        for q in spots {
            let (mut b, mut bd) = (0, f32::MAX);
            for (k, &i) in v.iter().enumerate() {
                let u = &self.s.units[i];
                let (dx, dy) = (u.x - q.0, u.y - q.1);
                let d = dx * dx + dy * dy;
                if d < bd {
                    bd = d;
                    b = k
                }
            }
            let i = v.swap_remove(b);
            self.assign(
                i,
                if fight {
                    Job::Attack {
                        x: q.0,
                        y: q.1,
                        cell,
                    }
                } else {
                    Job::Move {
                        x: q.0,
                        y: q.1,
                        cell,
                    }
                },
            );
        }
    }

    fn afford(&mut self, seat: u8, brass: f32, aether: f32) -> No {
        let p = &mut self.s.players[seat as usize];
        if p.brass < brass {
            return Err(format!("needs {brass} brass, you have {}", p.brass as u32));
        }
        if p.aether < aether {
            return Err(format!(
                "needs {aether} aether, you have {}",
                p.aether as u32
            ));
        }
        p.brass -= brass;
        p.aether -= aether;
        Ok(())
    }
    fn has(&self, seat: u8, k: BuildingKind) -> bool {
        self.s
            .buildings
            .iter()
            .any(|b| b.owner == seat && b.kind == k && b.built >= 1.)
    }

    fn build(
        &mut self,
        seat: u8,
        kind: BuildingKind,
        x: Option<f32>,
        y: Option<f32>,
        who: Option<u32>,
    ) -> No {
        let d = building(kind);
        if kind == BuildingKind::Citadel {
            return Err("nobody can build a second citadel".into());
        }
        if let Some(r) = d.req {
            if !self.has(seat, r) {
                return Err(format!("needs a finished {} first", bname(r)));
            }
        }
        let spot = match (x, y) {
            (Some(x), Some(y)) => {
                let p = self.point(seat, x, y)?;
                self.fits(seat, kind, p)?
            }
            _ => match self.suggest(seat, kind) {
                Some(p) => p,
                None => {
                    return Err(if kind == BuildingKind::Pump {
                        "no free vent known".into()
                    } else {
                        "no free spot near your base".to_string()
                    })
                }
            },
        };
        let i = match who {
            Some(u) => self.tinkers(seat, &[u])?[0],
            None => {
                let (mut best, mut bs) = (None, f32::MAX);
                for (i, u) in self.s.units.iter().enumerate() {
                    if u.owner != seat || u.kind != UnitKind::Tinker {
                        continue;
                    }
                    let busy = match u.job {
                        Job::Idle => 0.,
                        Job::Mine { .. } if u.carry == 0. => 2.,
                        Job::Mine { .. } => 6.,
                        Job::Move { .. } | Job::Attack { .. } | Job::Hold | Job::Target { .. } => {
                            20.
                        }
                        _ => continue,
                    };
                    let s = busy + hyp(u.x - spot.0, u.y - spot.1);
                    if s < bs {
                        bs = s;
                        best = Some(i)
                    }
                }
                best.ok_or("no tinker is free to build")?
            }
        };
        self.afford(seat, d.brass, d.aether)?;
        self.assign(
            i,
            Job::Build {
                kind,
                x: spot.0,
                y: spot.1,
            },
        );
        Ok(())
    }

    fn train(&mut self, seat: u8, kind: UnitKind, count: u8, at: Option<u32>) -> No {
        let d = unit(kind);
        if count == 0 {
            return Err("count must be at least 1".into());
        }
        let fixed = match at {
            Some(id) => {
                let b = self.own_building(seat, id)?;
                let t = &self.s.buildings[b];
                if t.kind != d.from {
                    return Err(format!(
                        "a {} is trained at a {}",
                        uname(kind),
                        bname(d.from)
                    ));
                }
                if t.built < 1. {
                    return Err("that building is not finished yet".into());
                }
                Some(b)
            }
            None => None,
        };
        for k in 0..count.min(40) {
            let b = match fixed {
                Some(b) => b,
                None => self
                    .s
                    .buildings
                    .iter()
                    .enumerate()
                    .filter(|(_, b)| b.owner == seat && b.kind == d.from && b.built >= 1.)
                    .min_by_key(|(_, b)| b.queue.len())
                    .map(|(i, _)| i)
                    .ok_or_else(|| format!("needs a finished {}", bname(d.from)))?,
            };
            let r = if self.s.buildings[b].queue.len() >= QUEUE_MAX {
                Err(format!("the line there is full ({QUEUE_MAX})"))
            } else {
                self.afford(seat, d.brass, d.aether)
            };
            // part of the wish is better than nothing
            if let Err(e) = r {
                return Err(if k == 0 {
                    e
                } else {
                    format!("only {k} of {count} ordered: {e}")
                });
            }
            self.s.buildings[b].queue.push(kind);
        }
        Ok(())
    }

    // ---- building sites, judged only by what the seat knows ----
    fn fits(&self, seat: u8, kind: BuildingKind, p: Pt) -> Result<Pt, String> {
        let d = building(kind);
        let mut p = p;
        let vent = self
            .t
            .vents
            .iter()
            .map(|v| (hyp(v.0 - p.0, v.1 - p.1), *v))
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .unwrap();
        if kind == BuildingKind::Pump {
            if vent.0 > VENT_SNAP {
                return Err("a pump must stand on a vent".into());
            }
            p = vent.1
        } else if vent.0 < d.r + building(BuildingKind::Pump).r + GAP {
            return Err("too close to a vent".into());
        }
        if hyp(p.0, p.1) > self.t.world_radius - d.r - 1. {
            return Err("outside the world".into());
        }
        // vents always leave enough room by design, also next to piles
        if kind != BuildingKind::Pump {
            if !self.t.wall_clear(p.0, p.1, d.r + GAP) {
                return Err("too close to a wall or chasm".into());
            }
            let pl = &self.s.players[seat as usize];
            if self
                .t
                .ores
                .iter()
                .zip(&pl.ore_seen)
                .any(|(o, &left)| left > 0. && hyp(o.0 - p.0, o.1 - p.1) < d.r + ORE_R + GAP - 0.4)
            {
                return Err("too close to an ore pile".into());
            }
            if self
                .t
                .relays
                .iter()
                .any(|r| hyp(r.0 - p.0, r.1 - p.1) < d.r + 2.)
            {
                return Err("too close to a relay".into());
            }
        }
        let near =
            |x: f32, y: f32, k: BuildingKind| hyp(x - p.0, y - p.1) < d.r + building(k).r + GAP;
        let taken = self
            .s
            .buildings
            .iter()
            .any(|b| b.owner == seat && near(b.x, b.y, b.kind))
            || self.s.players[seat as usize]
                .memory
                .iter()
                .any(|m| near(m.x, m.y, m.kind))
            || self.s.units.iter().any(|u| {
                u.owner == seat && matches!(u.job, Job::Build { kind, x, y } if near(x, y, kind))
            });
        if taken {
            return Err("too close to another building; leave a gap a tank can pass".into());
        }
        Ok(p)
    }
    pub fn can_place(&self, seat: u8, b: BuildingKind, x: f32, y: f32) -> bool {
        (seat as usize) < self.t.n
            && b != BuildingKind::Citadel
            && self
                .point(seat, x, y)
                .and_then(|p| self.fits(seat, b, p))
                .is_ok()
    }
    /// A good spot in the seat's own frame.
    pub fn suggest_place(&self, seat: u8, b: BuildingKind) -> Option<(f32, f32)> {
        if seat as usize >= self.t.n || b == BuildingKind::Citadel {
            return None;
        }
        self.suggest(seat, b).map(|p| self.to_own(seat, p))
    }
    fn suggest(&self, seat: u8, b: BuildingKind) -> Option<Pt> {
        let base = self.base(seat);
        if b == BuildingKind::Pump {
            let mut v: Vec<(f32, Pt)> = self
                .t
                .vents
                .iter()
                .map(|&v| (hyp(v.0 - base.0, v.1 - base.1), v))
                .collect();
            v.sort_by(|a, b| a.0.total_cmp(&b.0));
            return v.into_iter().find_map(|(_, v)| self.fits(seat, b, v).ok());
        }
        let r = self.t.base_radius;
        let tower = b == BuildingKind::Tower;
        for ring in 0..12 {
            // towers go to the front, the rest close to the Citadel and off the mining side
            let d = if tower {
                [
                    9., 10.5, 7.5, 12., 13.5, 6.5, 15., 16.5, 18., 19.5, 21., 22.5,
                ][ring]
            } else {
                6.8 + ring as f32 * 1.4
            };
            for k in 0..if tower { 9 } else { 13 } {
                let a = (k as f32 * 0.5).ceil() * if k % 2 == 0 { 0.26 } else { -0.26 };
                // a: 0 = towards the centre
                let (s, c) = (libm::sin(a as f64) as f32, libm::cos(a as f64) as f32);
                if let Ok(p) = self.fits(seat, b, self.to_world(seat, (d * s, d * c - r))) {
                    return Some(p);
                }
            }
        }
        None
    }
}

fn describe(o: &Order) -> String {
    match o {
        Order::Move { .. } => "move".into(),
        Order::Attack { .. } => "attack".into(),
        Order::Target { .. } => "target".into(),
        Order::Hold { .. } => "hold".into(),
        Order::Mine { .. } => "mine".into(),
        Order::Repair { .. } => "repair".into(),
        Order::Build { kind, .. } => format!("build {}", bname(*kind)),
        Order::Train { kind, .. } => format!("train {}", uname(*kind)),
        Order::Cancel { .. } => "cancel".into(),
        Order::Rally { .. } => "rally".into(),
        Order::Resign => "resign".into(),
    }
}
