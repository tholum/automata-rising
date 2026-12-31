//! Simple test bots. They only use what a script gets: the fogged `View` and the `MapInfo`.
use ar_proto::*;
use BuildingKind as B;
use UnitKind as U;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Style {
    Rifle,
    Rush,
    Tank,
    Relay,
}
impl Style {
    pub const ALL: [Style; 4] = [Style::Rifle, Style::Rush, Style::Tank, Style::Relay];
    pub fn name(self) -> &'static str {
        match self {
            Style::Rifle => "rifle",
            Style::Rush => "rush",
            Style::Tank => "tank",
            Style::Relay => "relay",
        }
    }
}

pub struct Bot {
    pub style: Style,
    map: MapInfo,
    attacking: bool,
    rng: u64,
    prey: usize,
    prey_until: u32,
    wave: u16,
}

fn d(ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    ((ax - bx) * (ax - bx) + (ay - by) * (ay - by)).sqrt()
}
fn steam(k: U) -> u16 {
    ar_sim::defs::unit(k).steam
}

impl Bot {
    pub fn new(style: Style, map: MapInfo, seed: u64) -> Bot {
        Bot {
            style,
            map,
            attacking: false,
            rng: seed | 1,
            prey: 0,
            prey_until: 0,
            wave: 6,
        }
    }
    pub fn mood(&self) -> String {
        format!(
            "{}{}",
            if self.attacking { "ATT" } else { "def" },
            self.wave
        )
    }
    fn roll(&mut self, n: u64) -> u64 {
        self.rng ^= self.rng << 13;
        self.rng ^= self.rng >> 7;
        self.rng ^= self.rng << 17;
        (self.rng >> 20) % n
    }

