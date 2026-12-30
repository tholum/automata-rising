use anyhow::{Context, Result};
use ar_proto::*;
use std::io::{self, BufRead, Read, Write};
use std::sync::mpsc;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[path = "../../server/src/lockdown.rs"]
mod lockdown;

fn main() {
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    lockdown::seal();
    if std::env::args().nth(1).as_deref() == Some("--check") {
        let mut source = String::new();
        let result = io::stdin()
            .take(MAX_SCRIPT_BYTES as u64 + 1)
            .read_to_string(&mut source)
            .map_err(anyhow::Error::from)
            .and_then(|_| ar_worker::check(&source));
        println!(
            "{}",
            match result {
                Ok(()) => serde_json::json!({"ok":true}),
                Err(e) => serde_json::json!({"ok":false,"error":format!("{e:#}")}),
            }
        );
        return;
    }
    if let Err(e) = run() {
        let _ = writeln!(
            io::stdout(),
            "{}",
            serde_json::to_string(&WorkerOut::Failed {
                reason: format!("{e:#}")
            })
            .unwrap()
        );
    }
}

fn run() -> Result<()> {
    let mut line = String::new();
    io::stdin().lock().take(16 << 20).read_line(&mut line)?;
    let start: WorkerStart = serde_json::from_str(&line).context("expected WorkerStart")?;
    drop(line);
    let (tx, rx) = mpsc::sync_channel(128);
    std::thread::spawn(move || {
        let mut reader = io::stdin().lock();
        loop {
            let mut line = String::new();
            let Ok(1..) = reader.by_ref().take(32768).read_line(&mut line) else {
                break;
            };
            if let Ok(msg) = serde_json::from_str::<WorkerIn>(&line) {
                if tx.send(msg).is_err() {
                    break;
                }
            }
        }
    });
    let mut out = io::BufWriter::new(io::stdout().lock());
    ar_worker::play(
        &start,
        || rx.try_recv().ok(),
        |msg| {
            serde_json::to_writer(&mut out, msg)?;
            out.write_all(b"\n")?;
            out.flush()?;
            Ok(())
        },
    )?;
    Ok(())
}
