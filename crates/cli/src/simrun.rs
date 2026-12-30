//! `ar sim`: many headless matches between the test bots.
use crate::bots::*;
use ar_proto::*;
use ar_sim::Sim;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

pub struct Game { pub cfg: MatchConfig, pub styles: Vec<Style> }
pub struct Played { pub result: MatchResult, pub sector: Vec<u8>, pub steps_ns: u64, pub worst_ns: u64, pub hash: u64, pub behind: bool, pub peak: usize }

pub fn play(g: &Game, mut sink: impl FnMut(u32, &[SeatOrder])) -> Played {
    let mut sim = Sim::new(&g.cfg);
    let n = g.cfg.players as usize;
    let mut bots: Vec<Bot> = (0..n).map(|s| Bot::new(g.styles[s], sim.map_info(s as u8), g.cfg.seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (s as u64 + 1) << 40)).collect();
    let (mut steps_ns, mut worst_ns, mut peak) = (0, 0, 0);
    let mut points = vec![0; n];
    while sim.result().is_none() {
        let mut orders = vec![];
        if sim.tick() % 5 == 0 {
            for (s, b) in bots.iter_mut().enumerate() { let v = sim.view(s as u8); if s == 0 { points[0] = v.players[0].points } else { points[s] = v.players[0].points } orders.extend(b.think(&v).into_iter().map(|order| SeatOrder { seat: s as u8, order })) }
        }
        sink(sim.tick(), &orders);
        let t = Instant::now();
        sim.step(&orders);
        let ns = t.elapsed().as_nanos() as u64;
        steps_ns += ns;
        worst_ns = worst_ns.max(ns);
        if sim.tick() % 100 == 0 { peak = peak.max(sim.render().units.len()) }
    }
    let result = sim.result().unwrap();
    let w = result.winner as usize;
    let behind = result.how == WinKind::Knockout && (0..n).any(|s| s != w && points[s] > points[w]);
    Played { sector: (0..n as u8).map(|s| sim.sector(s)).collect(), hash: sim.hash(), result, steps_ns, worst_ns, behind, peak }
}

fn play_all(games: Vec<Game>, threads: usize) -> Vec<(Game, Played)> {
    let next = AtomicUsize::new(0);
    let done = Mutex::new(vec![]);
    std::thread::scope(|s| for _ in 0..threads { s.spawn(|| loop { let i = next.fetch_add(1, Ordering::Relaxed); let Some(g) = games.get(i) else { break }; let p = play(g, |_, _| {}); done.lock().unwrap().push((i, p)) }); });
    let mut d = done.into_inner().unwrap();
    d.sort_by_key(|x| x.0);
    games.into_iter().zip(d.into_iter().map(|x| x.1)).collect()
}

struct Opts { games: usize, seed: u64, maps: Vec<MapKind>, players: Vec<u8>, threads: usize, bots: Vec<Style>, mode: String }

fn parse(args: &[String]) -> Result<Opts, String> {
    let mut o = Opts { games: 100, seed: 1, maps: MapKind::ALL.to_vec(), players: (2..=8).collect(), threads: 8, bots: vec![], mode: "mixed".into() };
    let mut i = 0;
    while i < args.len() {
        let v = args.get(i + 1).ok_or(format!("{} needs a value\n{USAGE}", args[i]))?;
        let bad = |_| format!("bad value for {}: {v}", args[i]);
        match args[i].as_str() {
            "--games" => o.games = v.parse().map_err(bad)?,
            "--seed" => o.seed = v.parse().map_err(bad)?,
            "--threads" => o.threads = v.parse().map_err(bad)?,
            "--map" => o.maps = v.split(',').map(|m| serde_json::from_value(m.into()).map_err(|_| format!("no map {m}"))).collect::<Result<_, _>>()?,
            "--players" => o.players = v.split(',').map(|p| p.parse().map_err(bad)).collect::<Result<_, _>>()?,
            "--bots" => o.bots = v.split(',').map(|b| Style::ALL.into_iter().find(|s| s.name() == b).ok_or(format!("no bot {b}"))).collect::<Result<_, _>>()?,
            "--mode" => o.mode = v.clone(),
            a => return Err(format!("unknown option {a}\n{USAGE}")),
        }
        i += 2;
    }
    if o.players.iter().any(|p| !(2..=8).contains(p)) { return Err("players: 2 to 8".into()) }
    Ok(o)
}
pub const USAGE: &str = "ar sim [--mode mixed|fair|duel] [--games N per cell] [--seed S] [--map foundry,gearworks,causeway] [--players 2,3,..] [--bots rifle,rush,tank,relay] [--threads T]
  mixed: random line-ups; fair: the same bot in every seat, win share per seat and per sector; duel: every bot against every other, 1 v 1";

