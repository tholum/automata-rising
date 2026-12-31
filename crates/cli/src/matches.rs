//! ar match --map random --seed 1 bots/starter.js bots/house.js --replay match.gz
use ar_proto::*;
use std::{
    fs::{self, File},
    io::Write,
    path::Path,
};

const USAGE:&str="ar match [--map foundry|gearworks|causeway|random] [--seed N] a.js b.js ... [--replay FILE] [--runs K]";
pub fn run(args: &[String]) -> Result<(), String> {
    let mut args = args.iter();
    let mut map = "random";
    let mut seed = 1u64;
    let mut replay = None;
    let mut runs = 1u32;
    let mut seats = vec![];
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--map" => map = args.next().ok_or(USAGE)?,
            "--seed" => {
                seed = args
                    .next()
                    .ok_or(USAGE)?
                    .parse()
                    .map_err(|_| "expected unsigned seed")?
            }
            "--runs" => {
                runs = args
                    .next()
                    .ok_or(USAGE)?
                    .parse()
                    .map_err(|_| "expected positive run count")?
            }
            "--replay" => replay = Some(args.next().ok_or(USAGE)?),
            "-h" | "--help" => {
                println!("{USAGE}");
                return Ok(());
            }
            a if a.starts_with('-') => return Err(USAGE.into()),
            path => {
                let source = fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
                if source.len() > MAX_SCRIPT_BYTES {
                    return Err(format!("{path} exceeds 256 KiB"));
                }
                seats.push(SeatSetup {
                    name: Path::new(path)
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .into_owned(),
                    script: Some(source),
                    telegraph: false,
                });
            }
        }
    }
    if runs == 0 || !(2..=8).contains(&seats.len()) {
        return Err(USAGE.into());
    }
    let mut wins = vec![0; seats.len()];
    for i in 0..runs {
        let seed = seed.wrapping_add(i as u64);
        let map = match map {
            "foundry" => MapKind::Foundry,
            "gearworks" => MapKind::Gearworks,
            "causeway" => MapKind::Causeway,
            "random" => MapKind::ALL[(ar_sim::map::mix(seed) % 3) as usize],
            _ => return Err(USAGE.into()),
        };
        let start = WorkerStart {
            match_id: format!("local-{seed}"),
            config: MatchConfig {
                rules: RULES_VERSION,
                map,
                seed,
                players: seats.len() as u8,
            },
            seats: seats.clone(),
            realtime: false,
            speed: 1.,
        };
        let mut out = replay
            .map(|file| {
                let path = if runs == 1 {
                    file.clone()
                } else {
                    format!("{file}.{}", i + 1)
                };
                File::create_new(&path).map_err(|e| format!("{path}: {e}"))
            })
            .transpose()?;
        let result = ar_worker::offline(&start, out.as_mut().map(|f| f as &mut dyn Write))
            .map_err(|e| format!("{e:#}"))?;
        wins[result.winner as usize] += 1;
        println!(
            "{}",
            serde_json::json!({"seed":seed,"map":map,"result":result})
        );
    }
    if runs > 1 {
        eprintln!("wins by seat {wins:?}");
    }
    Ok(())
}