    pub fn think(&mut self, v: &View) -> Vec<Order> {
        let mut out = vec![];
        if v.tick % 5 != 0 || !v.players[0].alive {
            return out;
        }
        let r = self.map.base_radius;
        let count = |k: B| v.buildings.iter().filter(|b| b.kind == k).count();
        let done = |k: B| v.buildings.iter().any(|b| b.kind == k && b.built >= 1.);
        let tinkers: Vec<&UnitView> = v.units.iter().filter(|u| u.kind == U::Tinker).collect();
        let army: Vec<&UnitView> = v.units.iter().filter(|u| u.kind != U::Tinker).collect();
        let (mut brass, mut aether) = (v.brass, v.aether);
        let constructing = tinkers
            .iter()
            .filter(|t| t.state.as_deref() == Some("build"))
            .count();

        // unfinished buildings without hands, badly hurt ones
        let hands = tinkers
            .iter()
            .filter(|t| t.state.as_deref() == Some("repair"))
            .count();
        if v.tick % 20 == 0 {
            if let Some(b) = v
                .buildings
                .iter()
                .find(|b| b.built < 1. || b.hp < b.max_hp * 0.6)
            {
                if hands < 2 {
                    if let Some(t) = tinkers
                        .iter()
                        .filter(|t| t.state.as_deref() == Some("mine"))
                        .min_by(|a, c| d(a.x, a.y, b.x, b.y).total_cmp(&d(c.x, c.y, b.x, b.y)))
                    {
                        out.push(Order::Repair {
                            units: vec![t.id],
                            target: b.id,
                        })
                    }
                }
            }
            let idle: Vec<u32> = tinkers
                .iter()
                .filter(|t| t.state.as_deref() == Some("idle"))
                .map(|t| t.id)
                .collect();
            if !idle.is_empty() {
                out.push(Order::Mine {
                    units: idle,
                    ore: None,
                })
            }
        }

        // attacked while weak: guns first
        let foes: u16 = v
            .enemy_units
            .iter()
            .filter(|e| {
                e.kind != U::Tinker && v.buildings.iter().any(|b| d(e.x, e.y, b.x, b.y) < 14.)
            })
            .map(|e| steam(e.kind))
            .sum();
        let alarm = self.style != Style::Rush
            && foes > 1
            && foes + 2 > army.iter().map(|u| steam(u.kind)).sum();

        // what to build next
        let nt = tinkers.len();
        let plan: &[(B, usize, usize)] = match self.style {
            // (building, how many, from this many tinkers on)
            Style::Rush => &[
                (B::Barracks, 1, 0),
                (B::Barracks, 2, 0),
                (B::Barracks, 3, 9),
                (B::Barracks, 4, 11),
                (B::Pump, 1, 12),
                (B::Works, 1, 13),
                (B::Works, 2, 15),
            ],
            Style::Rifle => &[
                (B::Barracks, 1, 6),
                (B::Barracks, 2, 9),
                (B::Barracks, 3, 12),
                (B::Barracks, 4, 13),
            ],
            Style::Tank => &[
                (B::Barracks, 1, 8),
                (B::Pump, 1, 9),
                (B::Works, 1, 10),
                (B::Tower, 1, 10),
                (B::Pump, 2, 13),
                (B::Works, 2, 14),
                (B::Tower, 2, 14),
                (B::Works, 3, 16),
            ],
            Style::Relay => &[
                (B::Barracks, 1, 6),
                (B::Barracks, 2, 9),
                (B::Pump, 1, 11),
                (B::Works, 1, 12),
                (B::Pump, 2, 13),
                (B::Works, 2, 14),
                (B::Skydock, 1, 15),
            ],
        };
        let cap_t = match self.style {
            Style::Rush => {
                if v.tick < 1500 {
                    11
                } else {
                    16
                }
            }
            Style::Rifle => 14,
            Style::Tank => 18,
            Style::Relay => 15,
        };
        let room = v.steam_cap as i32 - v.steam_used as i32;
        let boiler_due =
            room < if self.style == Style::Rush {
                3 + v.steam_cap as i32 / 10
            } else {
                5 + v.steam_cap as i32 / 8
            } && v.steam_cap < 60
                && !v
                    .buildings
                    .iter()
                    .any(|b| b.kind == B::Boiler && b.built < 1.)
                && (done(B::Barracks) || count(B::Barracks) > 0);
        let mut saving = 0.;
        if constructing == 0 && !(alarm && done(B::Barracks)) {
            let want = if boiler_due {
                Some(B::Boiler)
            } else {
                plan.iter()
                    .find(|p| {
                        count(p.0) < p.1
                            && nt >= p.2
                            && (matches!(p.0, B::Barracks | B::Pump) || done(B::Barracks))
                    })
                    .map(|p| p.0)
            };
            if let Some(k) = want {
                let c = ar_sim::defs::building(k);
                if brass >= c.brass && aether >= c.aether {
                    out.push(Order::Build {
                        kind: k,
                        x: None,
                        y: None,
                        unit: None,
                    });
                    brass -= c.brass;
                    aether -= c.aether
                } else if aether >= c.aether {
                    saving = c.brass
                }
            }
        }
        if nt < cap_t
            && !(alarm && done(B::Barracks))
            && v.buildings
                .iter()
                .any(|b| b.kind == B::Citadel && b.queue.is_empty())
            && brass >= 50.
            && (saving == 0. || nt < 8 && self.style != Style::Rush)
        {
            out.push(Order::Train {
                kind: U::Tinker,
                count: 1,
                building: None,
            });
            brass -= 50.
        }
        for b in &v.buildings {
            if b.built < 1. || b.queue.len() > 1 {
                continue;
            }
            let pick = match (b.kind, self.style) {
                (B::Barracks, Style::Relay) => {
                    if aether > 60. && self.roll(2) == 0 {
                        U::Furnace
                    } else {
                        U::Rifleman
                    }
                }
                (B::Barracks, Style::Tank) => {
                    if alarm || army.iter().filter(|u| u.kind == U::Rifleman).count() < 6 {
                        U::Rifleman
                    } else {
                        continue;
                    }
                }
                (B::Barracks, Style::Rush) => {
                    if aether > 40. && self.roll(3) == 0 {
                        U::Furnace
                    } else {
                        U::Rifleman
                    }
                }
                (B::Barracks, _) => U::Rifleman,
                (B::Works, Style::Tank) => {
                    if self.roll(5) < 3 {
                        U::Tank
                    } else {
                        U::Walker
                    }
                }
                (B::Works, _) => {
                    if self.roll(3) == 0 {
                        U::Tank
                    } else {
                        U::Walker
                    }
                }
                (B::Skydock, _) => {
                    if army.len() > 12 && army.iter().filter(|u| u.kind == U::Gyro).count() < 3 {
                        U::Gyro
                    } else {
                        continue;
                    }
                }
                _ => continue,
            };
            let c = ar_sim::defs::unit(pick);
            let saving = if self.style == Style::Rush {
                0.
            } else {
                saving
            };
            if brass - saving >= c.brass && aether >= c.aether {
                out.push(Order::Train {
                    kind: pick,
                    count: 1,
                    building: Some(b.id),
                });
                brass -= c.brass;
                aether -= c.aether
            }
        }

        self.fight(v, &army, r, alarm, &mut out);
        out
    }

