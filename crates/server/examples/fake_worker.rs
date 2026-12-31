//! Protocol fixture. Run only as a child of ar-server.
use ar_proto::*;
use std::io::{self, BufRead, Read};
#[path = "../src/lockdown.rs"]
mod lockdown;

fn probe(paths: &str) {
    for path in paths.lines().skip(1) {
        assert!(std::path::Path::new(path).exists());
        assert_eq!(
            std::fs::read(path).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
    }
    assert!(std::env::var_os("AR_ADMIN_HASH").is_none());
    unsafe {
        for fd in 3..64 {
            assert_eq!(libc::fcntl(fd, libc::F_GETFD), -1)
        }
        assert_eq!(libc::socket(libc::AF_INET, libc::SOCK_DGRAM, 0), -1);
        assert_eq!(libc::socket(libc::AF_INET6, libc::SOCK_STREAM, 0), -1);
        // Signal zero checks permission without sending a signal.
        assert_eq!(libc::kill(libc::getppid(), 0), -1);
        // Neither the server's limits nor its signals may be reached.
        let parent = libc::getppid();
        let mut limit: libc::rlimit = std::mem::zeroed();
        assert_eq!(
            libc::prlimit(parent, libc::RLIMIT_NOFILE, std::ptr::null(), &mut limit),
            -1
        );
        assert_eq!(
            libc::prlimit(0, libc::RLIMIT_NOFILE, std::ptr::null(), &mut limit),
            0
        );
        assert_eq!(libc::fcntl(0, libc::F_SETOWN, parent), -1);
        assert_eq!(libc::fcntl(0, 10, libc::SIGUSR1), -1); // F_SETSIG
        let flags = libc::fcntl(0, libc::F_GETFL);
        assert!(flags >= 0);
        assert_eq!(libc::fcntl(0, libc::F_SETFL, flags | libc::O_ASYNC), -1);
        assert_eq!(libc::fcntl(0, libc::F_SETFL, flags), 0);
        assert_eq!(libc::syscall(libc::SYS_execve, 0, 0, 0), -1);
        assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::EPERM));
    }
}
fn emit(event: WorkerOut) {
    println!("{}", serde_json::to_string(&event).unwrap())
}
fn main() {
    lockdown::seal();
    if std::env::args().nth(1).as_deref() == Some("--check") {
        let mut source = String::new();
        io::stdin().read_to_string(&mut source).unwrap();
        if source.starts_with("probe\n") {
            probe(&source)
        }
        if source == "syntax" {
            println!(r#"{{"ok":false,"error":"line 2 invalid"}}"#)
        } else {
            println!(r#"{{"ok":true}}"#)
        }
        return;
    }
    let mut line = String::new();
    io::stdin().read_line(&mut line).unwrap();
    let start: WorkerStart = serde_json::from_str(&line).unwrap();
    let n = start.config.players;
    if start
        .seats
        .iter()
        .any(|s| s.script.as_deref() == Some("crash"))
    {
        std::process::exit(7)
    }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for s in io::stdin().lock().lines().map_while(Result::ok) {
            if let Ok(msg) = serde_json::from_str::<WorkerIn>(&s) {
                if tx.send(msg).is_err() {
                    break;
                }
            }
        }
    });
    emit(WorkerOut::Ready);
    emit(WorkerOut::Snapshot {
        tick: 0,
        sim: "ZmFrZQ==".into(),
    });
    let mut speed = start.speed;
    let mut levels = vec![ViewLevel::Brief; n as usize];
    let mut bodies = vec!["fog".to_owned(); n as usize];
    let ticks = if start
        .seats
        .iter()
        .any(|s| s.script.as_deref() == Some("long"))
    {
        1600
    } else {
        16
    };
    for beat in 0..ticks {
        let tick = beat * 5;
        for m in rx.try_iter() {
            match m {
                WorkerIn::WantViews { seat, level } => levels[seat as usize] = level,
                WorkerIn::Telegram { seat, memo, .. } => {
                    bodies[seat as usize] = memo.unwrap_or_default()
                }
                WorkerIn::Speed { speed: s } => speed = s,
                _ => (),
            }
        }
        for seat in 0..n {
            let i = seat as usize;
            if start.seats[i].telegraph {
                emit(WorkerOut::View {
                    seat,
                    level: levels[i],
                    beat,
                    tick,
                    body: bodies[i].clone(),
                })
            }
            if beat == 0 {
                emit(WorkerOut::Log {
                    seat,
                    tick,
                    level: "info".into(),
                    text: start.seats[i].name.clone(),
                })
            }
        }
        emit(WorkerOut::Frame(Frame {
            tick,
            orders: vec![],
            hash: None,
            load: None,
        }));
        if start.realtime {
            std::thread::sleep(std::time::Duration::from_secs_f32(0.1 / speed))
        }
    }
    emit(WorkerOut::End {
        result: MatchResult {
            end_tick: ticks * 5,
            winner: 0,
            placing: (0..n).collect(),
            stats: vec![SeatStats::default(); n as usize],
            how: WinKind::Points,
        },
        final_hash: "end".into(),
    })
}
