//! `ar`: headless matches and tools.
mod bots;
mod matches;
mod simrun;

use ar_proto::*;
use ar_sim::defs;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let rest = args.get(1..).unwrap_or(&[]);
    let r = match args.first().map(String::as_str) {
        Some("sim") => simrun::run(rest),
        Some("match") => matches::run(rest),
        Some("defs") => { print_defs(); Ok(()) }
        Some("trace") => trace(rest),
        Some("log") => simrun::log(rest),
        Some("bench") => { simrun::bench(); Ok(()) }
        Some("curve") => { simrun::curve(); Ok(()) }
        _ => Err(format!("usage:\n{}\nar match ...   scripts against each other\nar defs        unit and building tables (Markdown)\nar trace <map> <players> <seed>   a test bot match as JSON: config, orders per tick, hashes", simrun::USAGE)),
    };
    if let Err(e) = r {
        eprintln!("{e}");
        std::process::exit(1)
    }
}

fn name<T: serde::Serialize>(k: &T) -> String {
    serde_json::to_value(k)
        .ok()
        .and_then(|v| v.as_str().map(String::from))
        .unwrap_or_default()
}

fn print_defs() {
    println!("| Unit | Brass | Aether | Steam | Train s | HP | Armour | Speed /s | Radius | Sight | Range | Damage | Every s | Hits air | Splash | vs buildings | From |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
    for k in UnitKind::ALL {
        let d = defs::unit(*k);
        println!("| {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | x{} | {} |", name(k), d.brass, d.aether, d.steam, d.time, d.hp, d.armor, d.speed, d.r, d.sight, d.range, d.dmg, d.cd as f32 / TPS as f32, if d.hits_air { "yes" } else { "no" }, d.splash, d.vs_b, name(&d.from))
    }
    println!("\n| Building | Brass | Aether | Build s | HP | Armour | Radius | Sight | Range | Damage | Every s | Needs |\n|---|---|---|---|---|---|---|---|---|---|---|---|");
    for k in BuildingKind::ALL {
        let d = defs::building(*k);
        println!(
            "| {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} |",
            name(k),
            d.brass,
            d.aether,
            d.time,
            d.hp,
            d.armor,
            d.r,
            d.sight,
            d.range,
            d.dmg,
            d.cd as f32 / TPS as f32,
            d.req.map(|r| name(&r)).unwrap_or_default()
        )
    }
}

/// Input for the native = wasm test.
fn trace(a: &[String]) -> Result<(), String> {
    let [map, players, seed] = a else {
        return Err("ar trace <map> <players> <seed>".into());
    };
    let cfg = MatchConfig {
        rules: RULES_VERSION,
        seed: seed.parse().map_err(|_| "bad seed")?,
        map: serde_json::from_value(map.as_str().into()).map_err(|_| "no such map")?,
        players: players.parse().map_err(|_| "bad number of players")?,
    };
    let g = simrun::Game {
        styles: (0..cfg.players as usize)
            .map(|s| bots::Style::ALL[s % 4])
            .collect(),
        cfg,
        trace: true,
    };
    let mut frames: Vec<serde_json::Value> = vec![];
    let p = simrun::play(&g, |t, o| {
        if !o.is_empty() {
            frames.push(serde_json::json!({"tick": t, "orders": o}))
        }
    });
    println!(
        "{}",
        serde_json::json!({"config": g.cfg, "frames": frames, "result": p.result, "hashes": p.hashes, "hash": format!("{:016x}", p.hash)})
    );
    Ok(())
}