pub fn run(args: &[String]) -> Result<(), String> {
    let o = parse(args)?;
    match o.mode.as_str() { "mixed" | "fair" => cells(&o), "duel" => duels(&o), m => return Err(format!("no mode {m}\n{USAGE}")) }
    Ok(())
}

fn summary(v: &[(Game, Played)]) -> String {
    let n = v.len() as f64;
    let ko = v.iter().filter(|(_, p)| p.result.how == WinKind::Knockout).count() as f64;
    let tie = v.iter().filter(|(_, p)| p.result.how == WinKind::Tiebreak).count();
    let kos: usize = v.iter().map(|(_, p)| p.result.stats.iter().filter(|s| s.out_tick.is_some()).count()).sum();
    let ticks: u64 = v.iter().map(|(_, p)| p.result.end_tick as u64).sum();
    let ns: u64 = v.iter().map(|(_, p)| p.steps_ns).sum();
    let behind = v.iter().filter(|(_, p)| p.behind).count();
    format!("ko-win {:3.0}%  outs/match {:.1}  behind {:2.0}%  ties {tie}  len {:4.0}s  ms/tick {:.3}  worst {:.2}  peak {}", 100. * ko / n, kos as f64 / n, 100. * behind as f64 / n, ticks as f64 / n / 10., ns as f64 / ticks as f64 / 1e6, v.iter().map(|(_, p)| p.worst_ns).max().unwrap_or(0) as f64 / 1e6, v.iter().map(|(_, p)| p.peak).max().unwrap_or(0))
}
/// Largest deviation of a share from 1/n in standard errors, and chi square per degree of freedom.
fn skew(w: &[usize]) -> (f64, f64) {
    let t: usize = w.iter().sum();
    let e = t as f64 / w.len() as f64;
    let p = 1. / w.len() as f64;
    (w.iter().map(|&x| (x as f64 - e).abs() / (t as f64 * p * (1. - p)).sqrt()).fold(0., f64::max), w.iter().map(|&x| (x as f64 - e) * (x as f64 - e) / e).sum::<f64>() / (w.len() - 1) as f64)
}
fn shares(w: &[usize]) -> String { let t: usize = w.iter().sum(); w.iter().map(|&x| format!("{:.1}", 100. * x as f64 / t as f64)).collect::<Vec<_>>().join(" ") }

fn cells(o: &Opts) {
    let bots = if o.bots.is_empty() { Style::ALL.to_vec() } else { o.bots.clone() };
    let fair = o.mode == "fair";
    let mut by_style = vec![(0f64, 0usize); 4];
    for &map in &o.maps { for &players in &o.players {
        let games = (0..o.games).map(|i| {
            let seed = o.seed.wrapping_add(i as u64).wrapping_mul(1_000_003) ^ (players as u64) << 8 ^ map as u64;
            let styles = (0..players as usize).map(|s| if fair { bots[i % bots.len()] } else { bots[(seed as usize / 7 + s * (1 + i % 3) + (seed as usize >> (s % 5))) % bots.len()] }).collect();
            Game { cfg: MatchConfig { rules: RULES_VERSION, seed: seed & ((1 << 53) - 1), map, players }, styles }
        }).collect();
        let v = play_all(games, o.threads);
        println!("{map:?} {players}p  {}", summary(&v));
        if fair {
            let (mut seat, mut sect) = (vec![0; players as usize], vec![0; players as usize]);
            for (_, p) in &v { seat[p.result.winner as usize] += 1; sect[p.sector[p.result.winner as usize] as usize] += 1 }
            let (a, b) = (skew(&seat), skew(&sect));
            println!("    seat   {}   max {:.1} se, chi2/df {:.2}\n    sector {}   max {:.1} se, chi2/df {:.2}", shares(&seat), a.0, a.1, shares(&sect), b.0, b.1);
        }
        for (g, p) in &v { for (s, st) in g.styles.iter().enumerate() { let e = &mut by_style[*st as usize]; e.1 += 1; if p.result.winner as usize == s { e.0 += players as f64 } } }
    } }
    if !fair { println!("wins relative to an even share (1.00):"); for s in Style::ALL { let e = by_style[s as usize]; if e.1 > 0 { println!("  {:6} {:.2}  ({} seats)", s.name(), e.0 / e.1 as f64, e.1) } } }
}

