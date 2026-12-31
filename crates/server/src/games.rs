use super::*;
use accounts::auth;
#[derive(Clone, Serialize, Deserialize)]
pub struct Seat {
    pub owner: i64,
    pub name: String,
    pub class: String,
    pub telegraph: bool,
    script: Option<String>,
    /// Hash of the script this match runs. Never shown.
    #[serde(default)]
    pub source: Option<String>,
    pub priority: bool,
    #[serde(flatten)]
    pub declared: accounts::Declared,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Game {
    pub id: String,
    pub status: String,
    pub seats: Vec<Seat>,
    pub private: bool,
    #[serde(default)]
    pub automatic: bool,
    /// A ladder match between top bots that always runs in real time.
    #[serde(default)]
    pub showcase: bool,
    title: String,
    host: String,
    players: usize,
    map: String,
    code: Option<String>,
    fill_with_bots: bool,
    created_at: i64,
    start_at: Option<i64>,
    pub started_at: Option<i64>,
    #[serde(default)]
    pub ended_at: Option<i64>,
    pub delay_s: u32,
    pub result: Option<MatchResult>,
}
/// About two days of ladder matches, which leaves room for older hosted games
/// under the size limits of the database and the replays.
const KEEP_MATCHES: i64 = 30_000;
pub fn map(name: &str) -> Result<MapKind> {
    if name.is_empty() || name == "random" {
        return Ok(*MapKind::ALL.choose(&mut OsRng).unwrap());
    }
    serde_json::from_value(json!(name))
        .map_err(|_| bad("Choose random, foundry, gearworks or causeway."))
}
impl Game {
    fn new(seats: Vec<Seat>, title: &str) -> Self {
        Self {
            id: token()[..20].to_owned(),
            title: title.into(),
            host: seats[0].name.clone(),
            players: seats.len(),
            map: "random".into(),
            seats,
            private: false,
            automatic: false,
            showcase: false,
            code: None,
            fill_with_bots: false,
            created_at: now(),
            start_at: None,
            started_at: None,
            ended_at: None,
            delay_s: 0,
            result: None,
            status: "open".into(),
        }
    }
    pub fn public(&self, user: Option<i64>) -> V {
        let mut v = json!(self);
        if !self
            .seats
            .iter()
            .any(|s| Some(s.owner) == user && s.name == self.host)
        {
            v["code"] = V::Null
        }
        v["match_id"] = json!(self.started_at.map(|_| &self.id));
        for s in v["seats"].as_array_mut().unwrap() {
            for k in ["owner", "script", "source", "priority"] {
                s.as_object_mut().unwrap().remove(k);
            }
        }
        v
    }
    pub fn save(&self, db: &Connection) -> Result<()> {
        db.execute("insert into games values(?,?,?) on conflict(id) do update set data=excluded.data,status=excluded.status",params![self.id,self.status,json!(self).to_string()])?;
        Ok(())
    }
    fn ready(&self) -> bool {
        self.status == "queued"
            || self.seats.len() == self.players
            || self
                .start_at
                .is_some_and(|t| t <= now() && (self.seats.len() >= 2 || self.fill_with_bots))
    }
}
/// How a bot's latest public match went, for the ladder.
#[derive(Clone, Serialize)]
pub struct LastMatch {
    match_id: String,
    place: usize,
    players: usize,
    ended_at: i64,
}
impl Game {
    /// Every account in this match with its result. Empty for private matches.
    pub fn last_matches(&self, ended_at: i64) -> Vec<(i64, LastMatch)> {
        let Some(result) = self.result.as_ref().filter(|_| !self.private) else {
            return vec![];
        };
        let placed = result.placing.iter().enumerate();
        placed
            .filter_map(|(i, &seat)| Some((i, self.seats.get(seat as usize)?)))
            .filter(|(_, s)| s.owner != 0)
            .map(|(i, s)| {
                let last = LastMatch {
                    match_id: self.id.clone(),
                    place: i + 1,
                    players: self.seats.len(),
                    ended_at,
                };
                (s.owner, last)
            })
            .collect()
    }
}
/// The latest result of each bot, from the matches played before a restart.
pub fn load_last(db: &Connection) -> anyhow::Result<HashMap<i64, LastMatch>> {
    let mut last: HashMap<i64, LastMatch> = HashMap::new();
    let mut stmt = db
        .prepare("select data from games where status='finished' order by rowid desc limit 2000")?;
    for data in stmt.query_map([], |r| r.get::<_, String>(0))? {
        let g: Game = serde_json::from_str(&data?)?;
        let ticks = g.result.as_ref().map_or(0, |r| r.end_tick);
        let ended_at = g.ended_at.unwrap_or_else(|| {
            g.started_at.unwrap_or(g.created_at) + (ticks / TPS + g.delay_s) as i64
        });
        for (owner, m) in g.last_matches(ended_at) {
            if last.get(&owner).is_none_or(|l| l.ended_at < m.ended_at) {
                last.insert(owner, m);
            }
        }
    }
    Ok(last)
}
pub type Met = HashMap<i64, HashMap<i64, f64>>;
/// The best opponents for a bot out of those that are free: close in Elo, since
/// a foregone result says little, and not the ones it just played.
fn opponents(
    elo: f64,
    met: Option<&HashMap<i64, f64>>,
    free: Vec<(f64, Seat)>,
    n: usize,
) -> Vec<Seat> {
    let mut free: Vec<_> = free
        .into_iter()
        .map(|(other, s)| {
            let again = met.and_then(|m| m.get(&s.owner)).unwrap_or(&0.);
            let cost = (other - elo).abs() + 150. * again + OsRng.gen_range(0. ..60.);
            (cost, s)
        })
        .collect();
    free.sort_by(|a, b| a.0.total_cmp(&b.0));
    free.into_iter().take(n).map(|(_, s)| s).collect()
}
fn remember(met: &mut Met, seats: &[Seat]) {
    for s in seats {
        let m = met.entry(s.owner).or_default();
        m.retain(|_, v| {
            *v *= 0.7;
            *v > 0.05
        });
        for other in seats.iter().filter(|o| o.owner != s.owner) {
            *m.entry(other.owner).or_default() += 1.;
        }
    }
}
impl Core {
    pub fn update_priority(&mut self, id: i64, priority: bool) -> Result<()> {
        for seat in self.queue.iter_mut().filter(|s| s.owner == id) {
            seat.priority = priority
        }
        for g in self.games.values_mut().filter(|g| g.status != "running") {
            if let Some(seat) = g.seats.iter_mut().find(|s| s.owner == id) {
                seat.priority = priority;
                g.save(&self.db)?;
            }
        }
        Ok(())
    }
    pub fn can_see(&self, g: &Game, user: Option<i64>) -> Result<bool> {
        Ok(!g.private
            || g.seats.iter().any(|s| Some(s.owner) == user)
            || self.invited_to(user, &g.id)?)
    }
    pub fn change_settings(&mut self, s: Settings) -> Result<()> {
        let tx = self.db.transaction()?;
        let mut changes = vec![];
        let mut allowed = std::collections::HashSet::new();
        let restrict = s.play == "invited" && self.settings.play != "invited";
        if restrict {
            for id in tx
                .prepare("select distinct owner from redemptions")?
                .query_map([], |r| r.get::<_, i64>(0))?
            {
                allowed.insert(id?);
            }
            tx.execute("update accounts set active_script=null where not exists(select 1 from redemptions where owner=accounts.id)",[])?;
            for game in self.games.values().filter(|g| g.status != "running") {
                let mut g = game.clone();
                g.seats.retain(|seat| allowed.contains(&seat.owner));
                if g.seats.len() == game.seats.len() {
                    continue;
                }
                if g.seats.is_empty() {
                    g.status = "void".into()
                } else {
                    g.host = g.seats[0].name.clone();
                    g.status = "open".into();
                }
                g.save(&tx)?;
                changes.push(g);
            }
        }
        tx.execute(
            "insert or replace into settings(rowid,data) values(1,?)",
            [json!(s).to_string()],
        )?;
        tx.commit()?;
        if restrict {
            self.queue.retain(|seat| allowed.contains(&seat.owner));
            for g in changes {
                if g.status == "void" {
                    self.games.remove(&g.id);
                } else {
                    self.games.insert(g.id.clone(), g);
                }
            }
        }
        self.settings = s;
        Ok(())
    }
    /// This account's open and running games, oldest first.
    pub fn games_for(&self, id: i64) -> Vec<&Game> {
        let mut games: Vec<_> = self
            .games
            .values()
            .filter(|g| g.seats.iter().any(|s| s.owner == id))
            .collect();
        games.sort_by_key(|g| (g.created_at, &g.id));
        games
    }
    /// Places taken: games plus the live queue. Showcase matches are the
    /// server's idea and take minutes, so they don't use up a bot's places.
    pub fn entries(&self, id: i64) -> usize {
        self.games_for(id).iter().filter(|g| !g.showcase).count()
            + self.queue.iter().filter(|s| s.owner == id).count()
    }
    /// The first two different accounts in the live queue.
    fn queue_pair(&self) -> Option<(usize, usize)> {
        let mut order: Vec<_> = (0..self.queue.len()).collect();
        order.sort_by_key(|&i| !self.queue[i].priority);
        let first = *order.first()?;
        let second = order
            .into_iter()
            .find(|&i| self.queue[i].owner != self.queue[first].owner)?;
        Some((first, second))
    }
    pub fn game(&self, id: &str) -> Result<Game> {
        if let Some(g) = self.games.get(id) {
            return Ok(g.clone());
        }
        let data: String = self
            .db
            .query_row("select data from games where id=?", [id], |r| r.get(0))?;
        serde_json::from_str(&data).map_err(|_| missing())
    }
    fn public_game(&self, g: &Game, user: Option<i64>) -> V {
        let mut v = g.public(user);
        // Lobby membership is already known. Don't disclose the random map
        // draw or the shuffled seat positions before the first delayed hello.
        if g.delay_s > 0 && self.live.get(&g.id).is_some_and(|l| !l.broadcast_started()) {
            v["map"] = json!("random");
            v["seats"]
                .as_array_mut()
                .unwrap()
                .sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        }
        v
    }
    pub fn list_games(&self, user: Option<i64>, admin: bool) -> Result<Vec<V>> {
        let mut games = vec![];
        // Hosted games would drown in ladder matches, so they get a share.
        let mut stmt = self.db.prepare_cached(
            "select data from games join (
              select rowid as nr,1 as now from games where status in ('open','running','queued')
              union select * from (select rowid,0 from games where status='finished'
               and json_extract(data,'$.automatic') is not 1 order by rowid desc limit 60)
              union select * from (select rowid,0 from games
               where status not in ('open','running','queued') order by rowid desc limit 200)
             ) on nr=games.rowid order by now desc,nr desc limit 260",
        )?;
        for data in stmt.query_map([], |r| r.get::<_, String>(0))? {
            let g: Game = serde_json::from_str(&data?).map_err(|_| missing())?;
            if admin || self.can_see(&g, user)? {
                games.push(self.public_game(&g, user))
            }
        }
        Ok(games)
    }
    /// Who plays now and when the next match starts. Private games stay out.
    fn ladder_live(&self, user: Option<i64>) -> Result<V> {
        let mut playing: Vec<_> = self
            .games
            .values()
            .filter(|g| g.status == "running" && !g.private)
            .collect();
        playing.sort_by_key(|g| (g.started_at, &g.id));
        // A hosted game with a set time starts then, if enough bots are in.
        let hosted = self
            .games
            .values()
            .filter(|g| g.status == "open" && !g.private)
            .filter(|g| g.seats.len() >= 2 || g.fill_with_bots)
            .filter_map(|g| g.start_at)
            .min()
            .map(|at| (at, true));
        // Ladder matches are made when bots come free, which is at the latest
        // when the oldest match reaches its time limit.
        let ladder = if self.settings.ladder {
            playing
                .iter()
                .filter(|g| g.automatic)
                .filter_map(|g| self.live.get(&g.id))
                .map(|l| MATCH_TICKS.saturating_sub(l.tick()) as f32 / (TPS as f32 * l.speed))
                .min_by(f32::total_cmp)
                .map(|left| (now() + left.ceil() as i64, false))
        } else {
            None
        };
        let next = hosted.into_iter().chain(ladder).min();
        Ok(json!({
            "now":now(),
            "results":self.results,
            "speed":self.pace.speed,
            "per_hour":self.ladder_per_hour(),
            "playing":playing.iter().map(|g|{
                let mut v=self.public_game(g,user);
                if let Some(l)=self.live.get(&g.id){
                    v["tick"]=json!(l.tick());
                    v["speed"]=json!(l.speed);
                }
                v
            }).collect::<Vec<_>>(),
            "next":next.map(|(at,exact)|json!({"at":at,"exact":exact})),
        }))
    }
    pub fn cancel(&mut self, id: &str) -> Result<()> {
        let mut g = self.games.get(id).ok_or_else(missing)?.clone();
        g.status = "void".into();
        g.save(&self.db)?;
        self.games.remove(id);
        if let Some(l) = self.live.remove(id) {
            l.abort.abort();
        }
        Ok(())
    }
    pub fn eject(&mut self, id: i64) -> Result<()> {
        self.queue.retain(|s| s.owner != id);
        let waiting: Vec<_> = self
            .games_for(id)
            .into_iter()
            .filter(|g| g.status != "running")
            .map(|g| g.id.clone())
            .collect();
        for gid in waiting {
            self.leave(&gid, id)?
        }
        Ok(())
    }
    fn leave(&mut self, id: &str, owner: i64) -> Result<()> {
        let mut g = self.game(id)?;
        if !matches!(g.status.as_str(), "open" | "queued") {
            return fail(
                409,
                "The game has started. Send a resign order to withdraw.",
            );
        }
        if !g.seats.iter().any(|s| s.owner == owner) {
            return Err(missing());
        }
        if g.seats[0].owner == owner {
            return self.cancel(id);
        }
        g.seats.retain(|s| s.owner != owner);
        g.status = "open".into();
        self.save_game(g)
    }
    fn save_game(&mut self, g: Game) -> Result<()> {
        g.save(&self.db)?;
        self.games.insert(g.id.clone(), g);
        Ok(())
    }
    fn seat(&self, id: i64, e: &V) -> Result<Seat> {
        let (name, priority, max_games): (_, _, usize) = self.db.query_row(
            "select name,priority,max_games from accounts where id=? and not disabled",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        if self.entries(id) >= max_games {
            return fail(409, "Already playing or queued. Check /me, leave first, or raise max_games (up to 4) with PATCH /me.");
        }
        if !e.is_object()
            || (!e["telegraph"].is_null() && !e["telegraph"].is_boolean())
            || (!e["script"].is_null() && !e["script"].is_string())
        {
            return fail(
                400,
                "Send an entry object with an optional script name and telegraph flag.",
            );
        }
        let telegraph = e["telegraph"] == true;
        let script = e["script"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(String::from);
        if let Some(s) = &script {
            self.source(id, s)?;
        }
        // Script means programmed logic without AI, wherever the program runs.
        let declared = self.declared(id)?;
        let class = match e["class"].as_str() {
            _ if !telegraph => "script",
            Some("decision") => "decision",
            Some("script") if declared.run_by.as_ref().is_some_and(|m| !m.is_empty()) => {
                return fail(
                    400,
                    "Class script means no AI decides during the match. Your run_by names a model: enter as decision or open, or set run_by to [].",
                );
            }
            Some("script") => "script",
            None if declared.run_by.as_ref().is_some_and(Vec::is_empty) => "script",
            _ => "open",
        };
        Ok(Seat {
            owner: id,
            name,
            class: class.into(),
            priority,
            telegraph,
            script,
            source: None,
            declared,
        })
    }
    pub fn lobby(&mut self, m: &str, r: &[&str], user: Option<i64>, b: &V) -> Result<Option<V>> {
        let out = match (m, r) {
            ("GET", ["games"]) => json!({"games":self.list_games(user,false)?}),
            ("GET", ["ladder", "live"]) => self.ladder_live(user)?,
            ("GET", [k @ ("games" | "matches"), id]) => {
                let g = self.game(id)?;
                if *k == "matches" && g.started_at.is_none() {
                    return Err(missing());
                }
                if !self.can_see(&g, user)? {
                    return Err(missing());
                }
                self.public_game(&g, user)
            }
            ("POST", ["games"]) => {
                let seat = self.seat(auth(user)?, &b["entry"])?;
                let mut g = Game::new(vec![seat], field(b, "title", 96)?);
                g.players = b["players"]
                    .as_u64()
                    .filter(|n| (2..=8).contains(n))
                    .ok_or_else(|| bad("Choose 2 to 8 players."))?
                    as usize;
                g.private = b["private"] == true;
                if g.private {
                    g.code = Some(token()[..16].into())
                }
                if let Some(name) = b["map"].as_str() {
                    map(name)?;
                    g.map = name.into()
                }
                g.fill_with_bots = b["fill_with_bots"] == true;
                if !b["start_after_s"].is_null() {
                    g.start_at = Some(
                        now()
                            + b["start_after_s"]
                                .as_i64()
                                .filter(|s| (0..=86400).contains(s))
                                .ok_or_else(|| {
                                    bad("Choose a start delay of 0 to 86400 seconds.")
                                })?,
                    )
                }
                let out = g.public(user);
                self.save_game(g)?;
                out
            }
            ("POST", ["games", id, act @ ("start" | "join")]) => {
                let uid = auth(user)?;
                let mut g = self.game(id)?;
                if g.status != "open" {
                    return fail(409, "Choose an open game.");
                }
                if *act == "join" {
                    if g.private
                        && b["code"].as_str() != g.code.as_deref()
                        && !self.invited_to(user, id)?
                    {
                        return fail(403, "Ask the host for the private game code.");
                    }
                    if g.seats.iter().any(|s| s.owner == uid) {
                        return fail(409, "You already have a seat in this game.");
                    }
                    g.seats.push(self.seat(uid, &b["entry"])?);
                } else {
                    if g.seats[0].owner != uid {
                        return fail(403, "Ask the host to start the game.");
                    }
                    if g.seats.len() < 2 && !g.fill_with_bots {
                        return fail(409, "Wait for a second player.");
                    }
                    g.status = "queued".into();
                }
                if g.ready() {
                    g.status = "queued".into()
                }
                let out = g.public(user);
                self.save_game(g)?;
                out
            }
            ("POST", ["games", id, "leave"]) => {
                self.leave(id, auth(user)?)?;
                ok()
            }
            ("POST", ["queue"]) => {
                let s = self.seat(auth(user)?, &b["entry"])?;
                if !s.telegraph {
                    return fail(400, "Enable telegraph for the live queue.");
                }
                self.queue.push_back(s);
                json!({"queued":true})
            }
            ("DELETE", ["queue"]) => {
                let id = auth(user)?;
                self.queue.retain(|s| s.owner != id);
                ok()
            }
            _ => return Ok(None),
        };
        Ok(Some(out))
    }
    /// Leave the last free worker to a script check that is waiting for one.
    fn keep_free(&self) -> bool {
        let live = self.live.values().filter(|l| !l.done).count();
        self.waiting > 0 && self.tests == 0 && live + 1 >= self.settings.max_matches
    }
    fn next_game(&mut self) -> Result<Option<Game>> {
        if let Some(g) = self
            .games
            .values()
            .filter(|g| g.status != "running" && g.ready())
            .min_by_key(|g| {
                // A host with matches running lets other hosts go first.
                let playing = self
                    .games_for(g.seats[0].owner)
                    .iter()
                    .filter(|g| g.status == "running")
                    .count();
                (
                    !g.seats.iter().any(|s| s.priority),
                    playing,
                    g.created_at,
                    &g.id,
                )
            })
        {
            return Ok(Some(g.clone()));
        }
        if let Some((a, b)) = self.queue_pair() {
            let seats = [a, b].map(|i| self.queue[i].clone()).to_vec();
            let mut at = 0;
            self.queue.retain(|_| {
                at += 1;
                at - 1 != a && at - 1 != b
            });
            return Ok(Some(Game::new(seats, "Telegraph")));
        }
        if !self.settings.ladder || now() < self.ladder_next || self.keep_free() {
            return Ok(None);
        }
        let mut seats = vec![];
        let mut all = vec![];
        let mut candidates = self.db.prepare(
            "select id,name,active_script,priority,max_games,elo,updated_at from accounts
             join scripts on owner=id and slot=active_script where not disabled
             order by priority desc,last_game asc,random()",
        )?;
        for row in candidates.query_map([], |r| {
            let seat = Seat {
                owner: r.get(0)?,
                name: r.get(1)?,
                script: r.get(2)?,
                source: None,
                priority: r.get(3)?,
                class: "script".into(),
                telegraph: false,
                declared: Default::default(),
            };
            Ok((
                seat,
                r.get::<_, usize>(4)?,
                r.get::<_, f64>(5)?,
                r.get::<_, i64>(6)?,
            ))
        })? {
            let (s, max_games, elo, updated) = row?;
            all.push((elo, s.clone()));
            let slot = (s.owner, s.script.clone().unwrap_or_default());
            let source = match self.sources.get(&slot) {
                Some((at, source)) if *at == updated => source.clone(),
                _ => {
                    let source = hash(&self.source(slot.0, &slot.1)?);
                    self.sources.insert(slot, (updated, source.clone()));
                    source
                }
            };
            let running = self
                .games_for(s.owner)
                .iter()
                .filter(|g| {
                    g.automatic && g.seats.iter().any(|x| x.source.as_ref() == Some(&source))
                })
                .count();
            // New code gets matches first, and several at once, until its
            // rating is dependable.
            let settling =
                self.fit.matches(s.owner, &source) + (running as u32) < runner::rating::SETTLE;
            let busy = self.entries(s.owner);
            let places = if settling {
                max_games.max(accounts::MAX_GAMES as usize)
            } else {
                max_games
            };
            if busy < places {
                seats.push(((!settling, busy), elo, s))
            }
        }
        drop(candidates);
        if let Some(g) = self.showcase(all)? {
            return Ok(Some(g));
        }
        // Idle bots first; a bot in several matches fills up what is left.
        seats.sort_by_key(|(order, ..)| *order);
        if seats.len() < 2 {
            self.ladder_next = now() + 2;
            return Ok(None);
        }
        // The bot that waited longest gets the match; Elo decides who it meets.
        let n = OsRng.gen_range(2..=seats.len().min(8));
        let (_, elo, first) = seats.remove(0);
        let free = seats.into_iter().map(|(_, elo, s)| (elo, s)).collect();
        let mut seats = opponents(elo, self.met.get(&first.owner), free, n - 1);
        seats.insert(0, first);
        remember(&mut self.met, &seats);
        for s in &mut seats {
            s.declared = self.declared(s.owner)?;
        }
        let mut g = Game::new(seats, "Automatic ladder");
        g.automatic = true;
        Ok(Some(g))
    }
    /// A match between top bots to watch in real time, if one is due.
    fn showcase(&mut self, mut bots: Vec<(f64, Seat)>) -> Result<Option<Game>> {
        let shown: Vec<_> = self
            .games
            .values()
            .filter(|g| g.showcase && self.live.get(&g.id).is_some_and(|l| !l.done))
            .collect();
        // Two of the usual eight matches. A small server keeps to the ladder.
        if shown.len() >= self.settings.max_matches / 4 {
            return Ok(None);
        }
        bots.sort_by(|a, b| b.0.total_cmp(&a.0));
        bots.truncate(8);
        bots.retain(|(_, s)| {
            !shown
                .iter()
                .any(|g| g.seats.iter().any(|x| x.owner == s.owner))
        });
        if bots.len() < 2 {
            return Ok(None);
        }
        let n = OsRng.gen_range(2..=bots.len().min(4));
        let mut seats: Vec<_> = bots
            .choose_multiple(&mut OsRng, n)
            .map(|(_, s)| s.clone())
            .collect();
        remember(&mut self.met, &seats);
        for s in &mut seats {
            s.declared = self.declared(s.owner)?;
        }
        let mut g = Game::new(seats, "Ladder showcase");
        g.automatic = true;
        g.showcase = true;
        Ok(Some(g))
    }
    /// Unwatched ladder matches run as fast as the machine allows. All others
    /// run in real time.
    fn set_paces(&mut self) {
        let seconds = self.paced.elapsed().as_secs_f32();
        let check = (seconds >= 1.).then_some(seconds);
        let speed = self.pace.speed;
        let (mut fast, mut played, mut asked) = (0, 0., 0.);
        for g in self.games.values().filter(|g| g.automatic) {
            let Some(l) = self.live.get_mut(&g.id).filter(|l| !l.done) else {
                continue;
            };
            let quick = !g.showcase && !l.watched();
            let ticks = l.set_pace(if quick { speed } else { 1. }, check);
            if quick {
                fast += 1;
                if let Some((p, a)) = ticks {
                    played += p;
                    asked += a;
                }
            }
        }
        if check.is_some() {
            self.paced = Instant::now();
            if let Some(cpu) = pace::cpu() {
                let target = self.settings.cpu_target as f32 / 100.;
                let at = self.began.elapsed().as_secs_f64();
                self.pace.tick(at, cpu, target, fast, (played, asked));
            }
        }
    }
    fn ladder_per_hour(&self) -> u64 {
        let ends = self.ladder_ends.iter().filter(|t| **t > now() - 3600);
        // Shortly after a start, go by what happened so far.
        ends.count() as u64 * 3600 / self.began.elapsed().as_secs().clamp(60, 3600)
    }
    pub fn pace_status(&self) -> V {
        let fast = self.live.values().filter(|l| !l.done && l.speed > 1.);
        json!({
            "speed":self.pace.speed,
            "cpu":(self.pace.cpu*100.).round(),
            "target":self.settings.cpu_target,
            "kept":(self.pace.kept()*100.).round(),
            "fast":fast.count(),
            "per_hour":self.ladder_per_hour(),
        })
    }
    /// Only the latest ladder matches stay. The totals of the bots are kept.
    fn forget_old_matches(&mut self, keep: i64) -> Result<()> {
        let old: Vec<(i64, String)> = {
            let over: i64 = self.db.query_row(
                "select count(*) from games where json_extract(data,'$.automatic')=1",
                [],
                |r| r.get(0),
            )?;
            if over <= keep {
                return Ok(());
            }
            let mut stmt = self.db.prepare(
                "select rowid,id from games where json_extract(data,'$.automatic')=1
                 and status in ('finished','void') order by rowid limit ?",
            )?;
            let old = stmt.query_map([(over - keep).min(500)], |r| Ok((r.get(0)?, r.get(1)?)))?;
            old.collect::<std::result::Result<_, _>>()?
        };
        let tx = self.db.transaction()?;
        for (row, id) in &old {
            tx.execute("delete from history where game=?", [id])?;
            tx.execute("delete from games where rowid=?", [row])?;
        }
        tx.commit()?;
        for (_, id) in &old {
            let _ = std::fs::remove_file(self.replays.join(format!("{id}.gz")));
        }
        Ok(())
    }
    fn start(&mut self, app: &App, mut g: Game) -> Result<()> {
        if g.fill_with_bots {
            while g.seats.len() < g.players {
                g.seats.push(Seat {
                    owner: 0,
                    name: format!("House {}", g.seats.len() + 1),
                    telegraph: false,
                    script: None,
                    source: None,
                    class: "script".into(),
                    priority: false,
                    declared: Default::default(),
                })
            }
        }
        g.players = g.seats.len();
        g.seats.shuffle(&mut OsRng);
        let kind = map(&g.map)?;
        g.map = json!(kind).as_str().unwrap().into();
        g.status = "running".into();
        g.started_at = Some(now());
        g.delay_s = if g.seats.iter().any(|s| s.telegraph) {
            120
        } else {
            0
        };
        let mut seats = vec![];
        for s in &mut g.seats {
            let script = s
                .script
                .as_deref()
                .map(|slot| self.source(s.owner, slot))
                .transpose()?;
            s.source = script.as_deref().map(hash);
            seats.push(SeatSetup {
                name: s.name.clone(),
                telegraph: s.telegraph,
                script,
            });
        }
        let start = WorkerStart {
            config: MatchConfig {
                rules: RULES_VERSION,
                seed: OsRng.gen_range(0..(1u64 << 53)),
                map: kind,
                players: g.players as u8,
            },
            match_id: g.id.clone(),
            realtime: true,
            speed: if g.automatic && !g.showcase {
                self.pace.speed
            } else {
                1.
            },
            seats,
        };
        self.save_game(g.clone())?;
        self.launch(app, g, start);
        Ok(())
    }
    fn schedule(&mut self, app: &App) -> Result<()> {
        self.set_paces();
        if self.maintenance <= now() {
            self.maintenance = now() + 30;
            self.rates
                .retain(|_, r| r.minute >= now() / 60 - 1 || r.sockets > 0);
            self.sessions.retain(|_, (_, u)| *u > now());
            self.challenges.retain(|_, (_, u)| *u > now());
            self.ladder_ends.retain(|t| *t > now() - 3600);
            self.forget_old_matches(KEEP_MATCHES)?;
            let good = self.pace.good;
            if (good / self.saved_pace - 1.).abs() > 0.05 {
                self.db.execute(
                    "insert or replace into state values('pace',?)",
                    [good as f64],
                )?;
                self.saved_pace = good;
            }
            let cutoff = now() - self.settings.expire_days * 86400;
            for v in rows(
                &self.db,
                "select id from accounts where played=0 and created_at<?",
                [cutoff],
            )? {
                let id = v["id"].as_i64().unwrap();
                if self.games_for(id).iter().any(|g| g.status == "running") {
                    continue;
                }
                self.eject(id)?;
                self.db.execute("delete from accounts where id=?", [id])?;
            }
        }
        loop {
            let busy = self.live.values().filter(|l| !l.done).count() + self.tests;
            if busy >= self.settings.max_matches {
                // Automatic games use spare capacity. Yield the newest one
                // without awarding points when a human-scheduled match is ready.
                let waiting = self.queue_pair().is_some()
                    || self
                        .games
                        .values()
                        .any(|g| g.status != "running" && g.ready());
                if !waiting {
                    break;
                }
                let Some(id) = self
                    .games
                    .values()
                    .filter(|g| g.automatic && self.live.get(&g.id).is_some_and(|l| !l.done))
                    .max_by_key(|g| {
                        let watched = self.live.get(&g.id).is_some_and(Live::watched);
                        (!g.showcase && !watched, g.started_at)
                    })
                    .map(|g| g.id.clone())
                else {
                    break;
                };
                self.cancel(&id)?;
                // Give the killed subprocess a scheduling turn to exit.
                break;
            }
            let Some(g) = self.next_game()? else { break };
            self.start(app, g)?;
        }
        Ok(())
    }
}
pub async fn schedule(app: App) {
    loop {
        if let Err(e) = app.lock().unwrap().schedule(&app) {
            eprintln!("scheduler: {e:?}")
        }
        sleep(Duration::from_millis(250)).await;
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn seat(owner: i64) -> Seat {
        Seat {
            owner,
            name: owner.to_string(),
            class: "script".into(),
            telegraph: false,
            script: None,
            source: None,
            priority: false,
            declared: Default::default(),
        }
    }
    #[test]
    fn opponents_are_close_and_change() {
        let free = || [(1800., 1), (1290., 2), (1200., 3), (700., 4)].map(|(e, i)| (e, seat(i)));
        let pick = |met: &Met, n| -> Vec<i64> {
            let seats = opponents(1210., met.get(&9), free().to_vec(), n);
            seats.iter().map(|s| s.owner).collect()
        };
        let mut met = Met::new();
        assert_eq!(pick(&met, 2), [3, 2]);
        remember(&mut met, &[seat(9), seat(3)]);
        assert_eq!(pick(&met, 1), [2]);
        // It fades, and nobody is ruled out for good.
        for _ in 0..12 {
            remember(&mut met, &[seat(9), seat(5)]);
        }
        assert_eq!(pick(&met, 1), [3]);
        assert_eq!(pick(&met, 9).len(), 4);
    }
}
