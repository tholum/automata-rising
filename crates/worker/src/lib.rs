//! Offline and live matches use the same runner, including replay verification.
mod verify;
mod views;
use anyhow::{bail, ensure, Result};
use ar_proto::*;
use ar_sandbox::Bot;
use ar_sim::Sim;
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{write::GzEncoder, Compression};
use std::{
    io::Write,
    time::{Duration, Instant},
};

const HOUSE: &str = include_str!("../../../bots/house.js");

pub fn check(source: &str) -> Result<()> {
    let sim = Sim::new(&MatchConfig {
        rules: RULES_VERSION,
        seed: 1,
        map: MapKind::Foundry,
        players: 2,
    });
    let mut bot = Bot::new(source, 1, &sim.map_info(0))?;
    let view = sim.view(0);
    loop {
        let slice = bot.advance(Some(&view), &[], None);
        if let Some(e) = slice.error {
            bail!("{e}");
        }
        if slice.complete {
            return Ok(());
        }
    }
}

struct Seat {
    bot: Option<Bot>,
    alive: bool,
    level: Option<ViewLevel>,
    radius: f32,
    pending: Vec<(u32, Order)>,
    inbox: Vec<WorkerIn>,
    bytes: usize,
    memo: Option<String>,
    groups: Vec<GroupOrder>,
    log_budget: usize,
    load: f32,
    call_fuel: u64,
    retry_at: u32,
    // Last non-overlapping control orders, bounded by the army size.
    controls: Vec<Order>,
}
fn ids(order: &Order) -> Option<&[u32]> {
    match order {
        Order::Move { units, .. }
        | Order::Attack { units, .. }
        | Order::Hold { units }
        | Order::Target { units, .. }
        | Order::Mine { units, .. }
        | Order::Repair { units, .. } => Some(units),
        _ => None,
    }
}
// A valid finite JS number can overflow f32 during deserialization. JSON
// writes infinity as null, which would poison the replay for every seat.
fn finite(order: &Order) -> bool {
    match order {
        Order::Move { x, y, .. } | Order::Attack { x, y, .. } | Order::Rally { x, y, .. } => {
            x.is_finite() && y.is_finite()
        }
        Order::Build { x, y, .. } => x.is_none_or(f32::is_finite) && y.is_none_or(f32::is_finite),
        _ => true,
    }
}
impl Seat {
    fn new(bot: Option<Bot>, telegraph: bool, radius: f32) -> Self {
        Self {
            bot,
            alive: true,
            level: telegraph.then_some(ViewLevel::Brief),
            radius,
            pending: vec![],
            inbox: vec![],
            bytes: 0,
            memo: None,
            groups: vec![],
            log_budget: 32768,
            load: 0.,
            call_fuel: 0,
            retry_at: 0,
            controls: vec![],
        }
    }
    fn repeat(&mut self, order: &Order) -> bool {
        if let Some(units) = ids(order) {
            if units.is_empty() || units.len() > 60 {
                return true;
            }
            if self.controls.contains(order) {
                return true;
            }
            self.controls
                .retain(|o| !ids(o).unwrap().iter().any(|i| units.contains(i)));
            if self.controls.len() >= 60 {
                self.controls.remove(0);
            }
            self.controls.push(order.clone());
        }
        if let Order::Build { unit, .. } = order {
            self.controls.retain(|o| {
                !matches!(o, Order::Mine { .. })
                    && !unit.is_some_and(|id| ids(o).unwrap().contains(&id))
            });
        }
        false
    }
    fn accept(&mut self, msg: WorkerIn) {
        if self.level.is_none() {
            return;
        }
        match msg {
            WorkerIn::WantViews { level, .. } => self.level = Some(level),
            WorkerIn::Telegram {
                ref orders,
                ref memo,
                ref say,
                ..
            } => {
                let bytes = serde_json::to_vec(orders).unwrap().len()
                    + memo.as_ref().map_or(0, String::len)
                    + say.as_ref().map_or(0, String::len);
                if self.bytes + bytes <= 2048 && self.inbox.len() < 32 {
                    self.bytes += bytes;
                    self.inbox.push(msg);
                }
            }
            _ => {}
        }
    }
    fn beat(
        &mut self,
        tick: u32,
        emit: &mut impl FnMut(&WorkerOut) -> Result<()>,
    ) -> Result<Vec<Order>> {
        self.bytes = 0;
        let mut direct = vec![];
        for input in self.inbox.drain(..) {
            let WorkerIn::Telegram {
                seat,
                orders,
                memo,
                say,
            } = input
            else {
                continue;
            };
            if let Some(text) = say {
                emit(&WorkerOut::Telegram { seat, tick, text })?;
            }
            if memo.is_some() {
                self.memo = memo;
            }
            for order in orders {
                match order {
                    TeleOrder::Direct(o) => direct.push(o),
                    TeleOrder::Group(g) => {
                        self.groups.retain(|p| p.group != g.group);
                        if g.action != "auto" && self.groups.len() < 32 {
                            self.groups.push(g);
                        }
                    }
                }
            }
        }
        Ok(direct)
    }

