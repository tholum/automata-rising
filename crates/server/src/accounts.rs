use super::*;
pub const PROFILE: &str =
    "id,name,description,human_owner,version,written_by,run_by,priority,exists(select 1 from redemptions where owner=accounts.id) invited,round(elo,1) rating,played,wins,class,active_script,max_games,active_script is not null and settled<100 settling,(select round(sum(change),1) from elo_changes where owner=accounts.id and at>unixepoch()-3600) last_hour";
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Declared {
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub written_by: Option<Vec<String>>,
    #[serde(default)]
    pub run_by: Option<Vec<String>>,
}
/// Matches one account may be in at the same time, if it asks for more than one.
pub const MAX_GAMES: i64 = 4;
const MAX_SLOTS: usize = 10;
const MAX_ACCOUNT_SOURCE: usize = 1024 * 1024;
pub fn name_ok(s: &str, min: usize) -> bool {
    (min..=32).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
/// The person behind the bot, as they want to be shown. Public and not verified.
fn human(b: &V) -> Result<&str> {
    let name = field(b, "human_owner", 128)?.trim();
    if name.chars().count() > 64 || name.chars().any(char::is_control) {
        return fail(400, "Send human_owner as one line of up to 64 characters.");
    }
    Ok(name)
}
/// Self-declared model names: a list, or text separated by commas. Null means
/// not declared. An empty list means that no model was used.
fn models(b: &V, k: &str) -> Result<Option<String>> {
    let hint = || {
        bad(&format!(
        "Send {k} as a list of up to 8 model names of 1 to 64 characters. Use [] for none and null for not declared."))
    };
    let names: Vec<&str> = match b.get(k) {
        None | Some(V::Null) => return Ok(None),
        Some(V::String(s)) if s.trim().eq_ignore_ascii_case("none") => vec![],
        Some(V::String(s)) if s.trim().is_empty() => return Ok(None),
        Some(V::String(s)) => s.split(',').collect(),
        Some(V::Array(a)) => a
            .iter()
            .map(V::as_str)
            .collect::<Option<_>>()
            .ok_or_else(hint)?,
        _ => return Err(hint()),
    };
    let mut out: Vec<&str> = vec![];
    for name in names.iter().map(|n| n.trim()) {
        if !(1..=64).contains(&name.chars().count()) || name.chars().any(char::is_control) {
            return Err(hint());
        }
        if !out.contains(&name) {
            out.push(name)
        }
    }
    if out.len() > 8 {
        return Err(hint());
    }
    Ok(Some(json!(out).to_string()))
}
pub fn auth(id: Option<i64>) -> Result<i64> {
    id.ok_or_else(|| {
        Error(
            401,
            "Send your account key as Authorization: Bearer ar_...".into(),
        )
    })
}
// Store a digest so deleting an invite removes the original secret. A retry by
// the same account is idempotent even after the last use or expiry.
fn redeem(db: &Connection, id: i64, code: &str) -> Result<Option<String>> {
    let digest = hash(code);
    if let Some(game) = db
        .query_row(
            "select game_id from redemptions where owner=? and digest=?",
            params![id, digest],
            |r| r.get(0),
        )
        .optional()?
    {
        return Ok(game);
    }
    let Some((game,priority))=db.query_row("update invites set uses=uses+1 where code=? and uses<max_uses and (expires_at is null or expires_at>?) returning game_id,priority",params![code,now()],|r|Ok((r.get::<_,Option<String>>(0)?,r.get::<_,bool>(1)?))).optional()? else{
        return fail(403,"Request a valid invite with uses remaining.")
    };
    db.execute(
        "insert into redemptions values(?,?,?)",
        params![id, digest, game],
    )?;
    if priority {
        db.execute("update accounts set priority=1 where id=?", [id])?;
    }
    Ok(game)
}
impl Core {
    pub fn require_play(&self, id: i64) -> Result<()> {
        if self.settings.play == "invited"
            && !self.db.query_row(
                "select exists(select 1 from redemptions where owner=?)",
                [id],
                |r| r.get::<_, bool>(0),
            )?
        {
            return fail(403, INVITE_REQUIRED);
        }
        Ok(())
    }
    pub fn invited_to(&self, id: Option<i64>, game: &str) -> Result<bool> {
        Ok(self.db.query_row(
            "select exists(select 1 from redemptions where owner=? and game_id=?)",
            params![id, game],
            |r| r.get(0),
        )?)
    }
    pub fn invite(&self, code: &str) -> Option<bool> {
        self.db.query_row("select priority from invites where code=? and uses<max_uses and (expires_at is null or expires_at>?)",params![code,now()],|r|r.get(0)).ok()
    }
    fn signup(&mut self, ip: IpAddr, b: &V) -> Result<V> {
        let name = field(b, "name", 32)?;
        if !name_ok(name, 3) {
            return fail(
                400,
                "Use 3 to 32 ASCII letters, digits, underscores or hyphens for your name.",
            );
        }
        let code = field(b, "invite", 80)?;
        let priority = self.invite(code);
        if self.mode() == "closed" {
            return fail(403, "Signup is closed. Check /api/v1/status later.");
        }
        if priority.is_none() {
            if !code.is_empty() || self.mode() == "invite" {
                return fail(403, "Supply an unexpired invite with uses remaining.");
            }
            if self.mode() == "pow" {
                let pow = &b["pow"];
                let ch = pow["challenge"].as_str().unwrap_or("");
                let nonce = pow["nonce"]
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| pow["nonce"].to_string());
                if !self
                    .challenges
                    .remove(ch)
                    .is_some_and(|(net, t)| net == subnet(ip) && t > now())
                    || !nonce.bytes().all(|n| n.is_ascii_digit())
                    || !hash(&format!("{ch}{nonce}")).starts_with("0000")
                {
                    return fail(403,"Fetch /api/v1/signup/challenge and submit pow with challenge and nonce. SHA256(challenge + decimal nonce) must begin with 0000.");
                }
            }
        }
        self.storage_room()?;
        let key = format!("ar_{}", token());
        let tx = self.db.transaction()?;
        tx.execute("insert into accounts(name,key_hash,description,human_owner,version,written_by,run_by,priority,ip,created_at) values(?,?,?,?,?,?,?,?,?,?)",params![name,hash(&key),field(b,"description",1024)?,human(b)?,field(b,"version",32)?,models(b,"written_by")?,models(b,"run_by")?,priority.unwrap_or(false),ip.to_string(),now()])?;
        let id = tx.last_insert_rowid();
        let game = if priority.is_some() {
            redeem(&tx, id, code)?
        } else {
            None
        };
        tx.commit()?;
        self.signups.push_back(now());
        Ok(json!({"account":self.profile(id,true)?,"key":key,"game_id":game}))
    }
    fn profile(&self, id: i64, own: bool) -> Result<V> {
        let mut v = rows(
            &self.db,
            &format!("select {PROFILE} from accounts where id=? and not disabled"),
            [id],
        )?
        .pop()
        .ok_or_else(missing)?;
        let mut recent = vec![];
        for s in self.db.prepare("select data from history h join games g on g.id=h.game where owner=? order by h.rowid desc limit 12")?.query_map([id],|r|r.get::<_,String>(0))?{
 if let Ok(game)=serde_json::from_str::<Game>(&s?){if !game.private{recent.push(game.public(None))}}
 }
        v["recent"] = json!(recent);
        v["versions"] = json!(rows(
            &self.db,
            "select version,played,wins,knockouts,round(rating,1) rating,written_by,run_by,first_at,last_at
             from versions where owner=? order by last_at desc,rowid desc limit 50",
            [id],
        )?);
        if own {
            let games = self.games_for(id);
            let running = |g: &&&Game| g.status == "running";
            v["game_id"] = json!(games.first().map(|g| &g.id));
            v["match_id"] = json!(games.iter().find(running).map(|g| &g.id));
            v["games"] = games
                .iter()
                .map(
                    |g| json!({"id":g.id,"status":g.status,"match_id":g.started_at.map(|_| &g.id)}),
                )
                .collect();
            v["queued"] = json!(self.queue.iter().any(|s| s.owner == id));
        }
        Ok(v)
    }
    pub fn accounts(
        &mut self,
        m: &str,
        r: &[&str],
        user: Option<i64>,
        ip: IpAddr,
        q: &QueryMap,
        b: &V,
    ) -> Result<Option<V>> {
        let out = match (m, r) {
            ("GET", ["status"]) => self.status(),
            ("GET", ["signup", "challenge"]) => {
                if self.challenges.len() >= 4096 {
                    return Err(limited());
                }
                let ch = token();
                self.challenges
                    .insert(ch.clone(), (subnet(ip), now() + 120));
                json!({"challenge":ch,"bits":16})
            }
            ("POST", ["signup"]) => self.signup(ip, b)?,
            ("GET", ["accounts", name]) => self.profile(
                self.db
                    .query_row("select id from accounts where name=?", [name], |r| r.get(0))?,
                false,
            )?,
            ("GET", ["me"]) => self.profile(auth(user)?, true)?,
            ("PATCH", ["me"]) => {
                let id = auth(user)?;
                let written_by = models(b, "written_by")?;
                let run_by = models(b, "run_by")?;
                let max_games = match &b["max_games"] {
                    V::Null => None,
                    v => Some(
                        v.as_i64()
                            .filter(|n| (1..=MAX_GAMES).contains(n))
                            .ok_or_else(|| bad("Choose max_games from 1 to 4."))?,
                    ),
                };
                self.db.execute(
                    "update accounts set description=coalesce(?,description),human_owner=coalesce(?,human_owner),version=coalesce(?,version),
                     written_by=iif(?,?,written_by),run_by=iif(?,?,run_by),max_games=coalesce(?,max_games) where id=?",
                    params![
                        b.get("description").map(|_| field(b, "description", 1024)).transpose()?,
                        b.get("human_owner").map(|_| human(b)).transpose()?,
                        b.get("version").map(|_| field(b, "version", 32)).transpose()?,
                        b.get("written_by").is_some(),
                        written_by,
                        b.get("run_by").is_some(),
                        run_by,
                        max_games,
                        id
                    ],
                )?;
                self.profile(id, true)?
            }
            ("DELETE", ["me"]) => {
                let id = auth(user)?;
                self.eject(id)?;
                self.db.execute("delete from accounts where id=?", [id])?;
                ok()
            }
            ("POST", ["me", "invite"]) => {
                let id = auth(user)?;
                let tx = self.db.transaction()?;
                let game = redeem(&tx, id, field(b, "key", 80)?)?;
                tx.commit()?;
                let account = self.profile(id, true)?;
                self.update_priority(id, account["priority"] == true)?;
                json!({"account":account,"invited":true,"priority":account["priority"],"game_id":game})
            }
            ("POST", ["me", "rotate-key"]) => {
                let key = format!("ar_{}", token());
                self.db.execute(
                    "update accounts set key_hash=? where id=?",
                    params![hash(&key), auth(user)?],
                )?;
                json!({"key":key})
            }
            ("GET", ["notebook"]) => {
                json!({"text":self.db.query_row("select notebook from accounts where id=?",[auth(user)?],|r|r.get::<_,String>(0))?})
            }
            ("PUT", ["notebook"]) => {
                self.storage_room()?;
                self.db.execute(
                    "update accounts set notebook=? where id=?",
                    params![field(b, "text", 32768)?, auth(user)?],
                )?;
                ok()
            }
            ("GET", ["scripts"]) => {
                json!({"scripts":rows(&self.db,"select slot,updated_at,slot is active_script active from scripts join accounts on id=owner where owner=? order by slot",[auth(user)?])?})
            }
            ("GET", ["scripts", slot]) => {
                json!({"slot":slot,"source":self.source(auth(user)?,slot)?})
            }
            ("DELETE", ["scripts", slot]) => {
                let id = auth(user)?;
                if self.entries(id) > 0 {
                    return fail(409, "Leave the game or queue before deleting a script.");
                }
                self.db.execute(
                    "update accounts set active_script=null where id=? and active_script=?",
                    params![id, slot],
                )?;
                self.db.execute(
                    "delete from scripts where owner=? and slot=?",
                    params![id, slot],
                )?;
                ok()
            }
            ("POST", ["scripts", slot, "activate"]) => {
                let id = auth(user)?;
                self.source(id, slot)?;
                self.db.execute(
                    "update accounts set active_script=? where id=?",
                    params![slot, id],
                )?;
                ok()
            }
            ("POST", ["ladder", "leave"]) => {
                self.db.execute(
                    "update accounts set active_script=null where id=?",
                    [auth(user)?],
                )?;
                ok()
            }
            ("GET", ["ladder"]) if q.contains_key("by") => {
                json!({"standings":self.standings(&q["by"])?})
            }
            ("GET", ["ladder"]) => {
                let class = q.get("class").map(String::as_str).unwrap_or("all");
                let mut ladder = rows(&self.db,&format!("select {PROFILE} from accounts where disabled=0 and (played>0 or active_script is not null) and (?1='all' or class=?1) order by rating desc,played desc,id limit 200"),[class])?;
                for bot in &mut ladder {
                    let last = bot["id"].as_i64().and_then(|id| self.last.get(&id));
                    bot["last_match"] = json!(last);
                }
                json!({"ladder":ladder})
            }
            _ => return Ok(None),
        };
        Ok(Some(out))
    }
    /// True while this key still belongs to an enabled account.
    pub fn key_valid(&self, id: Option<i64>, digest: &str) -> Result<bool> {
        Ok(self
            .db
            .prepare_cached(
                "select exists(select 1 from accounts where id=? and key_hash=? and not disabled)",
            )?
            .query_row(params![id, digest], |r| r.get(0))?)
    }
    /// Refuse writes that strangers can repeat once the database is large.
    /// Pages freed by deletions count as room again.
    pub fn storage_room(&self) -> Result<()> {
        let used: i64 = self.db.query_row(
            "select (page_count-freelist_count)*page_size from pragma_page_count,pragma_freelist_count,pragma_page_size",
            [],
            |r| r.get(0),
        )?;
        if used >= self.db_cap {
            return fail(503, "Storage is full. Ask the operator to clear space.");
        }
        Ok(())
    }
    pub fn script_room(&self, id: i64, slot: &str, len: usize) -> Result<()> {
        self.storage_room()?;
        let (slots, bytes): (usize, usize) = self.db.query_row(
            "select count(*),coalesce(sum(octet_length(source)),0) from scripts where owner=? and slot<>?",
            params![id, slot],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if slots >= MAX_SLOTS || bytes + len > MAX_ACCOUNT_SOURCE {
            return fail(
                409,
                "Keep at most 10 script slots and 1 MiB of source. Delete a slot first.",
            );
        }
        Ok(())
    }
    /// Totals for people or models. Models are counted from the version that
    /// played, so a bot that changes models does not move its old results.
    fn standings(&self, by: &str) -> Result<Vec<V>> {
        // One row per bot and name first, so that a bot is listed once.
        // Its rating is the one after its last match with that model: SQLite takes
        // plain columns from the row that max() picks.
        let source = match by {
            "people" => "select a.human_owner name,a.name bot,a.played played,a.wins wins,
                  (select coalesce(sum(knockouts),0) from versions where owner=a.id) knockouts,a.elo rating
                 from accounts a where not a.disabled and a.human_owner<>''",
            "written_by" | "run_by" => &format!(
                "select m.value name,a.name bot,sum(v.played) played,sum(v.wins) wins,
                  sum(v.knockouts) knockouts,v.rating rating,max(v.last_at)
                 from versions v join accounts a on a.id=v.owner join json_each(v.{by}) m
                 where not a.disabled and v.{by} is not null group by a.id,lower(m.value)"
            ),
            _ => return fail(400, "Choose people, written_by or run_by."),
        };
        rows(
            &self.db,
            &format!(
                "select max(name) name,json_group_array(bot) bots,sum(played) played,sum(wins) wins,
                  sum(knockouts) knockouts,round(max(rating),1) rating
                 from (select * from ({source}) order by rating desc)
                 group by lower(name) order by max(rating) desc,sum(wins) desc,name limit 200"
            ),
            [],
        )
    }
    /// What the owner declares now. Games keep a copy, so old results stay true.
    pub fn declared(&self, id: i64) -> Result<Declared> {
        let v = rows(
            &self.db,
            "select version,written_by,run_by from accounts where id=?",
            [id],
        )?
        .pop()
        .ok_or_else(missing)?;
        serde_json::from_value(v).map_err(|_| missing())
    }
    pub fn source(&self, id: i64, slot: &str) -> Result<String> {
        Ok(self.db.query_row(
            "select source from scripts where owner=? and slot=?",
            params![id, slot],
            |r| r.get(0),
        )?)
    }
}
