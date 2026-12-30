use ar_proto::*;
use ar_sandbox::*;
fn map() -> MapInfo {
    MapInfo {
        map: MapKind::Foundry,
        players: 2,
        base_radius: 20.,
        world_radius: 40.,
        walls: vec![],
        ores: vec![],
        vents: vec![],
        relays: vec![],
    }
}
fn bot(source: &str) -> Bot {
    Bot::new(source, 123, &map()).unwrap()
}
#[test]
fn timeout() {
    let mut bot = bot("function think(){while(true){}}");
    for i in 1..=50 {
        let s = bot.advance(Some(&View::default()), &[], None);
        assert_eq!(s.fuel, FUEL_PER_TICK, "{i} {s:?}");
        assert_eq!(s.complete, i == 50, "{i} {s:?}");
        assert_eq!(s.error.is_some(), i == 50);
    }
}

fn army() -> View {
    View {
        tick: 42,
        steam_used: 59,
        steam_cap: 60,
        units: (1..=60)
            .map(|id| UnitView {
                id,
                owner: 0,
                kind: if id <= 5 {
                    UnitKind::Tinker
                } else {
                    UnitKind::Rifleman
                },
                x: 0.,
                y: -20.,
                hp: 10.,
                max_hp: 10.,
                state: Some("idle".into()),
                cooldown: Some(0),
            })
            .collect(),
        ..View::default()
    }
}
#[test]
fn starter() {
    let mut b = bot(include_str!("../../../bots/starter.js"));
    let mut max = 0;
    for _ in 0..100 {
        let s = b.advance(Some(&army()), &[], None);
        assert!(s.complete && s.error.is_none(), "{s:?}");
        max = max.max(s.fuel);
        assert!(matches!(&s.orders.last().unwrap().1,Order::Attack{units,..} if units.len()==55));
    }
    eprintln!("60-unit starter peak: {max} fuel");
}