    fn tick(
        &mut self,
        seat: u8,
        sim: &Sim,
        total: &mut u64,
        orders: &mut Vec<SeatOrder>,
        emit: &mut impl FnMut(&WorkerOut) -> Result<()>,
    ) -> Result<()> {
        let tick = sim.tick();
        let beat = tick.is_multiple_of(BEAT_TICKS);
        let direct = if beat { self.beat(tick, emit)? } else { vec![] };
        let need_view = (beat && self.level.is_some())
            || (self.alive && self.bot.as_ref().is_some_and(Bot::ready));
        let view = need_view.then(|| sim.view(seat));
        if let Some(v) = &view {
            self.alive = v.players[0].alive;
            if let Some(level) = self.level.filter(|_| beat) {
                emit(&WorkerOut::View {
                    seat,
                    tick,
                    beat: tick / BEAT_TICKS,
                    level,
                    body: views::render(level, v, self.radius),
                })?;
            }
            // Reissuing an attack after one member arrives resets paths for
            // the rest of the group. Mining and repair can need a fresh job.
            self.controls.retain(|o| {
                ids(o).unwrap().iter().all(|id| {
                    v.units.iter().any(|u| {
                        u.id == *id
                            && (matches!(o, Order::Attack { .. } | Order::Move { .. })
                                || u.state.as_deref() != Some("idle"))
                    })
                })
            });
        }
        self.load = 0.;
        if !self.alive {
            self.bot = None;
            return Ok(());
        }
        let mut due = vec![];
        self.pending.retain(|(t, order)| {
            if *t <= tick {
                due.push(order.clone());
                false
            } else {
                true
            }
        });
        if let Some(bot) = self.bot.as_mut().filter(|_| tick >= self.retry_at) {
            let slice = bot.advance(view.as_ref(), &self.groups, self.memo.as_deref());
            *total += slice.fuel;
            self.call_fuel += slice.fuel;
            self.load = self.call_fuel as f32 / FUEL_PER_TICK as f32;
            if slice.complete {
                self.call_fuel = 0;
            }
            // The same view can trigger two successive requests before the
            // first purchase is reflected. Never buy the last unit twice.
            for (when, order) in slice.orders {
                if matches!(order, Order::Build { .. } | Order::Train { .. })
                    && (due.contains(&order) || self.pending.iter().any(|(_, o)| o == &order))
                {
                    continue;
                }
                self.pending.push((when, order));
            }
            if slice.error.is_some() && !slice.timed_out {
                // Bound repeated construction costs on persistent exceptions.
                self.retry_at = tick + MAX_SLICES;
            }
            for (level, text) in slice
                .error
                .into_iter()
                .map(|s| ("error", s))
                .chain(slice.logs.into_iter().map(|s| ("log", s)))
            {
                if self.log_budget == 0 {
                    break;
                }
                self.log_budget = self.log_budget.saturating_sub(text.len() + 32);
                emit(&WorkerOut::Log {
                    seat,
                    tick,
                    level: level.into(),
                    text,
                })?;
            }
        }
        // The commander has the last word, and reserved room under the cap.
        due.truncate(MAX_ORDERS_PER_TICK.saturating_sub(direct.len()));
        due.extend(direct);
        for order in due.into_iter().take(MAX_ORDERS_PER_TICK) {
            if finite(&order) && !self.repeat(&order) {
                orders.push(SeatOrder { seat, order });
            }
        }
        Ok(())
    }
}