    fn fight(&mut self, v: &View, army: &[&UnitView], r: f32, alarm: bool, out: &mut Vec<Order>) {
        if v.tick % 10 != 0 || army.is_empty() {
            return;
        }
        // home in danger?
        let near = |x: f32, y: f32| v.buildings.iter().any(|b| d(x, y, b.x, b.y) < 11.);
        let danger: Vec<&UnitView> = v.enemy_units.iter().filter(|e| near(e.x, e.y)).collect();
        let strength: u16 = army.iter().map(|u| steam(u.kind)).sum();
        let free = |u: &&&UnitView| {
            matches!(
                u.state.as_deref(),
                Some("idle") | Some("move") | Some("attack")
            )
        };
        if alarm && !self.attacking {
            // outnumbered: stay under the Citadel's gun
            let ids: Vec<u32> = army
                .iter()
                .filter(|u| d(u.x, u.y, 0., -r) > 5.5 && u.state.as_deref() != Some("move"))
                .map(|u| u.id)
                .collect();
            if !ids.is_empty() {
                out.push(Order::Move {
                    units: ids,
                    x: 0.,
                    y: -r + 3.8,
                })
            }
            return;
        }
        if !danger.is_empty() && !(self.attacking && self.style == Style::Rush) {
            let e = danger
                .iter()
                .min_by(|a, b| d(a.x, a.y, 0., -r).total_cmp(&d(b.x, b.y, 0., -r)))
                .unwrap();
            let ids: Vec<u32> = army
                .iter()
                .filter(free)
                .filter(|u| {
                    d(u.x, u.y, e.x, e.y) > 5. && (!self.attacking || d(u.x, u.y, 0., -r) < 40.)
                })
                .map(|u| u.id)
                .collect();
            if !ids.is_empty() {
                out.push(Order::Attack {
                    units: ids,
                    x: e.x,
                    y: e.y,
                })
            }
            if !self.attacking {
                return;
            }
        }
        let late = v.tick > 3900;
        let (go, stop) = match self.style {
            Style::Rush => (self.wave, 1),
            Style::Rifle => (22, 8),
            Style::Tank => (30, 9),
            Style::Relay => (if late { 28 } else { 36 }, 12),
        };
        if self.attacking && self.style == Style::Rush {
            // break off when outgunned, come back with more
            let n = army.len() as f32;
            let (cx, cy) = (
                army.iter().map(|u| u.x).sum::<f32>() / n,
                army.iter().map(|u| u.y).sum::<f32>() / n,
            );
            let foes: u16 = v
                .enemy_units
                .iter()
                .filter(|e| e.kind != U::Tinker && d(e.x, e.y, cx, cy) < 13.)
                .map(|e| steam(e.kind))
                .sum();
            if foes > strength {
                self.attacking = false;
                self.wave = (strength + 5).max(foes + 4).min(40);
                out.push(Order::Move {
                    units: army.iter().map(|u| u.id).collect(),
                    x: 0.,
                    y: -r + 6.,
                });
                return;
            }
        }
        if self.attacking && strength < stop {
            self.attacking = false;
            self.wave = (self.wave + 6).min(40)
        }
        if !self.attacking && (strength >= go || v.steam_used + 3 > 60) {
            self.attacking = true
        }
        // hold relays with a part of the army
        let squads = match self.style {
            Style::Relay => 2,
            Style::Rush if v.tick < 2000 => 0,
            _ => 1,
        };
        let mut left: Vec<&UnitView> = army.to_vec();
        let mut relays: Vec<&RelayView> = v.relays.iter().collect();
        relays.sort_by(|a, b| d(a.x, a.y, 0., -r).total_cmp(&d(b.x, b.y, 0., -r)));
        if v.tick > 500 {
            for (k, rel) in relays.iter().take(squads).enumerate() {
                let size = if self.style == Style::Relay {
                    if self.attacking {
                        3
                    } else {
                        [7, 6][k]
                    }
                } else {
                    2
                };
                if left.len() < size + if self.style == Style::Relay { 0 } else { 6 } {
                    break;
                }
                left.sort_by(|a, b| {
                    d(a.x, a.y, rel.x, rel.y).total_cmp(&d(b.x, b.y, rel.x, rel.y))
                });
                let mut squad: Vec<&UnitView> = vec![];
                left.retain(|u| {
                    if squad.len() < size && u.kind != U::Gyro {
                        squad.push(u);
                        false
                    } else {
                        true
                    }
                });
                let ids: Vec<u32> = squad
                    .iter()
                    .filter(|u| {
                        d(u.x, u.y, rel.x, rel.y) > 4. && u.state.as_deref() != Some("attack")
                    })
                    .map(|u| u.id)
                    .collect();
                if !ids.is_empty() {
                    out.push(Order::Attack {
                        units: ids,
                        x: rel.x,
                        y: rel.y,
                    })
                }
            }
        }
        if self.attacking {
            // reinforcements leave in groups, not one by one
            let home = left.iter().filter(|u| d(u.x, u.y, 0., -r) < 15.).count();
            if home < 4 && home < left.len() {
                left.retain(|u| d(u.x, u.y, 0., -r) >= 15.)
            }
            if self.prey == 0 || !v.players[self.prey].alive || v.tick > self.prey_until {
                // mostly the nearest one, but not always the same side
                let mut best = (f32::MAX, 0);
                for (i, p) in v.players.iter().enumerate().skip(1) {
                    if p.alive {
                        let s = d(p.base_x, p.base_y, 0., -r) + self.roll(25) as f32
                            - p.points as f32 * 0.05;
                        if s < best.0 {
                            best = (s, i)
                        }
                    }
                }
                self.prey = best.1;
                self.prey_until = v.tick + 1200;
            }
            let p = &v.players[self.prey];
            // gather before the last stretch
            let n = left.len().max(1) as f32;
            let (cx, cy) = (
                left.iter().map(|u| u.x).sum::<f32>() / n,
                left.iter().map(|u| u.y).sum::<f32>() / n,
            );
            let dist = d(cx, cy, p.base_x, p.base_y);
            let spread = left.iter().map(|u| d(u.x, u.y, cx, cy)).sum::<f32>() / n;
            let ids: Vec<u32> = left
                .iter()
                .filter(|u| {
                    u.state.as_deref() != Some("attack") && d(u.x, u.y, p.base_x, p.base_y) > 5.
                })
                .map(|u| u.id)
                .collect();
            if spread > if self.style == Style::Rush { 5. } else { 9. }
                && dist > 20.
                && v.tick % 40 == 0
            {
                out.push(Order::Attack {
                    units: left.iter().map(|u| u.id).collect(),
                    x: cx,
                    y: cy,
                })
            } else if !ids.is_empty() && (v.tick % 40 != 10 || dist < 24.) {
                out.push(Order::Attack {
                    units: ids,
                    x: p.base_x,
                    y: p.base_y,
                })
            }
        } else {
            let (hx, hy) = (0., -r + if strength < 8 { 5. } else { 11. });
            let ids: Vec<u32> = left
                .iter()
                .filter(|u| {
                    d(u.x, u.y, hx, hy) > if strength < 8 { 4. } else { 9. }
                        && !(u.state.as_deref() == Some("attack") && d(u.x, u.y, hx, hy) < 20.)
                })
                .map(|u| u.id)
                .collect();
            if !ids.is_empty() {
                out.push(Order::Attack {
                    units: ids,
                    x: hx,
                    y: hy,
                })
            }
        }
    }
}
