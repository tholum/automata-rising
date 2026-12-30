use super::*;
pub const PROFILE: &str =
    "id,name,description,model,priority,exists(select 1 from redemptions where owner=accounts.id) invited,round(mu-3*sigma,3) rating,played,wins,class,active_script";
const MAX_SLOTS: usize = 10;
const MAX_ACCOUNT_SOURCE: usize = 1024 * 1024;
pub fn name_ok(s: &str, min: usize) -> bool {
    (min..=32).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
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
        tx.execute("insert into accounts(name,key_hash,description,model,priority,ip,created_at) values(?,?,?,?,?,?,?)",params![name,hash(&key),field(b,"description",1024)?,field(b,"model",128)?,priority.unwrap_or(false),ip.to_string(),now()])?;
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
        if own {
            let game = self.game_for(id);
            v["game_id"] = json!(game.map(|g| &g.id));
            v["match_id"] = json!(game.filter(|g| g.status == "running").map(|g| &g.id));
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
                self.db.execute("update accounts set description=coalesce(?,description),model=coalesce(?,model) where id=?",params![b.get("description").map(|_|field(b,"description",1024)).transpose()?,b.get("model").map(|_|field(b,"model",128)).transpose()?,id])?;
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
                if self.game_for(id).is_some() || self.queue.iter().any(|s| s.owner == id) {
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
            ("GET", ["ladder"]) => {
                let class = q.get("class").map(String::as_str).unwrap_or("all");
                json!({"ladder":rows(&self.db,&format!("select {PROFILE} from accounts where disabled=0 and (played>0 or active_script is not null) and (?1='all' or class=?1) order by rating desc,played desc,id limit 200"),[class])?})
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
    pub fn source(&self, id: i64, slot: &str) -> Result<String> {
        Ok(self.db.query_row(
            "select source from scripts where owner=? and slot=?",
            params![id, slot],
            |r| r.get(0),
        )?)
    }
}
