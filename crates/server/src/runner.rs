use super::*;
use accounts::auth;
use anyhow::{ensure, Context};
use flate2::{write::GzEncoder, Compression};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
pub mod rating;

type Stream = broadcast::Sender<Arc<String>>;
pub struct Live {
    pub abort: tokio::task::AbortHandle,
    pub done: bool,
    /// What the worker was last told.
    pub speed: f32,
    /// Where the match was when its pace was last checked at this speed.
    paced_tick: Option<u32>,
    input: mpsc::Sender<WorkerIn>,
    views: Vec<watch::Sender<V>>,
    used: Vec<usize>,
    logs: Vec<Vec<V>>,
    stream: Stream,
    header: ReplayHeader,
    sim: Option<String>,
    snapshot: u32,
    tick: u32,
    tail: Vec<Arc<String>>,
}
impl Live {
    pub fn broadcast_started(&self) -> bool {
        self.sim.is_some()
    }
    pub fn tick(&self) -> u32 {
        self.tick
    }
    pub fn watched(&self) -> bool {
        self.stream.receiver_count() > 0
    }
    /// Change the pace. Returns ticks played and ticks asked for in the last
    /// `seconds`, once there is something to compare.
    pub fn set_pace(&mut self, speed: f32, seconds: Option<f32>) -> Option<(f32, f32)> {
        if (self.speed - speed).abs() > 0.01 {
            // Try again soon if the queue is full.
            if self.input.try_send(WorkerIn::Speed { speed }).is_ok() {
                self.speed = speed;
            }
            self.paced_tick = None;
            return None;
        }
        // Loading the scripts takes a moment, so only count from the first ticks.
        let seconds = seconds.filter(|_| self.tick > 0)?;
        let before = self.paced_tick.replace(self.tick)?;
        Some((
            (self.tick - before) as f32,
            seconds * TPS as f32 * self.speed,
        ))
    }
    fn publish(&mut self, event: WorkerOut) {
        let msg = match event {
            WorkerOut::Snapshot { tick, sim } => {
                self.tail.clear();
                self.snapshot = tick;
                self.tick = tick;
                self.sim = Some(sim);
                // Wake clients that arrived before the initial snapshot.
                let _ = self.stream.send(Arc::new(String::new()));
                return;
            }
            WorkerOut::Frame(frame) => {
                self.tick = frame.tick + 1;
                SpectateMsg::Frames {
                    frames: vec![frame],
                }
            }
            WorkerOut::Telegram { seat, tick, text } => SpectateMsg::Telegram { seat, tick, text },
            WorkerOut::End { result, .. } => SpectateMsg::End { result },
            _ => return,
        };
        let msg = Arc::new(serde_json::to_string(&msg).unwrap());
        self.tail.push(msg.clone());
        let _ = self.stream.send(msg);
    }
}
impl Core {
    pub fn launch(&mut self, app: &App, g: Game, start: WorkerStart) {
        let (input, rx) = mpsc::channel(64);
        let n = g.seats.len();
        let header = ReplayHeader {
            match_id: g.id.clone(),
            config: start.config.clone(),
            names: g.seats.iter().map(|s| s.name.clone()).collect(),
            started_at: g.started_at,
        };
        let job = Job {
            app: app.clone(),
            start,
            header: header.clone(),
            worker: self.worker.clone(),
            dir: self.replays.clone(),
            delay: Duration::from_secs(g.delay_s.into()),
            cap: self.cap,
            automatic: g.automatic && !g.showcase,
        };
        let speed = job.start.speed;
        let abort = tokio::spawn(job.run(rx)).abort_handle();
        self.live.insert(
            g.id,
            Live {
                abort,
                done: false,
                speed,
                paced_tick: None,
                input,
                views: (0..n).map(|_| watch::channel(V::Null).0).collect(),
                used: vec![0; n],
                logs: vec![vec![]; n],
                stream: broadcast::channel(128).0,
                header,
                sim: None,
                snapshot: 0,
                tick: 0,
                tail: vec![],
            },
        );
    }
    fn finish(&mut self, id: &str, end: WorkerOut) -> Result<()> {
        let WorkerOut::End { ref result, .. } = end else {
            return Err(missing());
        };
        let mut g = self.game(id)?;
        let l = self.live.get_mut(id).ok_or_else(missing)?;
        g.result = Some(result.clone());
        g.status = "finished".into();
        g.ended_at = Some(now());
        let tx = self.db.transaction()?;
        g.save(&tx)?;
        rating::update(&tx, &mut self.fit, &g, result)?;
        for (i, s) in g.seats.iter().enumerate().filter(|(_, s)| s.owner != 0) {
            let won = result.winner as usize == i;
            let d = &s.declared;
            tx.execute(
                "insert into versions(owner,version,played,wins,knockouts,rating,written_by,run_by,first_at,last_at)
                 select id,?2,1,?3,?4,elo,?5,?6,?7,?7 from accounts where id=?1
                 on conflict(owner,version) do update set played=played+1,wins=wins+excluded.wins,
                 knockouts=knockouts+excluded.knockouts,rating=excluded.rating,
                 written_by=excluded.written_by,run_by=excluded.run_by,last_at=excluded.last_at",
                params![
                    s.owner,
                    d.version.as_deref().unwrap_or(""),
                    won,
                    won && matches!(result.how, WinKind::Knockout),
                    d.written_by.as_ref().map(|v| json!(v).to_string()),
                    d.run_by.as_ref().map(|v| json!(v).to_string()),
                    now()
                ],
            )?;
        }
        for (s, logs) in g.seats.iter().zip(&l.logs) {
            tx.execute(
                "insert into history select id,?,? from accounts where id=?",
                params![id, json!(logs).to_string(), s.owner],
            )?;
        }
        tx.commit()?;
        self.last.extend(g.last_matches(now()));
        self.results += 1;
        if g.automatic {
            self.ladder_ends.push_back(now());
        }
        l.publish(end);
        self.games.remove(id);
        self.live.remove(id);
        Ok(())
    }
    fn position(&self, id: &str, user: Option<i64>, tele: bool) -> Result<usize> {
        let uid = auth(user)?;
        self.games
            .get(id)
            .and_then(|g| {
                g.seats
                    .iter()
                    .position(|s| s.owner == uid && (!tele || s.telegraph))
            })
            .ok_or_else(|| {
                Error(
                    403,
                    "Use the key of a participating telegraph player in a running game.".into(),
                )
            })
    }
    fn views(&self, id: &str, user: Option<i64>, level: ViewLevel) -> Result<watch::Receiver<V>> {
        let seat = self.position(id, user, true)?;
        let l = self.live.get(id).ok_or_else(missing)?;
        let want = l.input.try_send(WorkerIn::WantViews {
            seat: seat as u8,
            level,
        });
        // A closed channel means that the match is over: the last view says so.
        if let Err(mpsc::error::TrySendError::Full(_)) = want {
            return Err(limited());
        }
        Ok(l.views[seat].subscribe())
    }
    fn orders(&mut self, id: &str, user: Option<i64>, b: V, size: usize) -> Result<V> {
        let i = self.position(id, user, true)?;
        let l = self.live.get_mut(id).ok_or_else(missing)?;
        let current = l.views[i].borrow()["beat"]
            .as_u64()
            .ok_or_else(|| bad("Wait for your first view."))?;
        if !b["beat"].is_null() && b["beat"].as_u64() != Some(current) {
            return fail(409, "Get the latest view and submit its beat.");
        }
        if l.used[i] + size > 2048 {
            return fail(
                429,
                "Use at most 2048 bytes per beat. Wait for the next view.",
            );
        }
        let orders: Vec<TeleOrder> = serde_json::from_value(b["orders"].clone())
            .map_err(|_| bad("Send an orders array with valid 'do' actions."))?;
        if orders.len() > MAX_ORDERS_PER_TICK {
            return fail(400, "Send at most 32 orders.");
        }
        let msg = WorkerIn::Telegram {
            seat: i as u8,
            orders,
            memo: b.get("memo").map(V::to_string),
            say: b["say"].as_str().map(String::from),
        };
        l.input.try_send(msg).map_err(|e| match e {
            mpsc::error::TrySendError::Full(_) => limited(),
            _ => Error(
                409,
                "The match is over. Its result is in the last view.".into(),
            ),
        })?;
        l.used[i] += size;
        Ok(json!({"ok":true,"beat":current}))
    }
}

