use ar_proto::*;
use ar_sim::{defs, map::Rng, Sim};

fn cfg(map: MapKind, players: u8, seed: u64) -> MatchConfig {
    MatchConfig {
        rules: RULES_VERSION,
        seed,
        map,
        players,
    }
}
fn so(seat: u8, order: Order) -> SeatOrder {
    SeatOrder { seat, order }
}

/// Legal and illegal orders at random, from what each seat sees.
fn noise(sim: &Sim, rng: &mut Rng, wild: bool) -> Vec<SeatOrder> {
    let n = sim.config().players;
    let mut out = vec![];
    for seat in 0..n {
        let v = sim.view(seat);
        for _ in 0..rng.below(4) {
            let c = |rng: &mut Rng| {
                if wild && rng.below(6) == 0 {
                    [
                        f32::NAN,
                        f32::INFINITY,
                        -f32::INFINITY,
                        1e30,
                        -1e30,
                        f32::MIN_POSITIVE,
                        f32::MAX,
                    ][rng.below(7)]
                } else {
                    rng.range(-90., 90.)
                }
            };
            let (x, y) = (c(rng), c(rng));
            let id = |rng: &mut Rng| {
                if wild && rng.below(4) == 0 {
                    [0, u32::MAX, 1 << 31, 9999][rng.below(4)]
                } else {
                    rng.below(80) as u32
                }
            };
            let units: Vec<u32> = if rng.below(3) == 0 {
                (0..rng.below(300)).map(|_| id(rng)).collect()
            } else {
                v.units
                    .iter()
                    .map(|u| u.id)
                    .filter(|k| k % 3 == rng.0 as u32 % 3)
                    .collect()
            };
            let b = BuildingKind::ALL[rng.below(7)];
            let some = rng.below(2) == 0;
            let order = match rng.below(if wild { 11 } else { 10 }) {
                0 => Order::Move { units, x, y },
                1 | 2 => Order::Attack { units, x, y },
                3 => Order::Target {
                    units,
                    target: id(rng),
                },
                4 => Order::Hold { units },
                5 => Order::Mine {
                    units,
                    ore: some.then(|| id(rng)),
                },
                6 => Order::Repair {
                    units,
                    target: id(rng),
                },
                7 => Order::Build {
                    kind: b,
                    x: some.then_some(x),
                    y: some.then_some(y),
                    unit: wild.then(|| id(rng)),
                },
                8 => Order::Train {
                    kind: UnitKind::ALL[rng.below(6)],
                    count: rng.below(256) as u8,
                    building: None,
                },
                9 => Order::Rally {
                    building: None,
                    x,
                    y,
                },
                _ => Order::Cancel { building: id(rng) },
            };
            out.push(so(seat, order));
        }
        // keep things growing
        if sim.tick() % 50 == 0 {
            out.push(so(
                seat,
                Order::Build {
                    kind: [
                        BuildingKind::Barracks,
                        BuildingKind::Boiler,
                        BuildingKind::Pump,
                        BuildingKind::Works,
                        BuildingKind::Skydock,
                        BuildingKind::Tower,
                    ][rng.below(6)],
                    x: None,
                    y: None,
                    unit: None,
                },
            ));
        }
        if sim.tick() % 30 == 0 {
            for kind in UnitKind::ALL {
                out.push(so(
                    seat,
                    Order::Train {
                        kind: *kind,
                        count: 1,
                        building: None,
                    },
                ))
            }
            out.push(so(
                seat,
                Order::Mine {
                    units: v
                        .units
                        .iter()
                        .filter(|u| u.state.as_deref() == Some("idle"))
                        .map(|u| u.id)
                        .collect(),
                    ore: None,
                },
            ))
        }
    }
    out
}

#[test]
fn same_orders_same_hash_and_snapshots_restore() {
    for (k, map) in MapKind::ALL.iter().enumerate() {
        let c = cfg(*map, [2, 5, 8][k], 40 + k as u64);
        let (mut a, mut rng) = (Sim::new(&c), Rng(9));
        let (mut b, mut restored) = (Sim::new(&c), None::<Sim>);
        for t in 0..2500 {
            let o = noise(&a, &mut rng, false);
            // the text form of the orders must do the same
            let text: Vec<SeatOrder> =
                serde_json::from_str(&serde_json::to_string(&o).unwrap()).unwrap();
            a.step(&o);
            b.step(&text);
            if let Some(r) = &mut restored {
                r.step(&o)
            }
            if t % 311 == 310 {
                restored = Some(postcard::from_bytes(&postcard::to_allocvec(&a).unwrap()).unwrap())
            }
            if t % 20 == 0 {
                assert_eq!(a.hash(), b.hash(), "{map:?} tick {t}");
                if let Some(r) = &restored {
                    assert_eq!(a.hash(), r.hash(), "restored {map:?} tick {t}");
                    assert_eq!(
                        serde_json::to_string(&a.view(0)).unwrap(),
                        serde_json::to_string(&r.view(0)).unwrap()
                    )
                }
            }
        }
    }
}

