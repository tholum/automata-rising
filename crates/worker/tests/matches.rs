use ar_proto::*;
use ar_worker::play;
use std::cell::Cell;

fn start(script: &str) -> WorkerStart {
    WorkerStart {
        match_id: "test".into(),
        config: MatchConfig {
            rules: RULES_VERSION,
            map: MapKind::Foundry,
            players: 2,
            seed: 3,
        },
        realtime: false,
        speed: 1.,
        seats: [script, "function think(g){if(g.tick===60)g.resign()}"]
            .into_iter()
            .map(|s| SeatSetup {
                name: "test".into(),
                script: Some(s.into()),
                telegraph: true,
            })
            .collect(),
    }
}
#[test]
fn deterministic_verified_replay() {
    let run = || {
        let mut hash = None;
        let mut ticks = vec![];
        let r = play(
            &start("function think(g){if(!g.tick)g.units()[0].move([Math.random(),4]);}"),
            || None,
            |msg| {
                match msg {
                    WorkerOut::Frame(f) => {
                        if f.hash.is_some() {
                            ticks.push(f.tick);
                        }
                        if f.tick == 1 {
                            assert!(matches!(f.orders[0].order, Order::Move { .. }));
                        }
                    }
                    WorkerOut::End { final_hash, .. } => hash = Some(final_hash.clone()),
                    WorkerOut::Log { text, .. } => panic!("{text}"),
                    _ => {}
                }
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(ticks, [0, 50]);
        assert_eq!((r.winner, r.end_tick), (0, 62));
        (hash.unwrap(), r.stats[0].fuel)
    };
    assert_eq!(run(), run());
}
#[test]
fn direct_on_next_beat_and_script_one_tick_later() {
    let ready = Cell::new(false);
    let mut views = vec![];
    let mut logs = vec![];
    let mut telegram = vec![];
    let mut orders = vec![];
    let mut snapshots = vec![];
    let mut first = true;
    let mut request_snapshot = true;
    let cfg = start("function think(g){if(g.tick===5){ console.log(g.memo.n); g.obey(); }}");
    play(
        &cfg,
        || {
            if first {
                first = false;
                return Some(WorkerIn::WantViews {
                    seat: 0,
                    level: ViewLevel::Board,
                });
            }
            if ready.replace(false) {
                request_snapshot = false;
                return Some(WorkerIn::Telegram {
                    seat: 0,
                    orders: vec![
                        TeleOrder::Direct(Order::Train {
                            kind: UnitKind::Tinker,
                            count: 1,
                            building: None,
                        }),
                        TeleOrder::Group(GroupOrder {
                            group: "workers".into(),
                            action: "hold".into(),
                            count: None,
                            at: None,
                        }),
                    ],
                    memo: Some(r#"{"n":17}"#.into()),
                    say: Some("go".into()),
                });
            }
            if !request_snapshot {
                request_snapshot = true;
                return Some(WorkerIn::Snapshot);
            }
            None
        },
        |msg| {
            match msg {
                WorkerOut::View {
                    seat: 0,
                    beat,
                    tick,
                    level,
                    body,
                } => {
                    assert_eq!(*tick, *beat * 5);
                    assert_eq!(*level, ViewLevel::Board);
                    assert!(
                        serde_json::from_str::<serde_json::Value>(body).unwrap()["grid"].is_array()
                    );
                    if *tick == 0 {
                        ready.set(true);
                    }
                    views.push(*tick);
                }
                WorkerOut::View {
                    seat: 1,
                    level,
                    body,
                    ..
                } => {
                    assert_eq!(*level, ViewLevel::Brief);
                    assert!(body.contains("Citadel"));
                }
                WorkerOut::Log { text, .. } => logs.push(text.clone()),
                WorkerOut::Snapshot { tick, .. } => snapshots.push(*tick),
                WorkerOut::Telegram { tick, .. } => telegram.push(*tick),
                WorkerOut::Frame(f) => {
                    for o in &f.orders {
                        if o.seat == 0 {
                            orders.push((f.tick, o.order.clone()));
                        }
                    }
                }
                _ => {}
            }
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(views, (0..=60).step_by(5).collect::<Vec<_>>());
    assert_eq!(snapshots, [0, 1]);
    assert_eq!(telegram, [5]);
    assert_eq!(logs, ["17"]);
    assert!(
        matches!(
            orders.as_slice(),
            [(5, Order::Train { .. }), (6, Order::Hold { .. })]
        ),
        "{orders:?}"
    );
}

#[test]
fn bad_script_does_not_stop_other_seats() {
    for bad in [
        "function think( {",
        "function think(){while(true){}}",
        "function think(){new ArrayBuffer(80000000)}",
    ] {
        let mut errors = vec![];
        let result = play(
            &start(bad),
            || None,
            |msg| {
                if let WorkerOut::Log { seat, level, .. } = msg {
                    assert_eq!(level, "error");
                    errors.push(*seat);
                }
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(result.end_tick, 62);
        assert_eq!(errors.first(), Some(&0));
        assert!(!errors.contains(&1));
    }
}

#[test]
fn cannot_spoof_timeout_to_skip_error_backoff() {
    let mut logs = vec![];
    play(
        &start("function think(){throw 'exceeded 50 fuel slices'}"),
        || None,
        |msg| {
            if let WorkerOut::Log { seat: 0, tick, .. } = msg {
                logs.push(*tick);
            }
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(logs, [0, 50]);
}

#[test]
fn repeated_control_does_not_reset_a_group_or_buy_extra_units() {
    let mut orders = Vec::new();
    let mut cfg = start(
        "function think(g){g.train('tinker',6);g.train('tinker',6);g.group('workers').hold()}",
    );
    cfg.seats[1].script = Some("function think(g){ if(g.tick>=315) g.resign() }".into());
    let mut snapshots = vec![];
    play(
        &cfg,
        || None,
        |msg| {
            match msg {
                WorkerOut::Frame(frame) => orders.extend(
                    frame
                        .orders
                        .iter()
                        .filter(|o| o.seat == 0)
                        .map(|o| o.order.clone()),
                ),
                WorkerOut::Snapshot { tick, sim } => {
                    use base64::{engine::general_purpose::STANDARD, Engine};
                    let sim: ar_sim::Sim = postcard::from_bytes(&STANDARD.decode(sim)?)?;
                    assert_eq!(sim.tick(), *tick);
                    snapshots.push(*tick);
                }
                _ => {}
            }
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(snapshots, [0, 300]);
    assert_eq!(
        orders
            .iter()
            .filter(|o| matches!(o, Order::Train { .. }))
            .count(),
        1
    );
    assert_eq!(
        orders
            .iter()
            .filter(|o| matches!(o, Order::Hold { .. }))
            .count(),
        2
    );
}

#[test]
fn huge_coordinates_cannot_corrupt_replay() {
    // Exercise the worker boundary even if the script changes SDK builtins.
    let cfg = start(
        r#"function think(g){
        if (g.tick === 0) {
            Math.fround = x => x;
            g.units()[0].move([1e100,0]);
            g.rally([0,-1e300]);
            g.build("tower",1,[1e90,1e80]);
        }
    }"#,
    );
    let mut frames = 0;
    play(
        &cfg,
        || None,
        |msg| {
            if let WorkerOut::Frame(f) = msg {
                let _: Frame = serde_json::from_slice(&serde_json::to_vec(f)?)?;
                frames += 1;
            }
            Ok(())
        },
    )
    .unwrap();
    assert!(frames > 0);
}

#[test]
fn starter_in_crowded_eight_player_view() {
    let mut sim = ar_sim::Sim::new(&MatchConfig {
        rules: RULES_VERSION,
        map: MapKind::Foundry,
        players: 8,
        seed: 1,
    });
    // Add 55 fighters to the five starting workers in each seat. Put
    // everyone at the centre so the lazy path also sees enemy armies.
    for seat in 0..8 {
        for i in 0..55 {
            sim.debug_spawn(
                seat,
                UnitKind::Rifleman,
                (i % 11) as f32 - 5.,
                (i / 11) as f32 - 2.,
            );
        }
    }
    sim.step(&[]);
    let v = sim.view(0);
    assert_eq!(v.units.len(), 60);
    assert!(v.enemy_units.len() >= 300);
    let mut bot = ar_sandbox::Bot::new(
        include_str!("../../../bots/starter.js"),
        1,
        &sim.map_info(0),
    )
    .unwrap();
    let mut peak = 0;
    for _ in 0..100 {
        let s = bot.advance(Some(&v), &[], None);
        assert!(
            s.complete && s.error.is_none() && s.fuel <= FUEL_PER_TICK,
            "{s:?}"
        );
        peak = peak.max(s.fuel);
    }
    eprintln!(
        "60 own, {} visible enemies: peak {peak} fuel",
        v.enemy_units.len()
    );
}

#[test]
fn speed_changes_the_clock_but_not_the_match() {
    let script = "function think(g){if(!g.tick)g.units()[0].move([Math.random(),4]);}";
    let run = |realtime, speed, change: Option<f32>| {
        let mut s = start(script);
        s.realtime = realtime;
        s.speed = speed;
        let mut change = change.map(|speed| WorkerIn::Speed { speed });
        let mut hash = String::new();
        let mut began = None;
        play(
            &s,
            || change.take(),
            |msg| {
                match msg {
                    WorkerOut::Ready => began = Some(std::time::Instant::now()),
                    WorkerOut::End { final_hash, .. } => hash = final_hash.clone(),
                    _ => (),
                }
                Ok(())
            },
        )
        .unwrap();
        (hash, began.unwrap().elapsed().as_secs_f32())
    };
    let (flat_out, _) = run(false, 1., None);
    // 62 ticks take 6.1 s at normal speed.
    let (hash, fast) = run(true, 10., None);
    assert_eq!(hash, flat_out);
    assert!((0.55..3.).contains(&fast), "{fast}");
    let (hash, slowed) = run(true, 20., Some(4.));
    assert_eq!(hash, flat_out);
    assert!((1.4..4.).contains(&slowed), "{slowed}");
}