type Lines = BufReader<tokio::process::ChildStdout>;
async fn line(reader: &mut Lines) -> anyhow::Result<Vec<u8>> {
    let mut buf = Vec::new();
    reader
        .take(4 * 1024 * 1024)
        .read_until(b'\n', &mut buf)
        .await?;
    ensure!(
        buf.last() == Some(&b'\n'),
        "worker stopped or line too large"
    );
    Ok(buf)
}
async fn send(input: &mut tokio::process::ChildStdin, msg: &impl Serialize) -> anyhow::Result<()> {
    let mut data = serde_json::to_vec(msg)?;
    data.push(b'\n');
    input.write_all(&data).await?;
    Ok(())
}
// A restart only retains finalized replays. Restrict cleanup to filenames
// generated by this server, including when an operator changes AR_REPLAYS.
fn is_replay(path: &Path, extension: &str) -> bool {
    path.extension().is_some_and(|s| s == extension)
        && path
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.len() == 20 && s.bytes().all(|x| x.is_ascii_hexdigit()))
}
pub fn prepare_replays(dir: &Path, cap: u64) -> anyhow::Result<()> {
    fs::create_dir_all(dir)?;
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if is_replay(&path, "part") {
            fs::remove_file(path)?
        }
    }
    trim(dir, cap)
}
pub fn trim(dir: &Path, cap: u64) -> anyhow::Result<()> {
    let mut files = vec![];
    let mut total = 0;
    for file in fs::read_dir(dir)? {
        let f = file?;
        if is_replay(&f.path(), "gz") {
            let Ok(meta) = f.metadata() else { continue };
            total += meta.len();
            files.push((meta.modified()?, f.path(), meta.len()));
        }
    }
    files.sort();
    for (_, p, n) in files {
        if total <= cap {
            break;
        }
        // Another trim or the clean-up of old matches may have been first.
        let _ = fs::remove_file(p);
        total -= n
    }
    Ok(())
}
struct Job {
    app: App,
    start: WorkerStart,
    header: ReplayHeader,
    worker: PathBuf,
    dir: PathBuf,
    delay: Duration,
    cap: u64,
    /// Runs faster than real time whenever nobody watches.
    automatic: bool,
}
struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
impl Job {
    async fn run(self, rx: mpsc::Receiver<WorkerIn>) {
        let id = &self.start.match_id;
        let tmp = Temp(self.dir.join(format!("{id}.part")));
        let mut pending = VecDeque::new();
        let outcome = timeout(
            Duration::from_secs(900),
            self.drive(rx, &tmp.0, &mut pending),
        )
        .await;
        if let Some(l) = self.app.lock().unwrap().live.get_mut(id) {
            l.done = true;
            // Tell the players at once. Spectators still see the delayed ending.
            let result = match &outcome {
                Ok(Ok(WorkerOut::End { result, .. })) => json!(result),
                _ => V::Null,
            };
            for view in &l.views {
                view.send_modify(|v| {
                    v["over"] = json!(true);
                    v["result"] = result.clone();
                });
            }
        }
        let until = tokio::time::Instant::now() + self.delay;
        while let Some((at, msg)) = pending.pop_front() {
            tokio::time::sleep_until(at).await;
            if let Some(l) = self.app.lock().unwrap().live.get_mut(id) {
                l.publish(msg)
            }
        }
        tokio::time::sleep_until(until).await;
        // Looking at every stored replay takes a while with many of them, so
        // don't do it after each match, nor while holding the lock.
        static ENDED: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        if ENDED.fetch_add(1, std::sync::atomic::Ordering::Relaxed) % 50 == 0 {
            let (dir, cap) = (self.dir.clone(), self.cap);
            tokio::task::spawn_blocking(move || {
                if let Err(e) = trim(&dir, cap) {
                    eprintln!("could not trim replays: {e}")
                }
            });
        }
        let mut c = self.app.lock().unwrap();
        if !c.live.contains_key(id) {
            return;
        }
        match outcome {
            Ok(Ok(end)) => {
                let path = self.dir.join(format!("{id}.gz"));
                if fs::rename(&tmp.0, path).is_ok() && c.finish(id, end).is_ok() {
                    return;
                }
                eprintln!("could not finalize match {id}")
            }
            err => eprintln!("void match {id}: {err:?}"),
        }
        let _ = c.cancel(id);
        c.ladder_next = now() + 10;
    }
    async fn drive(
        &self,
        mut rx: mpsc::Receiver<WorkerIn>,
        tmp: &Path,
        pending: &mut VecDeque<(tokio::time::Instant, WorkerOut)>,
    ) -> anyhow::Result<WorkerOut> {
        let mut child = isolation::spawn(&self.worker, false)?;
        // Give way to matches that people play or watch, and to web requests.
        if let Some(pid) = child.id().filter(|_| self.automatic) {
            isolation::yield_cpu(pid);
        }
        let mut stdin = child.stdin.take().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let mut replay = GzEncoder::new(fs::File::create(tmp)?, Compression::fast());
        writeln!(replay, "{}", json!(self.header))?;
        send(&mut stdin, &self.start).await?;
        // Keep partial reads alive while telegrams arrive.
        let mut read = Box::pin(line(&mut output));
        let mut total = 0usize;
        loop {
            let data = tokio::select! {
            msg=rx.recv()=>{send(&mut stdin,&msg.context("match cancelled")?).await?;continue}
            data=&mut read=>data?,
            };
            drop(read);
            read = Box::pin(line(&mut output));
            let event: WorkerOut = serde_json::from_slice(&data)?;
            let id = &self.start.match_id;
            match event {
                WorkerOut::Ready => {
                    send(&mut stdin, &WorkerIn::Snapshot).await?;
                    continue;
                }
                WorkerOut::Failed { reason } => anyhow::bail!("worker failed: {reason}"),
                WorkerOut::End { ref result, .. } => {
                    let mut placing = result.placing.clone();
                    placing.sort_unstable();
                    ensure!(
                        placing == (0..self.start.config.players).collect::<Vec<_>>()
                            && result.placing.first() == Some(&result.winner),
                        "invalid placing"
                    );
                    replay.finish()?;
                    return Ok(event);
                }
                WorkerOut::Frame(ref f) => {
                    writeln!(replay, "{}", json!(f))?;
                }
                _ => (),
            }
            let mut c = self.app.lock().unwrap();
            let l = c.live.get_mut(id).context("cancelled")?;
            match event {
                WorkerOut::View { seat, beat, .. } => {
                    let i = seat as usize;
                    let view = l.views.get(i).context("invalid seat")?;
                    if view.borrow()["beat"] != beat {
                        l.used[i] = 0
                    }
                    view.send_replace(json!(event));
                }
                WorkerOut::Log {
                    seat,
                    tick,
                    level,
                    text,
                } => {
                    let logs = l.logs.get_mut(seat as usize).context("invalid seat")?;
                    if logs.len() < 128 {
                        logs.push(json!({"tick":tick,"level":level,"text":text.chars().take(1024).collect::<String>()}))
                    }
                }
                _ => {
                    total += data.len();
                    ensure!(total <= 128 * 1024 * 1024, "worker stream limit");
                    pending.push_back((tokio::time::Instant::now() + self.delay, event));
                }
            }
            while pending
                .front()
                .is_some_and(|(at, _)| *at <= tokio::time::Instant::now())
            {
                l.publish(pending.pop_front().unwrap().1)
            }
        }
    }
}
struct TestSlot(App);
impl Drop for TestSlot {
    fn drop(&mut self) {
        self.0.lock().unwrap().tests -= 1
    }
}
struct Waiting(App);
impl Drop for Waiting {
    fn drop(&mut self) {
        self.0.lock().unwrap().waiting -= 1
    }
}
async fn trial(worker: &Path, source: &str, start: Option<WorkerStart>) -> anyhow::Result<V> {
    let mut child = isolation::spawn(worker, start.is_none())?;
    // Checks and /test runs go flat out: give way to live matches on the same core.
    if let Some(pid) = child.id() {
        isolation::yield_cpu(pid);
    }
    let mut input = child.stdin.take().unwrap();
    let mut reader = BufReader::new(child.stdout.take().unwrap());
    let Some(start) = start else {
        input.write_all(source.as_bytes()).await?;
        drop(input);
        let result = serde_json::from_slice(&line(&mut reader).await?)?;
        ensure!(child.wait().await?.success());
        return Ok(result);
    };
    send(&mut input, &start).await?;
    let mut logs = vec![];
    let header = ReplayHeader {
        match_id: start.match_id,
        config: start.config,
        names: start.seats.into_iter().map(|s| s.name).collect(),
        started_at: None,
    };
    // Tests are private, transient and never enter the public game index.
    // Bound both compressed transfer size and the browser's decompressed input.
    const COMPRESSED_LIMIT: usize = 1024 * 1024;
    const TEXT_LIMIT: usize = 16 * 1024 * 1024;
    let mut replay = GzEncoder::new(Vec::new(), Compression::fast());
    serde_json::to_writer(&mut replay, &header)?;
    replay.write_all(b"\n")?;
    let mut bytes = 0;
    loop {
        let message: WorkerOut = serde_json::from_slice(&line(&mut reader).await?)?;
        match message {
            WorkerOut::Frame(frame)
                if bytes <= TEXT_LIMIT && replay.get_ref().len() <= COMPRESSED_LIMIT =>
            {
                let line = serde_json::to_vec(&frame)?;
                bytes += line.len() + 1;
                replay.write_all(&line)?;
                replay.write_all(b"\n")?;
            }
            WorkerOut::End { result, .. } => {
                let mut response = json!({
                    "result":result,"logs":logs,"fuel":result.stats.first().map(|s|s.fuel)
                });
                let compressed = replay.finish()?;
                if bytes <= TEXT_LIMIT && compressed.len() <= COMPRESSED_LIMIT {
                    let mut text = String::new();
                    flate2::read::GzDecoder::new(&compressed[..]).read_to_string(&mut text)?;
                    response["replay"] = V::String(text);
                } else {
                    response["replay_omitted"] = json!(
                        "Replay exceeds the inline limit. Try fewer opponents or an offline match."
                    );
                }
                return Ok(response);
            }
            WorkerOut::Log { seat: 0, tick, level, text } if logs.len() < 128 => {
                logs.push(json!({"tick":tick,"level":level,"text":text.chars().take(1024).collect::<String>()}))
            }
            WorkerOut::Failed { reason } => return Ok(json!({"error":reason})),
            _ => (),
        }
    }
}
/// Production readiness means both the checker and threaded match loop work
/// inside the service's actual sandbox. Do this before accepting traffic.
pub async fn check_worker(worker: &Path) -> anyhow::Result<()> {
    let source = "function think(g){g.resign()}";
    let check = timeout(Duration::from_secs(5), trial(worker, source, None)).await??;
    ensure!(check["ok"] == true, "isolated worker --check failed");
    let start = WorkerStart {
        match_id: "health".into(),
        realtime: false,
        speed: 1.,
        config: MatchConfig {
            rules: RULES_VERSION,
            seed: 1,
            map: MapKind::Foundry,
            players: 2,
        },
        seats: vec![
            SeatSetup {
                name: "probe".into(),
                script: Some(source.into()),
                telegraph: false,
            },
            SeatSetup {
                name: "house".into(),
                script: None,
                telegraph: false,
            },
        ],
    };
    let out = timeout(Duration::from_secs(8), trial(worker, source, Some(start))).await??;
    ensure!(
        out["result"]["winner"] == 1 && out["result"]["end_tick"].as_u64().is_some_and(|t| t < 30),
        "isolated health match failed"
    );
    Ok(())
}