/// JSON.stringify(-0) is "0" in JavaScript, so both must do the same.
#[test]
fn minus_zero_is_zero() {
    let (mut a, mut b) = (
        Sim::new(&cfg(MapKind::Foundry, 2, 1)),
        Sim::new(&cfg(MapKind::Foundry, 2, 1)),
    );
    let units = vec![2, 3, 4];
    a.step(&[so(
        0,
        Order::Move {
            units: units.clone(),
            x: -0.,
            y: -0.,
        },
    )]);
    b.step(&[so(
        0,
        Order::Move {
            units,
            x: 0.,
            y: 0.,
        },
    )]);
    assert_eq!(a.hash(), b.hash());
}

#[test]
fn hostile_orders_never_panic() {
    for seed in 0..6 {
        let mut s = Sim::new(&cfg(MapKind::ALL[seed as usize % 3], 2 + seed as u8, seed));
        let mut rng = Rng(seed);
        for _ in 0..1500 {
            let mut o = noise(&s, &mut rng, true);
            o.push(so(200, Order::Resign));
            s.step(&o);
            for seat in 0..s.config().players {
                for u in s.view(seat).units {
                    assert!(u.x.is_finite() && u.y.is_finite() && u.hp.is_finite())
                }
            }
            for b in BuildingKind::ALL {
                s.can_place(rng.below(9) as u8, *b, f32::NAN, 1e38);
            }
        }
    }
}

fn near(a: f32, b: f32) -> bool {
    (a - b).abs() < 2e-3
}

#[test]
fn every_seat_gets_the_same_map() {
    for map in MapKind::ALL {
        for n in 2..=8 {
            for seed in 0..12 {
                let s = Sim::new(&cfg(*map, n, seed));
                let a = s.map_info(0);
                assert!(
                    a.ores.len() == 15 * n as usize
                        && a.vents.len() == 3 * n as usize
                        && a.relays.len() == 1 + n as usize
                );
                for seat in 0..n {
                    let b = s.map_info(seat);
                    for (p, q) in a.walls.iter().zip(&b.walls) {
                        assert!(
                            near(p.x1, q.x1)
                                && near(p.y1, q.y1)
                                && near(p.x2, q.x2)
                                && near(p.y2, q.y2)
                                && p.r == q.r
                                && p.chasm == q.chasm
                        )
                    }
                    for (p, q) in a.ores.iter().zip(&b.ores) {
                        assert!(
                            near(p.x, q.x)
                                && near(p.y, q.y)
                                && p.amount == q.amount
                                && p.id == q.id
                        )
                    }
                    for (p, q) in a
                        .vents
                        .iter()
                        .zip(&b.vents)
                        .chain(a.relays.iter().zip(&b.relays))
                    {
                        assert!(near(p.x, q.x) && near(p.y, q.y))
                    }
                    let v = s.view(seat);
                    assert!(
                        near(v.players[0].base_x, 0.) && near(v.players[0].base_y, -a.base_radius)
                    );
                    // opponents are counted clockwise: the first one is on the left
                    if n > 2 {
                        assert!(v.players[1].base_x < 0.)
                    }
                    for (p, q) in v.players.iter().zip(&s.view(0).players) {
                        assert!(near(p.base_x, q.base_x) && near(p.base_y, q.base_y))
                    }
                    for k in 0..v.relays.len() {
                        assert!(
                            near(v.relays[k].x, a.relays[k].x)
                                && near(v.relays[k].y, a.relays[k].y)
                        )
                    }
                    for (p, q) in v.units.iter().zip(&s.view(0).units) {
                        assert!(near(p.x, q.x) && near(p.y, q.y) && p.id == q.id)
                    }
                }
            }
        }
    }
}