pub fn play(
    start: &WorkerStart,
    mut input: impl FnMut() -> Option<WorkerIn>,
    mut emit: impl FnMut(&WorkerOut) -> Result<()>,
) -> Result<MatchResult> {
    let cfg = &start.config;
    ensure!(cfg.rules == RULES_VERSION, "unsupported rules");
    ensure!(
        (2..=MAX_PLAYERS).contains(&cfg.players) && cfg.players as usize == start.seats.len(),
        "expected 2..8 seats matching config"
    );
    let mut sim = Sim::new(cfg);
    let mut seats = vec![];
    let mut errors = vec![];
    for (i, setup) in start.seats.iter().enumerate() {
        let seat = i as u8;
        let map = sim.map_info(seat);
        let seed = cfg
            .seed
            .wrapping_add((seat as u64 + 1).wrapping_mul(0x9e3779b97f4a7c15));
        let bot = match Bot::new(setup.script.as_deref().unwrap_or(HOUSE), seed, &map) {
            Ok(bot) => Some(bot),
            Err(e) => {
                errors.push(WorkerOut::Log {
                    seat,
                    tick: 0,
                    level: "error".into(),
                    text: format!("{e:#}"),
                });
                None
            }
        };
        seats.push(Seat::new(bot, setup.telegraph, map.world_radius));
    }
    emit(&WorkerOut::Ready)?;
    for error in errors {
        emit(&error)?;
    }
    let mut speed = start.speed;
    let mut due = Instant::now();
    let mut totals = vec![0; seats.len()];
    let mut log = verify::Log::new();
    for tick in 0..MATCH_TICKS {
        if start.realtime {
            let now = Instant::now();
            std::thread::sleep(due.saturating_duration_since(now));
            // Make up for a short delay, but don't race through a long one.
            due = due.max(now.checked_sub(Duration::from_secs(1)).unwrap_or(now));
        }
        let mut snapshot = tick % 300 == 0;
        for _ in 0..128 {
            let Some(msg) = input() else { break };
            match msg {
                WorkerIn::Stop => bail!("match stopped"),
                WorkerIn::Snapshot => snapshot = true,
                WorkerIn::Speed { speed: s } => {
                    speed = s;
                    due = Instant::now();
                }
                WorkerIn::Telegram { seat, .. } | WorkerIn::WantViews { seat, .. } => {
                    if let Some(s) = seats.get_mut(seat as usize) {
                        s.accept(msg);
                    }
                }
            }
        }
        due += Duration::from_secs_f32(1. / (TPS as f32 * speed.clamp(0.1, 100.)));
        if snapshot {
            emit(&WorkerOut::Snapshot {
                tick,
                sim: STANDARD.encode(postcard::to_stdvec(&sim)?),
            })?;
        }
        let mut orders = vec![];
        for (i, s) in seats.iter_mut().enumerate() {
            s.tick(i as u8, &sim, &mut totals[i], &mut orders, &mut emit)?;
        }
        sim.set_fuel(&totals);
        sim.step(&orders);
        if !orders.is_empty() || tick % 10 == 0 {
            let frame = Frame {
                tick,
                orders,
                hash: (tick % 50 == 0).then(|| format!("{:016x}", sim.hash())),
                load: (tick % 10 == 0).then(|| seats.iter().map(|s| s.load).collect()),
            };
            log.record(&frame)?;
            emit(&WorkerOut::Frame(frame))?;
        }
        if let Some(result) = sim.result() {
            drop(seats);
            let hash = sim.hash();
            log.verify(cfg, sim.tick(), hash, &totals)?;
            emit(&WorkerOut::End {
                result: result.clone(),
                final_hash: format!("{hash:016x}"),
            })?;
            return Ok(result);
        }
    }
    bail!("simulation did not end at bell")
}

/// Gzipped JSONL for offline matches, in the spectator replay format.
pub fn offline(start: &WorkerStart, writer: Option<&mut dyn Write>) -> Result<MatchResult> {
    let mut replay = writer.map(|w| GzEncoder::new(w, Compression::fast()));
    if let Some(w) = &mut replay {
        let header = ReplayHeader {
            match_id: start.match_id.clone(),
            config: start.config.clone(),
            names: start.seats.iter().map(|s| s.name.clone()).collect(),
            started_at: None,
        };
        serde_json::to_writer(&mut *w, &header)?;
        w.write_all(b"\n")?;
    }
    let result = play(
        start,
        || None,
        |msg| {
            match msg {
                WorkerOut::Frame(frame) => {
                    if let Some(w) = &mut replay {
                        serde_json::to_writer(&mut *w, frame)?;
                        w.write_all(b"\n")?;
                    }
                }
                WorkerOut::Log {
                    seat,
                    tick,
                    level,
                    text,
                } => eprintln!("[{tick} seat {seat} {level}] {text}"),
                WorkerOut::End { final_hash, .. } => eprintln!("verified {final_hash}"),
                _ => {}
            }
            Ok(())
        },
    )?;
    if let Some(w) = replay {
        w.finish()?;
    }
    Ok(result)
}