async fn test(app: App, id: i64, source: &str, slot: Option<&str>, b: &V) -> Result<V> {
    if source.is_empty() || source.len() > MAX_SCRIPT_BYTES {
        return fail(400, "Send JavaScript source of 1 to 262144 bytes.");
    }
    let start = if let Some(s) = slot {
        if !accounts::name_ok(s, 1) {
            return fail(
                400,
                "Use 1 to 32 letters, digits, hyphens or underscores for the slot.",
            );
        }
        app.lock().unwrap().script_room(id, s, source.len())?;
        None
    } else {
        let vs = b["vs"]
            .as_array()
            .cloned()
            .unwrap_or_else(|| vec![json!("starter")]);
        if !(1..=7).contains(&vs.len()) {
            return fail(400, "Choose one to seven starter opponents.");
        }
        let mut seats = vec![SeatSetup {
            name: "You".into(),
            script: Some(source.into()),
            telegraph: false,
        }];
        for (i, v) in vs.iter().enumerate() {
            let bot = v.as_str().unwrap_or("");
            let source = match bot {
                "starter" => include_str!("../../../bots/starter.js"),
                "rush" => include_str!("../../../bots/rush.js"),
                "economy" => include_str!("../../../bots/economy.js"),
                "relay" => include_str!("../../../bots/relay.js"),
                "house" => include_str!("../../../bots/house.js"),
                _ => return fail(400, "Choose starter, rush, economy, relay or house."),
            };
            seats.push(SeatSetup {
                name: format!("{bot} {i}"),
                script: Some(source.into()),
                telegraph: false,
            })
        }
        let seed = if b["seed"].is_null() {
            1
        } else {
            b["seed"]
                .as_u64()
                .filter(|v| *v < (1u64 << 53))
                .ok_or_else(|| bad("Use a non-negative seed below 2^53."))?
        };
        Some(WorkerStart {
            match_id: "test".into(),
            config: MatchConfig {
                map: games::map(b["map"].as_str().unwrap_or(""))?,
                players: seats.len() as u8,
                rules: RULES_VERSION,
                seed,
            },
            seats,
            realtime: false,
            speed: 1.,
        })
    };
    // One test at a time. Others wait in line for a while before they are told to come back.
    app.lock().unwrap().waiting += 1;
    let waiting = Waiting(app.clone());
    // An upload is a short check, so it can wait longer and still answer in a minute.
    let patience = if slot.is_some() { 180 } else { 100 };
    let mut waits = 0;
    let worker = loop {
        {
            let mut c = app.lock().unwrap();
            let live = c.live.values().filter(|l| !l.done).count();
            if c.tests == 0 && live < c.settings.max_matches {
                c.tests += 1;
                break c.worker.clone();
            }
        }
        waits += 1;
        if waits > patience {
            return fail(503, "All workers are busy. Try again shortly.");
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    };
    let _slot = TestSlot(app.clone());
    drop(waiting);
    let out = timeout(
        Duration::from_secs(if slot.is_some() { 10 } else { 60 }),
        trial(&worker, source, start),
    )
    .await
    .map_err(|_| bad("Test timed out. Simplify the script."))?
    .map_err(|e| {
        eprintln!("test worker: {e}");
        Error(503, "Worker unavailable. Retry shortly.".into())
    })?;
    if let Some(e) = out["error"].as_str() {
        return fail(422, &format!("Fix the script and retry. {e}"));
    }
    if let Some(s) = slot {
        if out["ok"] != true {
            return fail(422, "Script check failed. Check the source.");
        }
        let c = app.lock().unwrap();
        // Again under the lock that stores it: other uploads may have finished.
        c.script_room(id, s, source.len())?;
        let t = now();
        c.db.execute(
            "insert or replace into scripts values(?,?,?,?)",
            params![id, s, source, t],
        )?;
        let active: bool = c.db.query_row(
            "select active_script is ? from accounts where id=?",
            params![s, id],
            |r| r.get(0),
        )?;
        return Ok(json!({"slot":s,"updated_at":t,"active":active}));
    }
    Ok(out)
}

fn level(q: &QueryMap) -> Result<ViewLevel> {
    serde_json::from_value(json!(q.get("level").map(String::as_str).unwrap_or("brief")))
        .map_err(|_| bad("Choose brief, board or field."))
}
pub async fn api(
    app: App,
    m: &str,
    r: &[&str],
    user: Option<i64>,
    q: &QueryMap,
    b: V,
    raw: Bytes,
) -> Result<Response> {
    let out = match (m, r) {
        ("PUT", ["scripts", slot]) => {
            test(
                app,
                auth(user)?,
                std::str::from_utf8(&raw).map_err(|_| bad("Use UTF-8 JavaScript."))?,
                Some(slot),
                &b,
            )
            .await?
        }
        ("POST", ["test"]) => {
            test(
                app,
                auth(user)?,
                field(&b, "source", MAX_SCRIPT_BYTES)?,
                None,
                &b,
            )
            .await?
        }
        ("POST", ["matches", id, "orders"]) => {
            app.lock().unwrap().orders(id, user, b, raw.len())?
        }
        ("GET", ["matches", id, "view"]) => {
            let level = level(q)?;
            let after = q
                .get("after")
                .map(|v| v.parse::<u64>().map_err(|_| bad("Send a numeric beat.")))
                .transpose()?;
            let mut rx = app.lock().unwrap().views(id, user, level)?;
            let latest = timeout(
                Duration::from_secs(20),
                rx.wait_for(|v| {
                    v["over"] == true
                        || v["level"] == json!(level)
                            && v["beat"]
                                .as_u64()
                                .is_some_and(|b| after.is_none_or(|a| b > a))
                }),
            )
            .await
            .map_err(|_| Error(408, "No new view. Retry or check match status.".into()))?
            .map_err(|_| missing())?
            .clone();
            // Slow down commanders that keep asking after the final bell.
            if latest["over"] == true && after.is_some_and(|a| Some(a) >= latest["beat"].as_u64()) {
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
            latest
        }
        ("GET", ["matches", id, "logs"]) => {
            let uid = auth(user)?;
            let c = app.lock().unwrap();
            if let Some(l) = c.live.get(*id) {
                let i = c.position(id, user, false)?;
                if c.games[*id].delay_s != 0 {
                    return fail(409, "Logs unlock after the delayed broadcast.");
                }
                json!({"logs":l.logs[i]})
            } else {
                let logs: String = c.db.query_row(
                    "select logs from history where owner=? and game=?",
                    params![uid, id],
                    |r| r.get(0),
                )?;
                json!({"logs":serde_json::from_str::<V>(&logs).map_err(|_|missing())?})
            }
        }
        ("GET", ["matches", id, "replay"]) => {
            let path = {
                let c = app.lock().unwrap();
                let g = c.game(id)?;
                if g.status != "finished" || !c.can_see(&g, user)? {
                    return Err(missing());
                }
                c.replays.join(format!("{}.gz", g.id))
            };
            let res = ServeFile::new(path)
                .oneshot(Request::new(axum::body::Body::empty()))
                .await
                .unwrap();
            if !res.status().is_success() {
                return Err(missing());
            }
            return Ok((
                [
                    ("content-type", "application/x-ndjson"),
                    ("content-encoding", "gzip"),
                ],
                res,
            )
                .into_response());
        }
        _ => return Err(missing()),
    };
    Ok(Json(out).into_response())
}
struct SocketSlot(App, IpNet);
impl Drop for SocketSlot {
    fn drop(&mut self) {
        if let Some(r) = self.0.lock().unwrap().rates.get_mut(&self.1) {
            r.sockets -= 1
        }
    }
}
pub fn socket(
    app: App,
    (ip, user, digest): (IpAddr, Option<i64>, String),
    id: &str,
    kind: &str,
    mut ws: WebSocketUpgrade,
    protocol: String,
    q: &QueryMap,
) -> Result<Response> {
    let mut c = app.lock().unwrap();
    let g = c.games.get(id).ok_or_else(missing)?;
    if !c.can_see(g, user)? {
        return Err(missing());
    }
    let l = c.live.get(id).ok_or_else(missing)?;
    let delay = g.delay_s;
    let private = g.private;
    let views = if kind == "play" {
        Some(c.views(id, user, level(q)?)?)
    } else {
        None
    };
    if protocol.starts_with("ar_") && user.is_some() && c.key_valid(user, &hash(&protocol))? {
        ws = ws.protocols([protocol])
    }
    let stream = l.stream.subscribe();
    let net = subnet(ip);
    let max = c.settings.socket_limit;
    let r = c.rates.entry(net).or_default();
    if r.sockets >= max {
        return Err(limited());
    }
    r.sockets += 1;
    drop(c);
    let slot = SocketSlot(app.clone(), net);
    let id = id.to_owned();
    Ok(ws
        .max_message_size(2048)
        .max_frame_size(2048)
        .on_upgrade(move |socket| async move {
            let _guard = slot;
            let access = (private && user.is_some()).then(|| (user, digest.clone()));
            if let Some(rx) = views {
                let _ = play(socket, app, (user, digest), &id, rx).await;
            } else {
                let _ = watch_game(socket, app, access, &id, delay, stream).await;
            }
        }))
}
async fn write(socket: &mut WebSocket, msg: &str) -> anyhow::Result<()> {
    timeout(
        Duration::from_secs(5),
        socket.send(Message::Text(msg.to_owned().into())),
    )
    .await??;
    Ok(())
}
async fn play(
    mut socket: WebSocket,
    app: App,
    (user, digest): (Option<i64>, String),
    id: &str,
    mut rx: watch::Receiver<V>,
) -> anyhow::Result<()> {
    rx.mark_changed();
    loop {
        tokio::select! {
        result=rx.changed()=>{
        result?;
        // A rotated key or a disabled account loses its open sockets too.
        if !app.lock().unwrap().key_valid(user,&digest).is_ok_and(|v|v){return Ok(())}
        let v=rx.borrow_and_update().clone();
        if !v.is_null(){write(&mut socket,&v.to_string()).await?}
        }
        msg=socket.recv()=>match msg{
        Some(Ok(Message::Text(s)))=>{
        let b=serde_json::from_str(&s)?;
        let result={
        let mut c=app.lock().unwrap();
        if !c.key_valid(user,&digest).is_ok_and(|v|v){return Ok(())}
        c.orders(id,user,b,s.len())
        };
        if let Err(e)=result{write(&mut socket,&json!({"error":{"code":"orders","message":e.1}}).to_string()).await?}
        }
        Some(Ok(Message::Ping(_)|Message::Pong(_)))=>(),
        _=>return Ok(())
        }
        }
    }
}
async fn watch_game(
    mut socket: WebSocket,
    app: App,
    access: Option<(Option<i64>, String)>,
    id: &str,
    delay: u32,
    mut rx: broadcast::Receiver<Arc<String>>,
) -> anyhow::Result<()> {
    let (hello, tail) = loop {
        let init = {
            let c = app.lock().unwrap();
            let l = c.live.get(id).context("match ended")?;
            l.sim.as_ref().map(|sim| {
                rx = l.stream.subscribe();
                (
                    SpectateMsg::Hello {
                        header: l.header.clone(),
                        tick: l.snapshot,
                        live_tick: l.tick,
                        sim: sim.clone(),
                        delay_s: delay,
                    },
                    l.tail.clone(),
                )
            })
        };
        if let Some(v) = init {
            break v;
        }
        tokio::select! {
        m=rx.recv()=>{m?;},
        m=socket.recv()=>if !matches!(m,Some(Ok(Message::Ping(_)|Message::Pong(_)))){return Ok(())},
        _=sleep(Duration::from_secs(20))=>socket.send(Message::Ping(Bytes::new())).await?
        }
    };
    write(&mut socket, &serde_json::to_string(&hello)?).await?;
    for line in tail {
        write(&mut socket, &line).await?
    }
    loop {
        tokio::select! {
        m=rx.recv()=>{
        let msg=m?;
        // Private matches only: the key that opened them must still be good.
        if let Some((user,digest))=&access{
        if !app.lock().unwrap().key_valid(*user,digest).is_ok_and(|v|v){return Ok(())}
        }
        if !msg.is_empty(){write(&mut socket,&msg).await?}},
        m=socket.recv()=>if !matches!(m,Some(Ok(Message::Ping(_)|Message::Pong(_)))){return Ok(())}
        }
    }
}
