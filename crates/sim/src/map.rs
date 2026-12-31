//! Map generation (one sector, turned N times) and the static lookup grids derived from it.
use ar_proto::{MapKind, MatchConfig, Wall};

/// splitmix64
#[derive(Clone)]
pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        mix(self.0)
    }
    pub fn f(&mut self) -> f32 {
        (self.next() >> 40) as f32 / 16_777_216.0
    }
    pub fn range(&mut self, a: f32, b: f32) -> f32 {
        a + (b - a) * self.f()
    }
    pub fn below(&mut self, n: usize) -> usize {
        ((self.next() >> 32) * n as u64 >> 32) as usize
    }
}
pub fn mix(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

pub const CELL: f32 = 2.0;
const PI: f64 = core::f64::consts::PI;
/// cells a unit can see in each direction (12 tiles)
pub const VR: usize = 6;
pub const VW: usize = 2 * VR + 1;
pub const NONE: u8 = 255;
pub const DIRS: [(i32, i32); 8] = [
    (1, 0),
    (-1, 0),
    (0, 1),
    (0, -1),
    (1, 1),
    (1, -1),
    (-1, 1),
    (-1, -1),
];

/// Everything that never changes during a match. World frame.
pub struct Terrain {
    pub n: usize,
    pub base_radius: f32,
    pub world_radius: f32,
    /// (cos, sin) that turns a sector's own frame into the world frame
    pub rot: Vec<(f32, f32)>,
    /// sector of each seat
    pub sector: Vec<u8>,
    pub walls: Vec<Wall>,
    /// sector * per_sector + index
    pub ores: Vec<(f32, f32, f32)>,
    pub vents: Vec<(f32, f32)>,
    /// centre first, then one per sector: between it and its clockwise neighbour
    pub relays: Vec<(f32, f32)>,
    /// cells per side; the world is [-w, w] on both axes
    pub w: usize,
    /// no ground unit can stand here (2-tile cells, with clearance)
    pub blocked: Vec<bool>,
    /// 1-tile cells for straight line tests
    fine: Vec<bool>,
    /// closest open cell for every cell
    pub open: Vec<u16>,
    wall_at: Vec<u32>,
    wall_ix: Vec<u16>,
    ore_at: Vec<u32>,
    ore_ix: Vec<u16>,
    view: Vec<[u16; VW]>,
    /// circle masks by sight radius in tiles
    disc: Vec<[u16; VW]>,
}

struct Sector {
    walls: Vec<Wall>,
    ores: Vec<(f32, f32, f32)>,
    vents: Vec<(f32, f32)>,
    relay: (f32, f32),
}

/// `a` is the angle from the own base's direction, positive towards the right hand (east).
fn polar(r: f32, a: f32) -> (f32, f32) {
    (
        r * libm::sin(a as f64) as f32,
        -r * libm::cos(a as f64) as f32,
    )
}
pub fn turn((c, s): (f32, f32), (x, y): (f32, f32)) -> (f32, f32) {
    (c * x - s * y, s * x + c * y)
}
pub fn unturn((c, s): (f32, f32), (x, y): (f32, f32)) -> (f32, f32) {
    (c * x + s * y, c * y - s * x)
}
pub fn hyp(x: f32, y: f32) -> f32 {
    (x * x + y * y).sqrt()
}
/// closest point on a wall's centre line
pub fn on_wall(w: &Wall, x: f32, y: f32) -> (f32, f32) {
    let (dx, dy) = (w.x2 - w.x1, w.y2 - w.y1);
    let q = dx * dx + dy * dy;
    let mut t = if q > 1e-9 {
        ((x - w.x1) * dx + (y - w.y1) * dy) / q
    } else {
        0.
    };
    if t < 0. {
        t = 0.
    } else if t > 1. {
        t = 1.
    }
    (w.x1 + dx * t, w.y1 + dy * t)
}
pub fn wall_dist(w: &Wall, x: f32, y: f32) -> f32 {
    let p = on_wall(w, x, y);
    hyp(x - p.0, y - p.1) - w.r
}
fn wall_gap(a: &Wall, b: &Wall) -> f32 {
    let mut m = f32::MAX;
    for i in 0..=8 {
        let t = i as f32 / 8.;
        let d = wall_dist(b, a.x1 + (a.x2 - a.x1) * t, a.y1 + (a.y2 - a.y1) * t) - a.r;
        if d < m {
            m = d
        }
    }
    for i in 0..=8 {
        let t = i as f32 / 8.;
        let d = wall_dist(a, b.x1 + (b.x2 - b.x1) * t, b.y1 + (b.y2 - b.y1) * t) - b.r;
        if d < m {
            m = d
        }
    }
    m
}
fn turn_wall(r: (f32, f32), w: &Wall) -> Wall {
    let (a, b) = (turn(r, (w.x1, w.y1)), turn(r, (w.x2, w.y2)));
    Wall {
        x1: a.0,
        y1: a.1,
        x2: b.0,
        y2: b.1,
        ..*w
    }
}

pub fn radii(n: usize) -> (f32, f32) {
    // distance between neighbours; two players face each other across the middle
    let d = [72., 62., 60., 58., 56., 55., 54.][n - 2];
    let r = (d / (2. * libm::sin(PI / n as f64))) as f32;
    (r, r + 14.)
}

fn arc(out: &mut Vec<Wall>, r: f32, a0: f32, a1: f32, th: f32, chasm: bool) {
    if (a1 - a0) * r < 0.5 {
        return;
    }
    let k = (((a1 - a0) * r / 6.) as usize).max(1);
    for i in 0..k {
        let p = polar(r, a0 + (a1 - a0) * i as f32 / k as f32);
        let q = polar(r, a0 + (a1 - a0) * (i + 1) as f32 / k as f32);
        out.push(Wall {
            x1: p.0,
            y1: p.1,
            x2: q.0,
            y2: q.1,
            r: th,
            chasm,
        });
    }
}

fn sector(kind: MapKind, n: usize, rng: &mut Rng) -> Sector {
    let (r, rw) = radii(n);
    let half = (PI / n as f64) as f32;
    let hand = if rng.next() & 1 == 0 { 1. } else { -1. };
    let rs = {
        let c = r * libm::cos(half as f64) as f32;
        if c > 0.72 * r {
            c
        } else {
            0.72 * r
        }
    };
    let relay = polar(rs, -half);
    let mut ores = vec![];
    let mut vents = vec![];
    // home: seven piles in an arc behind the Citadel, one vent beside it
    let skew = rng.range(-0.25, 0.25);
    for i in 0..7 {
        let a = skew + (i as f32 - 3.) * 0.42;
        let d = 7. + rng.range(-0.3, 0.5);
        ores.push((
            d * libm::sin(a as f64) as f32,
            -r - d * libm::cos(a as f64) as f32,
            900.,
        ));
    }
    vents.push((hand * (9.5 + rng.range(-0.5, 0.5)), -r + rng.range(1., 3.5)));
    // second field on the other side, a walk away
    let (nx, ny) = (
        -hand * (15. + rng.range(-0.8, 0.8)),
        -r + 8. + rng.range(-1., 1.5),
    );
    let t0 = rng.range(0., 6.28);
    for i in 0..4 {
        let a = (t0 + i as f32 * 1.05) as f64;
        ores.push((
            nx + 2.6 * libm::cos(a) as f32,
            ny + 2.6 * libm::sin(a) as f32,
            1000.,
        ));
    }
    vents.push((
        nx + 3.4 * libm::cos(t0 as f64 + 4.7) as f32,
        ny + 3.4 * libm::sin(t0 as f64 + 4.7) as f32,
    ));
    // rich field further in
    let ring = {
        let a = r - 17.;
        let b = rs - 7.;
        if a < b {
            a
        } else {
            b
        }
    };
    let (cx, cy) = polar(ring - 7.5, rng.range(-0.3, 0.3) * half);
    let t1 = rng.range(0., 6.28);
    for i in 0..4 {
        let a = (t1 + i as f32 * 1.05) as f64;
        ores.push((
            cx + 2.4 * libm::cos(a) as f32,
            cy + 2.4 * libm::sin(a) as f32,
            1500.,
        ));
    }
    vents.push((
        cx + 3.2 * libm::cos(t1 as f64 + 4.7) as f32,
        cy + 3.2 * libm::sin(t1 as f64 + 4.7) as f32,
    ));

    let mut walls: Vec<Wall> = vec![];
    let gates = |rng: &mut Rng| {
        let j = rng.range(-0.06, 0.06);
        (half * (-0.5 + j), half * (0.5 + j))
    };
    let edge = |a: f32, r0: f32, r1: f32, th: f32, chasm: bool| {
        let (p, q) = (polar(r0, a), polar(r1, a));
        Wall {
            x1: p.0,
            y1: p.1,
            x2: q.0,
            y2: q.1,
            r: th,
            chasm,
        }
    };
    let (loose, th) = match kind {
        MapKind::Foundry => (5, 1.1),
        MapKind::Gearworks => {
            let (g0, g1) = gates(rng);
            let w = (rng.range(3.6, 4.4) + 1.2) / ring;
            arc(&mut walls, ring, -half, g0 - w, 1.2, false);
            arc(&mut walls, ring, g0 + w, g1 - w, 1.2, false);
            arc(&mut walls, ring, g1 + w, half, 1.2, false);
            // between neighbours: a gate at the relay and a narrow flank route along the rim
            walls.push(edge(-half, rs + 7.5, rw - 7.8, 1.2, false));
            (3, 1.1)
        }
        MapKind::Causeway => {
            let (g0, g1) = gates(rng);
            let w = (rng.range(3.4, 3.9) + 2.) / ring;
            arc(&mut walls, ring, -half, g0 - w, 2., true);
            arc(&mut walls, ring, g0 + w, g1 - w, 2., true);
            arc(&mut walls, ring, g1 + w, half, 2., true);
            walls.push(edge(-half, rs + 6.5, rw, 2., true));
            (3, 1.6)
        }
    };
    // loose pieces: kept clear of everything that matters, and never closer than a gate to another wall
    let step = 2. * half;
    let rots: Vec<(f32, f32)> = (0..n)
        .map(|k| {
            let a = (step * k as f32) as f64;
            (libm::cos(a) as f32, libm::sin(a) as f32)
        })
        .collect();
    let mut placed = 0;
    for _ in 0..120 {
        if placed == loose {
            break;
        }
        let (px, py) = polar(rng.range(6., rw - 6.), rng.range(-half, half));
        let a = rng.range(0., 3.1416) as f64;
        let l = rng.range(1.5, 4.5);
        let (dx, dy) = (l * libm::cos(a) as f32, l * libm::sin(a) as f32);
        let w = Wall {
            x1: px - dx,
            y1: py - dy,
            x2: px + dx,
            y2: py + dy,
            r: th,
            chasm: kind == MapKind::Causeway,
        };
        let far = |x: f32, y: f32, d: f32| {
            rots.iter().all(|&t| {
                let p = turn(t, (x, y));
                wall_dist(&w, p.0, p.1) > d
            })
        };
        let ok = hyp(w.x1, w.y1) < rw - 7.5
            && hyp(w.x2, w.y2) < rw - 7.5
            && far(0., -r, 15.)
            && far(0., 0., 6.5)
            && far(relay.0, relay.1, 6.)
            && ores.iter().all(|o| far(o.0, o.1, 3.5))
            && vents.iter().all(|o| far(o.0, o.1, 4.5))
            && walls
                .iter()
                .all(|v| rots.iter().all(|&t| wall_gap(&w, &turn_wall(t, v)) > 6.5))
            && rots[1..]
                .iter()
                .all(|&t| wall_gap(&w, &turn_wall(t, &w)) > 6.5);
        if ok {
            walls.push(w);
            placed += 1;
        }
    }
    Sector {
        walls,
        ores,
        vents,
        relay,
    }
}

impl Terrain {
    pub fn new(cfg: &MatchConfig) -> Terrain {
        let mut rng = Rng(mix(cfg.seed ^ 0xA0_70_3A7A));
        // a layout that fails a check is thrown away and the next one drawn
        for _ in 0..40 {
            let t = Terrain::draw(cfg, &mut rng);
            if t.sound() {
                return t;
            }
        }
        Terrain::draw(cfg, &mut rng)
    }

    fn draw(cfg: &MatchConfig, rng: &mut Rng) -> Terrain {
        let n = cfg.players.clamp(2, ar_proto::MAX_PLAYERS) as usize;
        let s = sector(cfg.map, n, rng);
        let phi = rng.f() as f64 * 2. * PI;
        let rot: Vec<(f32, f32)> = (0..n)
            .map(|k| {
                let a = phi - 2. * PI * k as f64 / n as f64;
                (libm::cos(a) as f32, libm::sin(a) as f32)
            })
            .collect();
        let mut sector: Vec<u8> = (0..n as u8).collect();
        for i in (1..n).rev() {
            let j = rng.below(i + 1);
            sector.swap(i, j);
        }
        let (base_radius, world_radius) = radii(n);
        let mut relays = vec![(0., 0.)];
        let (mut walls, mut ores, mut vents) = (vec![], vec![], vec![]);
        for &r in &rot {
            walls.extend(s.walls.iter().map(|w| turn_wall(r, w)));
            ores.extend(s.ores.iter().map(|o| {
                let p = turn(r, (o.0, o.1));
                (p.0, p.1, o.2)
            }));
            vents.extend(s.vents.iter().map(|&v| turn(r, v)));
            relays.push(turn(r, s.relay));
        }
        let w = world_radius as usize + 4;
        let mut t = Terrain {
            n,
            base_radius,
            world_radius,
            rot,
            sector,
            walls,
            ores,
            vents,
            relays,
            w,
            blocked: vec![],
            fine: vec![],
            open: vec![],
            wall_at: vec![],
            wall_ix: vec![],
            ore_at: vec![],
            ore_ix: vec![],
            view: vec![],
            disc: vec![],
        };
        t.grids();
        t
    }

    fn grids(&mut self) {
        let w = self.w;
        let (mut at, mut ix) = (vec![0u32], vec![]);
        let (mut oat, mut oix) = (vec![0u32], vec![]);
        for c in 0..w * w {
            let (x, y) = self.centre(c);
            for (i, v) in self.walls.iter().enumerate() {
                if wall_dist(v, x, y) < 3. {
                    ix.push(i as u16)
                }
            }
            for (i, o) in self.ores.iter().enumerate() {
                if hyp(o.0 - x, o.1 - y) < 4. {
                    oix.push(i as u16)
                }
            }
            at.push(ix.len() as u32);
            oat.push(oix.len() as u32);
        }
        self.wall_at = at;
        self.wall_ix = ix;
        self.ore_at = oat;
        self.ore_ix = oix;
        self.blocked = (0..w * w)
            .map(|c| {
                let (x, y) = self.centre(c);
                hyp(x, y) > self.world_radius - 0.6
                    || self.walls_near(c).any(|v| wall_dist(v, x, y) < 1.)
            })
            .collect();
        let fw = 2 * w;
        let mut solid = vec![false; fw * fw];
        self.fine = vec![false; fw * fw];
        for i in 0..fw * fw {
            let (x, y) = (
                (i % fw) as f32 + 0.5 - w as f32,
                (i / fw) as f32 + 0.5 - w as f32,
            );
            let c = self.cell(x, y);
            let f = self.walls_near(c).any(|v| wall_dist(v, x, y) < 0.7);
            self.fine[i] = f;
            solid[i] = self
                .walls_near(c)
                .any(|v| !v.chasm && wall_dist(v, x, y) < 0.1);
        }
        // closest open cell, breadth first from all open cells
        let mut open = vec![u16::MAX; w * w];
        let mut q: Vec<usize> = vec![];
        for c in 0..w * w {
            if !self.blocked[c] {
                open[c] = c as u16;
                q.push(c)
            }
        }
        let mut h = 0;
        while h < q.len() {
            let c = q[h];
            h += 1;
            for d in DIRS {
                if let Some(m) = self.step_cell(c, d) {
                    if open[m] == u16::MAX {
                        open[m] = open[c];
                        q.push(m)
                    }
                }
            }
        }
        self.open = open;
        // what can be seen from each cell
        for r in 0..=12usize {
            let mut m = [0u16; VW];
            for (j, row) in m.iter_mut().enumerate() {
                for i in 0..VW {
                    let (dx, dy) = (i as f32 - VR as f32, j as f32 - VR as f32);
                    if (dx * dx + dy * dy) * CELL * CELL <= (r * r) as f32 {
                        *row |= 1 << i
                    }
                }
            }
            self.disc.push(m);
        }
        let any: Vec<(f32, f32, f32)> = self
            .walls
            .iter()
            .filter(|v| !v.chasm)
            .map(|v| {
                (
                    (v.x1 + v.x2) / 2.,
                    (v.y1 + v.y2) / 2.,
                    hyp(v.x2 - v.x1, v.y2 - v.y1) / 2. + v.r,
                )
            })
            .collect();
        self.view = (0..w * w)
            .map(|c| {
                let (x, y) = self.centre(c);
                let mut m = self.disc[12];
                if self.blocked[c] && hyp(x, y) > self.world_radius
                    || !any.iter().any(|b| hyp(b.0 - x, b.1 - y) < b.2 + 13.)
                {
                    return m;
                }
                for (j, row) in m.iter_mut().enumerate() {
                    for i in 0..VW {
                        if *row >> i & 1 == 0 {
                            continue;
                        }
                        let (dx, dy) =
                            ((i as f32 - VR as f32) * CELL, (j as f32 - VR as f32) * CELL);
                        let k = (hyp(dx, dy) * 1.4) as usize;
                        // the last bit is left out so that a wall's near face can be seen
                        for s in 1..k {
                            let f = s as f32 / k as f32;
                            let (px, py) = (x + dx * f + w as f32, y + dy * f + w as f32);
                            if px < 0. || py < 0. {
                                break;
                            }
                            let (a, b) = (px as usize, py as usize);
                            if a >= fw || b >= fw {
                                break;
                            }
                            if solid[b * fw + a] {
                                *row &= !(1 << i);
                                break;
                            }
                        }
                    }
                }
                m
            })
            .collect();
    }

    /// Every base, pile, vent and relay is connected and each base has room to build.
    fn sound(&self) -> bool {
        let f = self.field(self.cell(0., 0.));
        let ok = |x: f32, y: f32| {
            let c = self.cell(x, y);
            !self.blocked[c] && f[c] != NONE
        };
        self.ores.iter().all(|o| ok(o.0, o.1))
            && self.vents.iter().all(|o| ok(o.0, o.1))
            && self.relays.iter().all(|o| ok(o.0, o.1))
            && self.rot.iter().all(|&r| {
                let p = turn(r, (0., -self.base_radius));
                ok(p.0, p.1)
            })
            && self
                .ores
                .iter()
                .chain(
                    self.vents
                        .iter()
                        .map(|v| (v.0, v.1, 0.))
                        .collect::<Vec<_>>()
                        .iter(),
                )
                .all(|o| self.walls.iter().all(|w| wall_dist(w, o.0, o.1) > 3.))
    }

    pub fn centre(&self, c: usize) -> (f32, f32) {
        (
            (c % self.w) as f32 * CELL + 1. - self.w as f32,
            (c / self.w) as f32 * CELL + 1. - self.w as f32,
        )
    }
    pub fn cell(&self, x: f32, y: f32) -> usize {
        let lim = self.w as i32 - 1;
        let f = |v: f32| (((v + self.w as f32) / CELL) as i32).clamp(0, lim) as usize;
        f(y) * self.w + f(x)
    }
    pub fn step_cell(&self, c: usize, (dx, dy): (i32, i32)) -> Option<usize> {
        let (x, y) = ((c % self.w) as i32 + dx, (c / self.w) as i32 + dy);
        (x >= 0 && y >= 0 && x < self.w as i32 && y < self.w as i32)
            .then(|| y as usize * self.w + x as usize)
    }
    pub fn walls_near(&self, c: usize) -> impl Iterator<Item = &Wall> {
        self.wall_ix[self.wall_at[c] as usize..self.wall_at[c + 1] as usize]
            .iter()
            .map(|&i| &self.walls[i as usize])
    }
    pub fn ores_near(&self, c: usize) -> &[u16] {
        &self.ore_ix[self.ore_at[c] as usize..self.ore_at[c + 1] as usize]
    }
    pub fn wall_clear(&self, x: f32, y: f32, d: f32) -> bool {
        self.walls.iter().all(|w| wall_dist(w, x, y) >= d)
    }

    /// Can a ground unit walk straight from a to b?
    pub fn clear(&self, x0: f32, y0: f32, x1: f32, y1: f32) -> bool {
        let (dx, dy) = (x1 - x0, y1 - y0);
        let k = hyp(dx, dy) as usize + 1;
        let (fw, o) = (2 * self.w, self.w as f32);
        for i in 1..=k {
            let f = i as f32 / k as f32;
            let (a, b) = ((x0 + dx * f + o) as usize, (y0 + dy * f + o) as usize);
            if a >= fw || b >= fw || self.fine[b * fw + a] {
                return false;
            }
        }
        true
    }

    pub fn sight(&self, c: usize, r: f32, air: bool) -> [u16; VW] {
        let mut m = self.disc[(r as usize).min(12)];
        if !air {
            for (a, b) in m.iter_mut().zip(&self.view[c]) {
                *a &= *b
            }
        }
        m
    }

    /// Direction to walk from each cell to reach `goal` (bucket queue Dijkstra over open cells).
    pub fn field(&self, goal: usize) -> Vec<u8> {
        let w = self.w as i32;
        let mut dir = vec![NONE; self.w * self.w];
        let mut dist = vec![u16::MAX; self.w * self.w];
        let off: [i32; 8] = core::array::from_fn(|k| DIRS[k].0 + DIRS[k].1 * w);
        let mut ring: [Vec<u32>; 8] = Default::default();
        dist[goal] = 0;
        dir[goal] = 8;
        ring[0].push(goal as u32);
        let (mut left, mut v) = (1usize, 0u16);
        while left > 0 {
            let b = (v & 7) as usize;
            while let Some(c) = ring[b].pop() {
                left -= 1;
                let c = c as i32;
                if dist[c as usize] != v {
                    continue;
                }
                let (cx, cy) = (c % w, c / w);
                if cx == 0 || cy == 0 || cx == w - 1 || cy == w - 1 {
                    continue;
                }
                for k in 0..8 {
                    let m = (c + off[k]) as usize;
                    let nv = v + if k < 4 { 5 } else { 7 };
                    if self.blocked[m] || nv >= dist[m] {
                        continue;
                    }
                    if k > 3
                        && (self.blocked[(c + DIRS[k].0) as usize]
                            || self.blocked[(c + DIRS[k].1 * w) as usize])
                    {
                        continue;
                    }
                    dist[m] = nv;
                    // opposite direction leads back towards the goal
                    dir[m] = [1, 0, 3, 2, 7, 6, 5, 4][k];
                    ring[(nv & 7) as usize].push(m as u32);
                    left += 1;
                }
            }
            v = v.wrapping_add(1);
        }
        // units squeezed against a wall stand on a blocked cell: lead them out
        for c in 0..dir.len() {
            if !self.blocked[c] {
                continue;
            }
            let mut best = u16::MAX;
            for (k, &d) in DIRS.iter().enumerate() {
                if let Some(m) = self.step_cell(c, d) {
                    if !self.blocked[m] && dist[m] < best {
                        best = dist[m];
                        dir[c] = k as u8
                    }
                }
            }
        }
        dir
    }
}