type Outcome = (Vec<(u32, Order)>, Vec<String>, Option<String>, u64);
fn call(b: &mut Bot, v: &View) -> Outcome {
    let mut orders = vec![];
    let mut logs = vec![];
    let mut fuel = 0;
    for _ in 0..MAX_SLICES {
        let s = b.advance(Some(v), &[], None);
        orders.extend(s.orders);
        logs.extend(s.logs);
        fuel += s.fuel;
        if s.complete {
            return (orders, logs, s.error, fuel);
        }
    }
    panic!("failed to bound invocation");
}
#[test]
fn delay_and_resume() {
    let mut b=bot("function think(g) { g.mine(); let n=0; for(let i=0;i<1500;i++) n+=i; g.group('army').hold(); }");
    let first = b.advance(Some(&army()), &[], None);
    assert!(!first.complete && first.orders.len() == 1, "{first:?}");
    assert_eq!(first.orders[0].0, 43);
    let (orders, _, error, fuel) = call(&mut b, &View::default());
    assert!(error.is_none(), "{error:?}");
    assert_eq!(orders.len(), 1);
    assert!(orders[0].0 >= 44 && orders[0].0 <= 44 + (fuel / FUEL_PER_TICK) as u32);
    assert!(matches!(&orders[0].1,Order::Hold{units} if units.len()==55));
}
#[test]
fn restart() {
    let mut b = bot("let i=0; function think(g){ ++i; if (!g.tick) for(;;){} console.log(i); }");
    assert!(call(&mut b, &View::default()).2.is_some());
    assert_eq!(call(&mut b, &army()).1, ["1"]);
}
#[test]
fn deterministic_and_isolated() {
    let script="function think(){console.log(typeof Date,typeof performance,typeof fetch,typeof require,Math.random());}";
    let mut a = bot(script);
    let mut b = bot(script);
    let mut c = Bot::new(script, 124, &map()).unwrap();
    for _ in 0..3 {
        let one = call(&mut a, &army());
        assert!(one.1[0].starts_with("undefined undefined undefined undefined "));
        assert_eq!(one, call(&mut b, &army()));
        assert_ne!(one.1, call(&mut c, &army()).1);
    }
}
#[test]
fn hostile_scripts() {
    for script in [
        "function think(){new Uint8Array(8 * 1024 * 1024)}",
        "function think(){return think()}",
        "function think(){/^(a+)+$/.test('a'.repeat(100)+'b')}",
        "function think(){let a=[];for(;;)a.push(new ArrayBuffer(65536))}",
    ] {
        let (_, _, error, fuel) = call(&mut bot(script), &army());
        assert!(
            error.is_some() && fuel <= MAX_SLICES as u64 * FUEL_PER_TICK,
            "{script} {error:?} {fuel}"
        );
    }
    let mut b = bot("function think(g){for(;;){console.log('X'.repeat(10000));g.resign()}}");
    for _ in 0..MAX_SLICES {
        let s = b.advance(Some(&army()), &[], None);
        assert!(s.orders.len() <= 32 && s.logs.len() <= 4 && s.logs.iter().all(|l| l.len() <= 512));
        if s.complete {
            break;
        }
    }
}
#[test]
fn lines() {
    let e = Bot::new("function think(){\nlet x=;\n}", 1, &map())
        .err()
        .unwrap()
        .to_string();
    assert!(e.contains("bot.js:2"), "{e}");
    let e = call(&mut bot("function think(g){\ng.build('bogus')\n}"), &army())
        .2
        .unwrap();
    assert!(e.contains("bot.js:2"), "{e}");
}
#[test]
fn commands() {
    let groups = [GroupOrder {
        group: "army".into(),
        action: "attack".into(),
        at: Some(At::Xy([5., 4.])),
        count: None,
    }];
    let mut b = bot("function think(g){console.log(g.memo.goal);g.obey()}");
    let s = b.advance(Some(&army()), &groups, Some(r#"{"goal":7}"#));
    assert_eq!(s.logs, ["7"]);
    assert!(
        matches!(&s.orders[0].1,Order::Attack{units,x,y} if units.len()==55 && (*x,*y)==(5.,4.))
    );
}

#[test]
fn bulk_memory_cannot_skip_ticks() {
    let mut b =
        bot("function think(){let a=new Uint8Array(6000000);for(;;)a.copyWithin(0,500000)}");
    for tick in 1..=MAX_SLICES {
        let s = b.advance(Some(&View::default()), &[], None);
        assert_eq!(s.fuel, FUEL_PER_TICK, "{s:?}");
        assert_eq!(s.complete, tick == MAX_SLICES, "{s:?}");
    }
}

#[test]
fn lazy_tables_and_single_unit_api() {
    let mut v = army();
    v.players = vec![
        PlayerView {
            alive: true,
            points: 0,
            base_x: 0.,
            base_y: -20.,
        },
        PlayerView {
            alive: true,
            points: 2,
            base_x: 14.,
            base_y: 10.,
        },
        PlayerView {
            alive: true,
            points: 1,
            base_x: -14.,
            base_y: 10.,
        },
    ];
    v.enemy_units.push(UnitView {
        id: 80,
        owner: 2,
        state: None,
        cooldown: None,
        ..v.units[5].clone()
    });
    v.buildings.push(BuildingView {
        id: 71,
        owner: 0,
        kind: BuildingKind::Barracks,
        x: 1.,
        y: 2.,
        hp: 500.,
        max_hp: 800.,
        built: 1.,
        queue: vec![UnitKind::Furnace],
        seen_tick: 42,
    });
    v.enemy_buildings.push(BuildingView {
        id: 81,
        owner: 2,
        queue: vec![],
        seen_tick: 20,
        ..v.buildings[0].clone()
    });
    v.shells.push(ShellView {
        owner: 2,
        x: 1.,
        y: 2.,
        land_tick: 45,
        radius: 1.5,
        damage: 36.,
    });
    v.relays.push(RelayView {
        id: 0,
        x: 0.,
        y: 0.,
        owner: None,
        capturing: Some(1),
        progress: 0.5,
        worth: 2,
    });
    v.ores.push(OreView {
        id: 4,
        x: 0.,
        y: -10.,
        amount: 500.,
    });
    v.events.push(Event::UnitReady {
        id: 60,
        kind: UnitKind::Rifleman,
    });
    let mut b = bot(r#"function think(g){
        console.log(g.map.map,g.players.length,g.weakestEnemy().id,g.nearestRelayNotMine().worth,
                    g.count("furnace"),g.buildings()[0].queue[0],g.enemyBuildings[0].seenTick,
                    g.enemies[0].cooldown===null,g.shells()[0].landTick,g.events[0].type);
        const miners=g.units("tinker");
        miners[0].mine(g.ores[0]);
        miners[1].repair(g.buildings()[0]);
        miners[2].move([1,2]);
        const rifles=g.units("rifleman");
        rifles[0].target(g.enemies[0]);
        g.group("scouts",rifles.slice(1,3)).attack(g.weakestEnemy());
    }"#);
    let (orders, logs, error, _) = call(&mut b, &v);
    assert_eq!(error, None);
    assert_eq!(logs, ["foundry 3 2 2 1 furnace 20 true 45 unit_ready"]);
    assert!(matches!(&orders[0].1,Order::Mine{units,ore:Some(4)} if units==&[1]));
    assert!(matches!(&orders[1].1,Order::Repair{units,target:71} if units==&[2]));
    assert!(matches!(&orders[2].1,Order::Move{units,..} if units==&[3]));
    assert!(matches!(&orders[3].1,Order::Target{units,target:80} if units==&[6]));
    assert!(
        matches!(&orders[4].1,Order::Attack{units,x,y} if units==&[7,8] && (*x,*y)==(-14.,10.))
    );
}