#[test]
fn maps_are_connected_and_have_room() {
    for map in MapKind::ALL {
        for n in 2..=8 {
            for seed in 0..12 {
                let c = cfg(*map, n, 1000 + seed);
                let s = Sim::new(&c);
                let t = ar_sim::map::Terrain::new(&c);
                let f = t.field(t.cell(0., 0.));
                let m = s.world_map();
                for p in s
                    .bases()
                    .iter()
                    .map(|p| (p.x, p.y))
                    .chain(m.ores.iter().map(|o| (o.x, o.y)))
                    .chain(m.vents.iter().chain(&m.relays).map(|p| (p.x, p.y)))
                {
                    assert!(
                        f[t.cell(p.0, p.1)] <= 8,
                        "{map:?} {n} {seed}: {p:?} cut off"
                    )
                }
                // barracks-sized sites near the base, greedily and with the required gaps
                let r = m.base_radius;
                let mut sites: Vec<(f32, f32)> = vec![];
                for i in -14..=14 {
                    for j in -12..=16 {
                        let (x, y) = (i as f32 * 1.2, j as f32 * 1.2 - r);
                        if x * x + (y + r) * (y + r) < 17. * 17.
                            && s.can_place(0, BuildingKind::Barracks, x, y)
                            && sites.iter().all(|q| {
                                ((q.0 - x).powi(2) + (q.1 - y).powi(2)).sqrt()
                                    >= 2. * defs::building(BuildingKind::Barracks).r + defs::GAP
                            })
                        {
                            sites.push((x, y))
                        }
                    }
                }
                assert!(
                    sites.len() >= 8,
                    "{map:?} {n} {seed}: only {} sites",
                    sites.len()
                );
            }
        }
    }
}

/// Units really arrive everywhere, not only on the path grid.
#[test]
fn a_tinker_reaches_every_pile() {
    for map in MapKind::ALL {
        for (n, seed) in [(2, 5), (3, 6), (4, 7), (6, 8), (8, 9)] {
            let mut s = Sim::new(&cfg(*map, n, seed));
            let ores = s.map_info(0).ores;
            let ids: Vec<u32> = s.view(0).units.iter().map(|u| u.id).collect();
            for (k, group) in ores[7..15].chunks(4).enumerate() {
                s.step(&[so(
                    0,
                    Order::Move {
                        units: vec![ids[k]],
                        x: group[0].x + 1.5,
                        y: group[0].y,
                    },
                )]);
                for _ in 0..450 {
                    s.step(&[])
                }
                let u = s
                    .view(0)
                    .units
                    .into_iter()
                    .find(|u| u.id == ids[k])
                    .unwrap();
                assert!(
                    (u.x - group[0].x).hypot(u.y - group[0].y) < 5.,
                    "{map:?} {n}: stuck at {} {}",
                    u.x,
                    u.y
                );
            }
            // across the whole map, through all gates
            let v = s.view(0);
            let p = &v.players[n as usize / 2];
            s.step(&[so(
                0,
                Order::Move {
                    units: vec![ids[4]],
                    x: p.base_x,
                    y: p.base_y + 5.,
                },
            )]);
            let mut best = f32::MAX;
            for _ in 0..900 {
                s.step(&[]);
                if let Some(u) = s.view(0).units.iter().find(|u| u.id == ids[4]) {
                    best = best.min((u.x - p.base_x).hypot(u.y - p.base_y))
                }
            }
            assert!(best < 12., "{map:?} {n}: got within {best}");
        }
    }
}

#[test]
fn fog_and_private_ids() {
    let mut s = Sim::new(&cfg(MapKind::Foundry, 4, 3));
    let mut rng = Rng(4);
    let mut last = vec![0u32; 4];
    for _ in 0..2500 {
        // seat 0 only gets on with its economy, the others are busy
        let o: Vec<SeatOrder> = noise(&s, &mut rng, false);
        s.step(&o);
        for seat in 0..4u8 {
            let v = s.view(seat);
            // ids are handed out without gaps, so they tell nothing about what others make
            let max = v
                .units
                .iter()
                .chain(&v.enemy_units)
                .map(|u| u.id)
                .chain(v.buildings.iter().chain(&v.enemy_buildings).map(|b| b.id))
                .max()
                .unwrap_or(0);
            let ready = v
                .events
                .iter()
                .filter(|e| matches!(e, Event::UnitReady { .. } | Event::UnitLost { .. }))
                .count() as u32;
            let new = max.saturating_sub(last[seat as usize]);
            let shown = v
                .units
                .iter()
                .chain(&v.enemy_units)
                .filter(|u| u.id > last[seat as usize])
                .count()
                + v.buildings
                    .iter()
                    .chain(&v.enemy_buildings)
                    .filter(|b| b.id > last[seat as usize])
                    .count();
            assert!(new <= shown as u32 + ready, "gap in ids");
            last[seat as usize] = last[seat as usize].max(max);
            assert!(v
                .enemy_units
                .iter()
                .all(|u| u.owner != 0 && u.state.is_none() && u.cooldown.is_none()));
            assert!(v
                .enemy_buildings
                .iter()
                .all(|b| b.owner != 0 && b.queue.is_empty()));
            // everything shown is within sight of something own
            let eyes: Vec<(f32, f32, f32)> = v
                .units
                .iter()
                .map(|u| (u.x, u.y, defs::unit(u.kind).sight))
                .chain(
                    v.buildings
                        .iter()
                        .map(|b| (b.x, b.y, defs::building(b.kind).sight)),
                )
                .collect();
            for u in &v.enemy_units {
                assert!(eyes
                    .iter()
                    .any(|e| (e.0 - u.x).hypot(e.1 - u.y) < e.2 + 2.9))
            }
        }
    }
}

