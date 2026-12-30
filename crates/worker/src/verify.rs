//! Keep the authoritative order log in memory. Compress as we go to bound
//! the cost of bots issuing a group command every tick. No disk required.
use anyhow::{ensure, Result};
use ar_proto::*;
use ar_sim::Sim;
use flate2::{read::DeflateDecoder, write::DeflateEncoder, Compression};
use std::io::{BufRead, BufReader, Write};

pub struct Log(DeflateEncoder<Vec<u8>>);
impl Log {
    pub fn new() -> Self {
        Self(DeflateEncoder::new(Vec::new(), Compression::fast()))
    }
    pub fn record(&mut self, frame: &Frame) -> Result<()> {
        if !frame.orders.is_empty() || frame.hash.is_some() {
            serde_json::to_writer(&mut self.0, frame)?;
            self.0.write_all(b"\n")?;
        }
        Ok(())
    }
    pub fn verify(self, cfg: &MatchConfig, end: u32, hash: u64, totals: &[u64]) -> Result<()> {
        let bytes = self.0.finish()?;
        let mut sim = Sim::new(cfg);
        // Fuel only affects the final tie-break and is excluded from hash().
        sim.set_fuel(totals);
        for line in BufReader::new(DeflateDecoder::new(&bytes[..])).lines() {
            let frame: Frame = serde_json::from_str(&line?)?;
            for _ in sim.tick()..frame.tick {
                sim.step(&[]);
            }
            sim.step(&frame.orders);
            if let Some(expected) = frame.hash {
                ensure!(
                    format!("{:016x}", sim.hash()) == expected,
                    "verification failed at step {}",
                    frame.tick
                );
            }
        }
        for _ in sim.tick()..end {
            sim.step(&[]);
        }
        ensure!(
            sim.tick() == end && sim.hash() == hash,
            "final verification failed"
        );
        Ok(())
    }
}
