use super::*;
use std::fs;
use subtle::ConstantTimeEq;

const INVITES:&str="select *, '/i/'||code link, 'https://automatarising.timholum.com/LLM.md#key='||code ai_link from invites";
const ADDRESSES:&str="select a.ip,requests,last_seen,count(id) accounts,coalesce(sum(played),0) played,coalesce(max(played>0 and disabled=0),0) participating from addresses a left join accounts b on b.ip=a.ip group by a.ip";
fn net(s: &str) -> Result<IpNet> {
    s.parse::<IpNet>()
        .map(|n| n.trunc())
        .or_else(|_| s.parse::<IpAddr>().map(IpNet::from))
        .map_err(|_| bad("Use an IPv4 or IPv6 address or CIDR."))
}
fn expiry(b: &V) -> Result<Option<i64>> {
    match &b["expires_at"] {
        V::Null => Ok(None),
        v => v
            .as_i64()
            .filter(|&x| x > now() && x < 253402300800)
            .map(Some)
            .ok_or_else(|| bad("Supply a future Unix timestamp in seconds.")),
    }
}
impl Core {
    fn protected(&self, n: IpNet) -> bool {
        ["127.0.0.0/8", "::1/128"]
            .iter()
            .map(|s| s.parse::<IpNet>().unwrap())
            .chain(self.allow.iter().copied())
            .any(|a| a.contains(&n) || n.contains(&a))
            || self
                .sessions
                .values()
                .any(|(ip, t)| *t > now() && n.contains(ip))
    }
    pub fn refresh_blocks(&mut self) -> Result<()> {
        self.db
            .execute("delete from blocks where expires_at<=?", [now()])?;
        let mut file = String::new();
        let mut blocks = vec![];
        for r in rows(&self.db, "select * from blocks", [])? {
            let n = net(r["cidr"].as_str().unwrap())?;
            if self.protected(n) {
                continue;
            }
            let until = r["expires_at"].as_i64().unwrap_or(0);
            file.push_str(&format!("{n} {until}\n"));
            blocks.push((n, until));
        }
        self.blocks = blocks;
        if let Some(path) = &self.block_file {
            let tmp = path.with_extension("new");
            fs::write(&tmp, file)
                .and_then(|_| fs::rename(tmp, path))
                .map_err(|e| {
                    eprintln!("export: {e}");
                    Error(
                        503,
                        "App block updated. Check block export permissions and retry.".into(),
                    )
                })?;
        }
        Ok(())
    }
    pub fn admit(
        &mut self,
        ip: IpAddr,
        h: &HeaderMap,
        key: &str,
        m: &str,
        r: &[&str],
        api: bool,
    ) -> Result<(Option<i64>, bool)> {
        let t = now();
        if self
            .blocks
            .iter()
            .any(|(n, u)| n.contains(&ip) && (*u == 0 || *u > t))
        {
            return fail(403, "Address blocked. Contact the administrator.");
        }
        self.signups.retain(|&v| v > t - 60);
        let net = subnet(ip);
        if self.rates.len() >= 65536 && !self.rates.contains_key(&net) {
            return Err(limited());
        }
        let rate = self.rates.entry(net).or_default();
        if rate.minute != t / 60 {
            *rate = Rates {
                minute: t / 60,
                sockets: rate.sockets,
                ..Default::default()
            }
        }
        let s = &self.settings;
        for (applies, count, max) in [
            (api, &mut rate.api, s.api_limit),
            (
                m == "POST" && r == ["signup"],
                &mut rate.signup,
                s.signup_limit,
            ),
            (m == "POST" && r == ["admin", "login"], &mut rate.login, 6),
            (
                matches!((m, r), ("POST", ["test"]) | ("PUT", ["scripts", _])),
                &mut rate.test,
                s.test_limit,
            ),
        ] {
            if applies {
                if *count >= max {
                    return Err(limited());
                }
                *count += 1;
            }
        }
        self.db.execute("insert into addresses values(?,1,?) on conflict(ip) do update set requests=requests+1,last_seen=excluded.last_seen",params![ip.to_string(),t])?;
        let session = header(h, "cookie")
            .split(';')
            .find_map(|v| v.trim().strip_prefix("ar_admin="))
            .unwrap_or("");
        let admin = self
            .sessions
            .get(&hash(session))
            .is_some_and(|(addr, u)| *addr == ip && *u > t);
        if r.first() == Some(&"admin") && m != "GET" && header(h, "x-ar-admin") != "1" {
            return fail(403, "Send X-AR-Admin: 1 with admin changes.");
        }
        let id = if key.starts_with("ar_") {
            self.db
                .query_row(
                    "select id from accounts where key_hash=? and not disabled",
                    [hash(key)],
                    |r| r.get(0),
                )
                .optional()?
        } else {
            None
        };
        Ok((id, admin))
    }
    pub fn gate(&self, ip: IpAddr, user: Option<i64>, admin: bool, valid: bool) -> Result<()> {
        if self.settings.participants_only
            && user.is_none()
            && !admin
            && !valid
            && !self.allow.iter().any(|a| a.contains(&ip))
            && !self.db.query_row(
                "select exists(select 1 from accounts where ip=? and played>0 and not disabled)",
                [ip.to_string()],
                |r| r.get::<_, bool>(0),
            )?
        {
            return fail(
                403,
                "Participants only. Send a valid account key or use an invite.",
            );
        }
        Ok(())
    }
    fn filter(&self, f: &V, ids: Option<&V>) -> Result<Vec<V>> {
        if !f.is_object()
            || f.as_object().unwrap().keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "q" | "ip" | "before" | "never_played" | "disabled" | "priority"
                )
            })
        {
            return fail(400, "Check the account filter fields.");
        }
        let flag = |k: &str| -> Result<Option<bool>> {
            match f.get(k) {
                None | Some(V::Null) => Ok(None),
                Some(v) => v
                    .as_bool()
                    .or_else(|| v.as_str()?.parse().ok())
                    .map(Some)
                    .ok_or_else(|| bad("Use true or false for account filters.")),
            }
        };
        let before = match f.get("before") {
            None => i64::MAX,
            Some(v) => v
                .as_i64()
                .or_else(|| v.as_str()?.parse().ok())
                .ok_or_else(|| bad("Send before in Unix seconds."))?,
        };
        let mut list=rows(&self.db,&format!("select {},ip,created_at,disabled from accounts where instr(lower(name),lower(?1)) and (?2='' or ip=?2) and created_at<?3 and (?4 is null or disabled=?4) and (?5 is null or priority=?5) and (?6=0 or played=0) order by id desc",accounts::PROFILE),params![field(f,"q",64)?,field(f,"ip",64)?,before,flag("disabled")?,flag("priority")?,flag("never_played")?.unwrap_or(false)])?;
        if let Some(ids) = ids {
            let ids = ids
                .as_array()
                .ok_or_else(|| bad("Send an array of numeric account ids."))?;
            list.retain(|a| ids.contains(&a["id"]))
        }
        Ok(list)
    }
    fn audit(&self, ip: IpAddr, action: &str, detail: &str) -> Result<()> {
        self.db.execute(
            "insert into audit values(?,?,?,?)",
            params![now(), ip.to_string(), action, detail],
        )?;
        Ok(())
    }
    pub fn admin(
        &mut self,
        ip: IpAddr,
        admin: bool,
        m: &str,
        r: &[&str],
        q: &QueryMap,
        b: &V,
    ) -> Result<Response> {
        if m == "POST" && r == ["login"] {
            if !bool::from(
                hash(field(b, "token", 256)?)
                    .as_bytes()
                    .ct_eq(self.admin_hash.as_bytes()),
            ) {
                self.audit(ip, "login", "failed")?;
                return fail(401, "Check the admin token and try again.");
            }
            let session = token();
            self.sessions.insert(hash(&session), (ip, now() + 28800));
            self.audit(ip, "login", "success")?;
            return Ok(([("set-cookie",format!("ar_admin={session}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800"))],Json(ok())).into_response());
        }
        if !admin {
            return fail(401, "Sign in to the admin panel first.");
        }
        let dry = b.get("dry_run") != Some(&V::Bool(false));
        let out = match (m, r) {
            ("GET", ["overview"]) => {
                let mut v = self.status();
                v["invited_accounts"] = json!(self.db.query_row(
                    "select count(distinct owner) from redemptions",
                    [],
                    |r| r.get::<_, i64>(0)
                )?);
                v["participants_only"] = json!(self.settings.participants_only);
                v["pace"] = self.pace_status();
                for k in ["accounts", "addresses", "blocks"] {
                    v[k] =
                        json!(self
                            .db
                            .query_row(&format!("select count(*) from {k}"), [], |r| r
                                .get::<_, i64>(0))?)
                }
                v
            }
            ("GET", ["settings"]) => json!(self.settings),
            ("PUT", ["settings"]) => {
                let mut v = json!(self.settings);
                v.as_object_mut()
                    .unwrap()
                    .extend(b.as_object().unwrap().clone());
                let s: Settings = serde_json::from_value(v.clone())
                    .map_err(|_| bad("Check field names and types against GET settings."))?;
                if !matches!(s.play.as_str(), "open" | "invited")
                    || !matches!(s.signup_mode.as_str(), "open" | "pow" | "invite" | "closed")
                    || !(1..=8).contains(&s.max_matches)
                    || !(20..=90).contains(&s.cpu_target)
                    || !(1..=3650).contains(&s.expire_days)
                    || s.announcement.len() > 2048
                    || s.pow_threshold == 0
                    || s.invite_threshold < s.pow_threshold
                    || [s.api_limit, s.signup_limit, s.test_limit, s.socket_limit].contains(&0)
                {
                    return fail(
                        400,
                        "Use valid signup settings, positive limits, 1 to 8 matches and a CPU target of 20 to 90.",
                    );
                }
                self.change_settings(s)?;
                v
            }
            ("GET", ["accounts"]) => {
                json!({"accounts":self.filter(&json!(q),None)?.into_iter().take(1000).collect::<Vec<_>>() })
            }
            ("POST", ["accounts", "bulk"]) => {
                if b.get("ids").is_none() && b.get("filter").is_none() {
                    return fail(400, "Supply ids or an explicit filter.");
                }
                let list = self.filter(b.get("filter").unwrap_or(&json!({})), b.get("ids"))?;
                let action = field(b, "action", 32)?;
                if !matches!(action, "enable" | "disable" | "set_priority" | "delete") {
                    return fail(400, "Choose enable, disable, set_priority or delete.");
                }
                if !dry {
                    for a in &list {
                        let id = a["id"].as_i64().unwrap();
                        if matches!(action, "delete" | "disable") {
                            self.eject(id)?
                        }
                        if action == "set_priority" {
                            self.update_priority(id, b["priority"].as_bool().unwrap_or(true))?;
                        }
                        match action {
                            "delete" => self.db.execute("delete from accounts where id=?", [id])?,
                            "set_priority" => self.db.execute(
                                "update accounts set priority=? where id=?",
                                params![b["priority"].as_bool().unwrap_or(true), id],
                            )?,
                            _ => self.db.execute(
                                "update accounts set disabled=? where id=?",
                                params![action == "disable", id],
                            )?,
                        };
                    }
                }
                json!({"count":list.len(),"sample":&list[..list.len().min(10)]})
            }
            ("GET", ["addresses"]) => {
                json!({"addresses":rows(&self.db,&format!("{ADDRESSES} order by last_seen desc limit 1000"),[])?})
            }
            ("GET", ["audit"]) => {
                json!({"audit":rows(&self.db,"select * from audit order by rowid desc limit 500",[])?})
            }
            ("GET", ["games"]) => json!({"games":self.list_games(None,true)?}),
            ("POST", ["games", id, "cancel"]) => {
                self.cancel(id)?;
                ok()
            }
            ("GET", ["invites"]) => {
                json!({"invites":rows(&self.db,&format!("{INVITES} order by rowid desc"),[])?})
            }
            ("POST", ["invites"]) => {
                let mut code = field(b, "code", 32)?.to_owned();
                if code.is_empty() {
                    code = token()[..24].into()
                }
                let n = b["max_uses"].as_i64().unwrap_or(1);
                if !accounts::name_ok(&code, 3) || n < 1 {
                    return fail(400, "Use a name-like invite code and at least one use.");
                }
                let game = field(b, "game_id", 64)?;
                let game = (!game.is_empty()).then_some(game);
                if let Some(id) = game {
                    if !self.games.get(id).is_some_and(|g| g.status == "open") {
                        return fail(400, "Choose an open game or omit game_id.");
                    }
                }
                self.db.execute("insert into invites(code,label,max_uses,expires_at,priority,game_id) values(?,?,?,?,?,?)",params![code,field(b,"label",128)?,n,expiry(b)?,b["priority"].as_bool().unwrap_or(true),game])?;
                rows(&self.db, &format!("{INVITES} where code=?"), [code])?
                    .pop()
                    .unwrap()
            }
            ("DELETE", ["invites"]) => {
                self.db
                    .execute("delete from invites where code=?", [field(b, "code", 32)?])?;
                ok()
            }
            ("GET", ["blocks"]) => {
                json!({"blocks":rows(&self.db,"select * from blocks where expires_at is null or expires_at>?",[now()])?})
            }
            ("POST", ["blocks"]) => {
                let n = net(field(b, "cidr", 80)?)?;
                if self.protected(n) {
                    return fail(400,"Choose a narrower range that excludes loopback, admins and allowed addresses.");
                }
                self.db.execute(
                    "insert or replace into blocks values(?,?,?)",
                    params![n.to_string(), field(b, "reason", 256)?, expiry(b)?],
                )?;
                self.refresh_blocks()?;
                ok()
            }
            ("DELETE", ["blocks"]) => {
                self.db.execute(
                    "delete from blocks where cidr=?",
                    [net(field(b, "cidr", 80)?)?.to_string()],
                )?;
                self.refresh_blocks()?;
                ok()
            }
            ("POST", ["blocks", "bulk"]) => {
                if b["non_participating"] != true {
                    return fail(400, "Set non_participating to true.");
                }
                let since = now()
                    - b["seen_within_s"]
                        .as_i64()
                        .unwrap_or(3600)
                        .clamp(1, 31536000);
                let mut nets = vec![];
                for a in rows(
                    &self.db,
                    &format!("{ADDRESSES} having participating=0 and last_seen>=?"),
                    [since],
                )? {
                    let n = net(a["ip"].as_str().unwrap())?;
                    if !self.protected(n) {
                        nets.push(n.to_string())
                    }
                }
                if !dry {
                    let until = expiry(b)?.unwrap_or(now() + 86400);
                    let tx = self.db.transaction()?;
                    for n in &nets {
                        tx.execute(
                            "insert or ignore into blocks values(?,'non-participating',?)",
                            params![n, until],
                        )?;
                    }
                    tx.commit()?;
                    self.refresh_blocks()?;
                }
                json!({"count":nets.len(),"sample":&nets[..nets.len().min(10)]})
            }
            _ => return Err(missing()),
        };
        if m != "GET" {
            let detail = if r == ["invites"] {
                "invite changed".to_string()
            } else {
                b.to_string()
            };
            self.audit(ip, &format!("{m} {}", r.join("/")), &detail)?;
        }
        Ok(Json(out).into_response())
    }
}