#[test]
fn refusals_say_nothing_about_unseen_things() {
    let c = cfg(MapKind::Foundry, 2, 8);
    let mut s = Sim::new(&c);
    // the opponent puts a barracks somewhere
    s.step(&[so(
        1,
        Order::Build {
            kind: BuildingKind::Barracks,
            x: None,
            y: None,
            unit: None,
        },
    )]);
    for _ in 0..80 {
        s.step(&[])
    }
    let b = s
        .view(1)
        .buildings
        .into_iter()
        .find(|b| b.kind == BuildingKind::Barracks)
        .expect("foundation laid");
    // two players: the other frame is turned by half a circle
    let (x, y) = (-b.x, -b.y);
    assert!(
        s.can_place(0, BuildingKind::Barracks, x, y),
        "an unseen building must not block"
    );
    let why = |s: &Sim| {
        s.view(0)
            .events
            .iter()
            .filter_map(|e| {
                if let Event::Rejected { reason, .. } = e {
                    Some(reason.clone())
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
    };
    let u = vec![s.view(0).units[0].id];
    let mut all = vec![];
    for target in [8, 9, 50, u32::MAX, 0] {
        s.step(&[so(
            0,
            Order::Target {
                units: u.clone(),
                target,
            },
        )]);
        all.push(why(&s))
    }
    assert!(
        all.iter().all(|w| w.len() == 1 && w[0] == all[0][0]),
        "{all:?}"
    );
    // enemy ids do not work as own ones
    let enemy = s.view(0).enemy_buildings[0].id;
    s.step(&[
        so(
            0,
            Order::Move {
                units: vec![enemy],
                x: 0.,
                y: 0.,
            },
        ),
        so(0, Order::Cancel { building: enemy }),
    ]);
    assert_eq!(why(&s).len(), 2);
}

/// A rifleman that steps aside one or two ticks after the shot appears is not hit from 4 tiles on.
#[test]
fn shells_can_be_dodged() {
    let r = defs::unit(UnitKind::Rifleman);
    let t = defs::unit(UnitKind::Tank);
    for d in 4..=9 {
        let flight = defs::flight(d as f32);
        for reaction in 1..=2 {
            let moved = (flight - reaction) as f32 * r.speed / TPS as f32;
            assert!(
                moved > t.splash,
                "distance {d}, reaction {reaction}: moved {moved}"
            );
        }
    }
}

#[test]
fn resigning_and_the_bell_end_a_match() {
    let mut s = Sim::new(&cfg(MapKind::Causeway, 3, 1));
    s.step(&[so(1, Order::Resign)]);
    assert!(s.result().is_none() && !s.view(0).players.iter().all(|p| p.alive));
    let mut b = s.clone();
    b.resign(0);
    b.step(&[]);
    let r = b.result().unwrap();
    assert_eq!(
        (r.winner, r.how, r.placing),
        (2, WinKind::Knockout, vec![2, 0, 1])
    );
    let mut other = s.clone();
    other.set_fuel(&[5, 0, 9]);
    s.set_fuel(&[9, 0, 5]);
    while s.result().is_none() {
        s.step(&[]);
        other.step(&[])
    }
    assert_eq!(s.tick(), MATCH_TICKS);
    assert_eq!(s.hash(), other.hash(), "fuel is not part of the hash");
    let (a, b) = (s.result().unwrap(), other.result().unwrap());
    assert_eq!((a.how, a.stats[0].fuel), (WinKind::Tiebreak, 9));
    if a.stats[0].brass_mined == a.stats[2].brass_mined {
        assert_eq!((a.winner, b.winner), (2, 0))
    }
}
