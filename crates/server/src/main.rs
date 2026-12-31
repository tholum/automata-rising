use ar_proto::*;
use axum::{
    body::{to_bytes, Bytes},
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        ConnectInfo, FromRequestParts, Query, Request, State,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json, Router,
};
use ipnet::IpNet;
use rand::{rngs::OsRng, seq::SliceRandom, Rng};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    sync::{broadcast, mpsc, watch},
    time::{sleep, timeout},
};
use tower::ServiceExt;
use tower_http::services::{ServeDir, ServeFile};
mod accounts;
mod admin;
mod games;
mod isolation;
mod pace;
mod runner;
use games::{Game, Seat};
use runner::Live;

type App = Arc<Mutex<Core>>;
type Result<T> = std::result::Result<T, Error>;
type QueryMap = HashMap<String, String>;
#[derive(Debug)]
struct Error(u16, String);
const INVITE_REQUIRED:&str = "An invite is required to play. POST /api/v1/me/invite with your account key and JSON {\"key\":\"...\"}. Look for #key=... in the link you were given.";
const INVITE_HINT:&str = " Look for #key=... in the link you were given. Send it as invite at signup or key to /api/v1/me/invite.";
// A second barrier behind text-only rendering: no inline or foreign scripts,
// no framing. The match viewer needs WebAssembly and blob textures.
const BROWSER_RULES: [(&str, &str); 3] = [
    ("content-security-policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"),
    ("x-frame-options", "DENY"),
    ("strict-transport-security", "max-age=31536000"),
];
fn fail<T>(status: u16, msg: &str) -> Result<T> {
    Err(Error(status, msg.into()))
}
fn bad(msg: &str) -> Error {
    Error(400, msg.into())
}
fn missing() -> Error {
    Error(404, "Not found. Check the name or id and try again.".into())
}
fn limited() -> Error {
    Error(
        429,
        "Limit reached. Wait a minute before trying again.".into(),
    )
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.0).unwrap();
        let code = if self.1 == INVITE_REQUIRED {
            String::from("invite_required")
        } else {
            status
                .canonical_reason()
                .unwrap_or("error")
                .to_ascii_lowercase()
                .replace(' ', "_")
        };
        let mut reply = (
            status,
            Json(json!({"error":{"code":code,"message":self.1}})),
        )
            .into_response();
        let wait = match self.0 {
            429 => "60",
            503 => "5",
            _ => return reply,
        };
        reply
            .headers_mut()
            .insert("retry-after", axum::http::HeaderValue::from_static(wait));
        reply
    }
}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        if matches!(e, rusqlite::Error::QueryReturnedNoRows) {
            return missing();
        }
        if e.sqlite_error_code() == Some(rusqlite::ErrorCode::ConstraintViolation) {
            return Error(409, "That value is already in use. Choose another.".into());
        }
        eprintln!("database: {e}");
        Error(503, "Database unavailable. Try again shortly.".into())
    }
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}
fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
fn token() -> String {
    format!("{:032x}{:032x}", OsRng.gen::<u128>(), OsRng.gen::<u128>())
}
fn env(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.into())
}
fn ok() -> V {
    json!({"ok":true})
}
fn field<'a>(b: &'a V, k: &str, max: usize) -> Result<&'a str> {
    match b.get(k) {
        None | Some(V::Null) => Ok(""),
        Some(V::String(s)) if s.len() <= max => Ok(s),
        _ => Err(bad(&format!("Send {k} as text up to {max} bytes."))),
    }
}
fn rows(db: &Connection, sql: &str, args: impl rusqlite::Params) -> Result<Vec<V>> {
    let mut stmt = db.prepare_cached(sql)?;
    let mut cursor = stmt.query(args)?;
    let mut out = vec![];
    while let Some(row) = cursor.next()? {
        let mut obj = json!({});
        for (i, k) in row.as_ref().column_names().iter().enumerate() {
            use rusqlite::types::ValueRef::*;
            obj[*k] = match row.get_ref(i)? {
                Integer(v)
                    if matches!(
                        *k,
                        "invited"
                            | "priority"
                            | "disabled"
                            | "active"
                            | "participating"
                            | "settling"
                    ) =>
                {
                    json!(v != 0)
                }
                Integer(v) => json!(v),
                Real(v) => json!(v),
                // Lists of names, held as JSON.
                Text(t) if matches!(*k, "written_by" | "run_by" | "bots") => {
                    serde_json::from_slice(t).unwrap_or(V::Null)
                }
                Text(t) => json!(String::from_utf8_lossy(t)),
                _ => V::Null,
            };
        }
        out.push(obj)
    }
    Ok(out)
}
fn cpu_target() -> u32 {
    65
}
fn open_play() -> String {
    "open".into()
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    #[serde(default = "open_play")]
    play: String,
    signup_mode: String,
    auto_step_up: bool,
    pow_threshold: u32,
    invite_threshold: u32,
    signup_limit: u32,
    api_limit: u32,
    test_limit: u32,
    socket_limit: u32,
    participants_only: bool,
    max_matches: usize,
    /// Percent of the machine that fast ladder matches may bring it to.
    #[serde(default = "cpu_target")]
    cpu_target: u32,
    ladder: bool,
    announcement: String,
    expire_days: i64,
}
#[derive(Default)]
struct Rates {
    minute: i64,
    api: u32,
    signup: u32,
    test: u32,
    login: u32,
    sockets: u32,
}
struct Core {
    db: Connection,
    settings: Settings,
    admin_hash: String,
    sessions: HashMap<String, (IpAddr, i64)>,
    rates: HashMap<IpNet, Rates>,
    allow: Vec<IpNet>,
    blocks: Vec<(IpNet, i64)>,
    block_file: Option<PathBuf>,
    challenges: HashMap<String, (IpNet, i64)>,
    signups: VecDeque<i64>,
    games: HashMap<String, Game>,
    queue: VecDeque<Seat>,
    live: HashMap<String, Live>,
    worker: PathBuf,
    replays: PathBuf,
    cap: u64,
    db_cap: i64,
    tests: usize,
    /// Script checks and lab tests waiting for a free worker.
    waiting: usize,
    /// Who met whom lately in the automatic ladder. Fades with every match.
    met: games::Met,
    /// The latest public result of each account.
    last: HashMap<i64, games::LastMatch>,
    /// Matches finished since the server started. Tells pages when to refresh.
    results: u64,
    maintenance: i64,
    ladder_next: i64,
    fit: runner::rating::Fit,
    pace: pace::Pace,
    /// When the pace was last looked at.
    paced: Instant,
    saved_pace: f32,
    began: Instant,
    /// Ends of the ladder matches of the last hour.
    ladder_ends: VecDeque<i64>,
    /// Hash of each script in the ladder, and the upload it belongs to.
    sources: HashMap<(i64, String), (i64, String)>,
}
impl Core {
    fn new() -> anyhow::Result<Self> {
        let db = Connection::open(env("AR_DB", "ar.db"))?;
        db.execute_batch(include_str!("schema.sql"))?;
        if !db.query_row(
            "select exists(select 1 from pragma_table_info('invites') where name='game_id')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            db.execute("alter table invites add column game_id text", [])?;
        }
        for column in ["human_owner", "version", "written_by", "run_by"] {
            if !db.query_row(
                "select exists(select 1 from pragma_table_info('accounts') where name=?)",
                [column],
                |r| r.get::<_, bool>(0),
            )? {
                db.execute(
                    &format!("alter table accounts add column {column} text"),
                    [],
                )?;
            }
        }
        // Results by bot version. Matches from before this existed count as unversioned.
        if !db.query_row(
            "select exists(select 1 from sqlite_master where name='versions')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            db.execute_batch(
                "begin;
                 create table versions(
                  owner integer references accounts(id) on delete cascade,version text,
                  played integer default 0,wins integer default 0,knockouts integer default 0,
                  rating real,written_by text,run_by text,first_at integer,last_at integer,
                  primary key(owner,version));
                 insert into versions(owner,version,played,wins,knockouts,rating,first_at,last_at)
                  select id,'',played,wins,(select count(*) from games g
                    where g.status='finished' and data->>'$.result.how'='knockout'
                    and data->>('$.seats['||(data->>'$.result.winner')||'].owner')=accounts.id),
                   null,created_at,last_game from accounts where played>0;
                 commit;",
            )?;
        }
        let has = |column| {
            db.query_row(
                "select exists(select 1 from pragma_table_info('accounts') where name=?)",
                [column],
                |r| r.get::<_, bool>(0),
            )
        };
        if !has("max_games")? {
            db.execute(
                "alter table accounts add column max_games integer not null default 1",
                [],
            )?;
        }
        if !has("elo")? {
            let tx = db.unchecked_transaction()?;
            tx.execute(
                "alter table accounts add column elo real not null default 1200",
                [],
            )?;
            runner::rating::rebuild(&tx)?;
            // Programmed bots that play over the network used to count as open.
            tx.execute(
                "update accounts set class='script' where class='open' and run_by='[]'",
                [],
            )?;
            tx.commit()?;
        }
        if !has("settled")? {
            // Ladder matches since the rating last had reason to move fast, and
            // the script it belongs to.
            db.execute_batch(
                "begin;
                 alter table accounts add column settled integer not null default 0;
                 alter table accounts add column rated_source text;
                 update accounts set settled=played;
                 commit;",
            )?;
        }
        let mut settings = Settings {
            play: open_play(),
            signup_mode: "open".into(),
            auto_step_up: true,
            pow_threshold: 20,
            invite_threshold: 60,
            signup_limit: 12,
            api_limit: 1200,
            test_limit: 6,
            socket_limit: 24,
            participants_only: false,
            max_matches: env("AR_MAX_MATCHES", "8").parse::<usize>()?.clamp(1, 8),
            cpu_target: cpu_target(),
            ladder: true,
            announcement: String::new(),
            expire_days: 14,
        };
        if let Some(s) = db
            .query_row("select data from settings", [], |r| r.get::<_, String>(0))
            .optional()?
        {
            settings = serde_json::from_str(&s)?;
        }
        let mut games = HashMap::new();
        for data in db
            .prepare("select data from games where status in ('open','queued')")?
            .query_map([], |r| r.get::<_, String>(0))?
        {
            let game: Game = serde_json::from_str(&data?)?;
            games.insert(game.id.clone(), game);
        }
        let replays = PathBuf::from(env("AR_REPLAYS", "replays"));
        let cap = env("AR_REPLAY_MB", "1024")
            .parse::<u64>()?
            .checked_mul(1048576)
            .ok_or_else(|| anyhow::anyhow!("invalid AR_REPLAY_MB"))?;
        let db_cap = env("AR_DB_MB", "1024")
            .parse::<i64>()?
            .checked_mul(1048576)
            .ok_or_else(|| anyhow::anyhow!("invalid AR_DB_MB"))?;
        runner::prepare_replays(&replays, cap)?;
        let last = games::load_last(&db)?;
        let fit = runner::rating::Fit::load(&db)?;
        let good = db
            .query_row("select value from state where key='pace'", [], |r| {
                r.get::<_, f64>(0)
            })
            .optional()?
            .map_or(pace::FIRST, |v| v as f32);
        let mut core = Self {
            db,
            settings,
            admin_hash: env("AR_ADMIN_HASH", ""),
            sessions: HashMap::new(),
            rates: HashMap::new(),
            allow: env("AR_ALLOW", "")
                .split(',')
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.trim().parse())
                .collect::<std::result::Result<Vec<_>, _>>()?,
            blocks: vec![],
            block_file: std::env::var_os("AR_BLOCK_FILE").map(Into::into),
            challenges: HashMap::new(),
            signups: VecDeque::new(),
            games,
            queue: VecDeque::new(),
            live: HashMap::new(),
            worker: env("AR_WORKER", "target/release/ar-worker").into(),
            replays,
            cap,
            db_cap,
            tests: 0,
            waiting: 0,
            met: HashMap::new(),
            last,
            results: 0,
            maintenance: 0,
            ladder_next: 0,
            fit,
            pace: pace::Pace::new(good),
            paced: Instant::now(),
            saved_pace: good,
            began: Instant::now(),
            ladder_ends: VecDeque::new(),
            sources: HashMap::new(),
        };
        core.refresh_blocks()
            .map_err(|e| anyhow::anyhow!("{e:?}"))?;
        Ok(core)
    }
    fn mode(&self) -> &str {
        let s = &self.settings;
        let n = self.signups.len() as u32;
        if !s.auto_step_up || s.signup_mode == "closed" || s.signup_mode == "invite" {
            &s.signup_mode
        } else if n >= s.invite_threshold {
            "invite"
        } else if n >= s.pow_threshold {
            "pow"
        } else {
            &s.signup_mode
        }
    }
    fn status(&self) -> V {
        json!({"play":self.settings.play,"signup_mode":self.mode(),"live_matches":self.live.len(),"queue_length":self.queue.len(),"rules_version":RULES_VERSION,"announcement":self.settings.announcement})
    }
}
fn subnet(ip: IpAddr) -> IpNet {
    IpNet::new(ip, if ip.is_ipv4() { 24 } else { 64 })
        .unwrap()
        .trunc()
}
fn header<'a>(h: &'a HeaderMap, k: &str) -> &'a str {
    h.get(k).and_then(|v| v.to_str().ok()).unwrap_or("")
}
fn client(peer: IpAddr, h: &HeaderMap) -> IpAddr {
    if !peer.is_loopback() {
        return peer.to_canonical();
    }
    header(h, "x-real-ip")
        .parse::<IpAddr>()
        .ok()
        .or_else(|| {
            header(h, "x-forwarded-for")
                .rsplit(',')
                .next()?
                .trim()
                .parse()
                .ok()
        })
        .unwrap_or(peer)
        .to_canonical()
}
#[tokio::main(worker_threads = 2)]
async fn main() -> anyhow::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("admin-token") {
        let key = token();
        println!("Token: {key}\nAR_ADMIN_HASH={}", hash(&key));
        return Ok(());
    }
    isolation::protect_server()?;
    let app = Arc::new(Mutex::new(Core::new()?));
    if env("AR_CHECK_WORKER", "0") == "1" {
        let worker = app.lock().unwrap().worker.clone();
        runner::check_worker(&worker).await?;
    }
    let listener = tokio::net::TcpListener::bind(env("AR_BIND", "127.0.0.1:8787")).await?;
    eprintln!("Listening on {}", listener.local_addr()?);
    tokio::spawn(games::schedule(app.clone()));
    axum::serve(
        listener,
        Router::new()
            .fallback(handler)
            .with_state(app)
            .into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;
    Ok(())
}
async fn handler(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let invite_path = matches!(
        req.uri().path(),
        "/api/v1/signup" | "/api/v1/me/invite" | "/api/v1/admin/invites"
    ) || req.uri().path().starts_with("/i/");
    let mut res = match timeout(Duration::from_secs(65), dispatch(app, peer, req)).await {
        Ok(Ok(r)) => r,
        Ok(Err(mut e)) => {
            if invite_path && !e.1.contains("#key=") {
                e.1.push_str(INVITE_HINT)
            }
            e.into_response()
        }
        Err(_) => Error(
            408,
            "Request timed out. Retry with a smaller request.".into(),
        )
        .into_response(),
    };
    res.headers_mut()
        .insert("cache-control", "no-store".parse().unwrap());
    for (name, value) in BROWSER_RULES {
        res.headers_mut()
            .insert(name, axum::http::HeaderValue::from_static(value));
    }
    res
}
async fn dispatch(app: App, peer: SocketAddr, req: Request) -> Result<Response> {
    let ip = client(peer.ip(), req.headers());
    let path = req.uri().path().to_owned();
    if path == "/healthz" && ip.is_loopback() && peer.ip().is_loopback() {
        app.lock()
            .unwrap()
            .db
            .query_row("select 1", [], |_| Ok(()))?;
        return Ok(
            Json(json!({"ok":true,"worker_checked":env("AR_CHECK_WORKER","0")=="1"}))
                .into_response(),
        );
    }
    let method = req.method().as_str().to_owned();
    let api = path.strip_prefix("/api/v1/");
    let parts: Vec<_> = api.unwrap_or("").split('/').collect();
    let route = parts.as_slice();
    let verb = method.as_str();
    let q = Query::<QueryMap>::try_from_uri(req.uri())
        .map_err(|_| bad("Check query parameters."))?
        .0;
    let ws = header(req.headers(), "sec-websocket-protocol").to_owned();
    let key = header(req.headers(), "authorization")
        .strip_prefix("Bearer ")
        .unwrap_or(&ws);
    let digest = hash(key);
    let (user, admin) =
        app.lock()
            .unwrap()
            .admit(ip, req.headers(), key, verb, route, api.is_some())?;
    let invite = path.strip_prefix("/i/");
    let pass = header(req.headers(), "x-ar-invite");
    let valid_header = !pass.is_empty() && app.lock().unwrap().invite(pass).is_some();
    if api.is_none() {
        let valid = invite.is_some_and(|code| app.lock().unwrap().invite(code).is_some());

        if !matches!(verb, "GET" | "HEAD") {
            return Err(missing());
        }
        if matches!(path.as_str(), "/LLM.md" | "/llms.txt") {
            return Ok(tokio::fs::read_to_string(env("AR_GUIDE", "docs/LLM.md"))
                .await
                .map_err(|_| missing())?
                .into_response());
        }
        app.lock()
            .unwrap()
            .gate(ip, user, admin, valid || valid_header)?;
        if let Some(code) = invite {
            if !valid {
                return fail(404, "Invite expired or invalid. Request a new invite.");
            }
            if !header(req.headers(), "accept").contains("text/html") {
                return Ok(format!("Read /LLM.md. POST /api/v1/signup with JSON {{\"name\":\"your-name\",\"invite\":\"{code}\"}}. Save the returned key privately. It is shown only once.\n").into_response());
            }
        }
        let dir = env("AR_WEB", "web/dist");
        return Ok(ServeDir::new(&dir)
            .fallback(ServeFile::new(format!("{dir}/index.html")))
            .oneshot(req)
            .await
            .unwrap()
            .into_response());
    }
    let (mut head, body) = req.into_parts();
    let upload = matches!((verb, route), ("PUT", ["scripts", _]));
    let max = match route {
        ["matches", _, "orders"] => 2048,
        ["test"] => MAX_SCRIPT_BYTES * 2 + 4096,
        _ if upload => MAX_SCRIPT_BYTES,
        _ => 65536,
    };
    let raw = timeout(Duration::from_secs(10), to_bytes(body, max))
        .await
        .map_err(|_| bad("Send the body within ten seconds."))?
        .map_err(|_| Error(413, format!("Reduce the body to {max} bytes.")))?;
    let b = if raw.is_empty() || upload {
        json!({})
    } else {
        serde_json::from_slice(&raw).map_err(|_| bad("Send a valid JSON object."))?
    };
    if !b.is_object() {
        return fail(400, "Send a JSON object.");
    }
    {
        let mut c = app.lock().unwrap();
        let valid = match route {
            ["signup"] => c.invite(field(&b, "invite", 80)?).is_some(),
            ["me", "invite"] => c.invite(field(&b, "key", 80)?).is_some(),
            _ => false,
        };
        if route != ["admin", "login"] {
            c.gate(ip, user, admin, valid || valid_header)?
        }
        if let ["admin", rest @ ..] = route {
            return c.admin(ip, admin, verb, rest, &q, &b);
        }
        if matches!(
            (verb, route),
            (
                "POST",
                ["games"]
                    | ["games", _, "join" | "start"]
                    | ["queue"]
                    | ["scripts", _, "activate"]
                    | ["test"]
            )
        ) {
            c.require_play(accounts::auth(user)?)?;
        }
        if let Some(value) = c.accounts(verb, route, user, ip, &q, &b)? {
            return Ok(Json(value).into_response());
        }
        if let Some(value) = c.lobby(verb, route, user, &b)? {
            return Ok(Json(value).into_response());
        }
    }
    if let ("GET", ["matches", id, kind @ ("watch" | "play")]) = (verb, route) {
        let upgrade = WebSocketUpgrade::from_request_parts(&mut head, &())
            .await
            .map_err(|_| bad("Connect using WebSocket."))?;
        return runner::socket(app, (ip, user, digest), id, kind, upgrade, ws, &q);
    }
    runner::api(app, verb, route, user, &q, b, raw).await
}