fn duels(o: &Opts) {
    let mut all = vec![];
    println!("row beats column, % of {} games per map and pair", o.games);
    for &map in &o.maps {
        println!("{map:?}\n        {}", Style::ALL.map(|s| format!("{:>7}", s.name())).join(""));
        let mut m = [[f64::NAN; 4]; 4];
        for a in 0..4 { for b in a + 1..4 {
            let games = (0..o.games).map(|i| { let sw = i % 2 == 1; Game { cfg: MatchConfig { rules: RULES_VERSION, seed: o.seed + 7919 * i as u64 + (a * 4 + b) as u64 * 104_729, map, players: 2 }, styles: if sw { vec![Style::ALL[b], Style::ALL[a]] } else { vec![Style::ALL[a], Style::ALL[b]] } } }).collect();
            let v = play_all(games, o.threads);
            let w = v.iter().filter(|(g, p)| g.styles[p.result.winner as usize] == Style::ALL[a]).count() as f64 / v.len() as f64;
            m[a][b] = 100. * w; m[b][a] = 100. - 100. * w;
            all.extend(v);
        } }
        for a in 0..4 { println!("{:>7} {}", Style::ALL[a].name(), m[a].map(|x| if x.is_nan() { "      -".into() } else { format!("{x:7.0}") }).join("")) }
    }
    println!("{}", summary(&all));
}

/// `ar curve`: army value and tinkers of each bot over time, averaged, while nobody attacks it early.
pub fn curve() {
    println!("army value every 30 s in 1 v 1 against each other bot (average)");
    for a in Style::ALL { for b in Style::ALL {
        if a == b { continue }
        let mut sums = [(0f32, 0usize); 13];
        for i in 0..6u64 {
            let cfg = MatchConfig { rules: RULES_VERSION, seed: 77 + i, map: MapKind::ALL[i as usize % 3], players: 2 };
            let mut sim = Sim::new(&cfg);
            let mut bots = [Bot::new(a, sim.map_info(0), i), Bot::new(b, sim.map_info(1), i + 50)];
            while sim.result().is_none() && sim.tick() < 3700 {
                let mut o = vec![];
                if sim.tick() % 5 == 0 { for s in 0..2 { o.extend(bots[s].think(&sim.view(s as u8)).into_iter().map(|order| SeatOrder { seat: s as u8, order })) } }
                sim.step(&o);
                if sim.tick() % 300 == 0 { let r = sim.render(); let e = &mut sums[sim.tick() as usize / 300]; e.0 += r.players[0].army_value as f32; e.1 += 1 }
            }
        }
        println!("{:>6} vs {:6} {}", a.name(), b.name(), sums[1..].iter().map(|s| if s.1 == 0 { "    -".into() } else { format!("{:5.0}", s.0 / s.1 as f32) }).collect::<String>());
    } }
}

/// `ar log <bot> <bot> <seed>`: one duel, both sides every 10 s.
pub fn log(a: &[String]) -> Result<(), String> {
    let st = |s: &String| Style::ALL.into_iter().find(|x| x.name() == s).ok_or(format!("no bot {s}"));
    let [x, y, seed] = a else { return Err("ar log <bot> <bot> <seed>".into()) };
    let cfg = MatchConfig { rules: RULES_VERSION, seed: seed.parse().map_err(|_| "bad seed")?, map: MapKind::Foundry, players: 2 };
    let mut sim = Sim::new(&cfg);
    let mut bots = [Bot::new(st(x)?, sim.map_info(0), 1), Bot::new(st(y)?, sim.map_info(1), 2)];
    while sim.result().is_none() {
        let mut o = vec![];
        if sim.tick() % 5 == 0 { for s in 0..2 { o.extend(bots[s].think(&sim.view(s as u8)).into_iter().map(|order| SeatOrder { seat: s as u8, order })) } }
        sim.step(&o);
        if sim.tick() % 100 == 0 { for s in 0..2u8 {
            let v = sim.view(s);
            let mut c = String::new();
            for k in UnitKind::ALL { let n = v.units.iter().filter(|u| u.kind == *k).count(); if n > 0 { c += &format!(" {n}{:?}", k).chars().take(6).collect::<String>() } }
            c += " |";
            for k in BuildingKind::ALL { let n = v.buildings.iter().filter(|u| u.kind == *k).count(); if n > 0 { c += &format!(" {n}{:?}", k).chars().take(6).collect::<String>() } }
            let ko = v.buildings.iter().find(|b| b.kind == BuildingKind::Citadel).map_or(0., |b| b.hp);
            let army: Vec<&UnitView> = v.units.iter().filter(|u| u.kind != UnitKind::Tinker).collect();
            let n = army.len().max(1) as f32;
            c += &format!("  at {:.0},{:.0} {}", army.iter().map(|u| u.x).sum::<f32>() / n, army.iter().map(|u| u.y).sum::<f32>() / n, bots[s as usize].mood());
            println!("{:4}s {s} b{:4} a{:4} {}/{} pt{} cit{ko:5.0} {c}  {:?}", sim.tick() / 10, v.brass as i32, v.aether as i32, v.steam_used, v.steam_cap, v.players[0].points, v.events.iter().filter(|e| matches!(e, Event::Rejected { .. })).collect::<Vec<_>>());
        } }
    }
    println!("{:?}", sim.result());
    Ok(())
}
