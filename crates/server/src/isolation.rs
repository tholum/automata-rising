//! Linux x86-64 worker boundary. No privileged daemon or user namespace required.
//! Prepare everything before fork. The pre_exec callback only performs syscalls.
use libc::*;
use std::{
    fs::OpenOptions,
    io,
    os::unix::{fs::OpenOptionsExt, io::AsRawFd},
    path::Path,
    process::Stdio,
};
use tokio::process::{Child, Command};
#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
compile_error!("ar-server worker isolation requires x86_64 Linux");

pub fn protect_server() -> io::Result<()> {
    check(unsafe { prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) } as i64)
}
/// Lowest priority. Set before the worker starts threads, which inherit it.
pub fn yield_cpu(pid: u32) {
    unsafe { setpriority(PRIO_PROCESS, pid, 19) };
}
fn check(rc: i64) -> io::Result<()> {
    if rc < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
#[repr(C, packed)]
struct PathRule {
    access: u64,
    fd: i32,
}

fn filter() -> Vec<sock_filter> {
    let ins = |code, k, jt, jf| sock_filter { code, k, jt, jf };
    let mut v = vec![
        ins(0x20, 4, 0, 0),
        ins(0x15, 0xc000003e, 1, 0),
        ins(6, SECCOMP_RET_KILL_PROCESS, 0, 0),
        ins(0x20, 0, 0, 0),
        ins(0x35, 0x40000000, 0, 1),
        ins(6, SECCOMP_RET_KILL_PROCESS, 0, 0),
        // glibc retries clone3 with clone when given ENOSYS. Permit threads only.
        ins(0x15, SYS_clone3 as u32, 0, 1),
        ins(6, SECCOMP_RET_ERRNO | ENOSYS as u32, 0, 0),
        ins(0x15, SYS_clone as u32, 0, 3),
        ins(0x20, 16, 0, 0),
        ins(0x45, CLONE_THREAD as u32, 0, 1),
        ins(6, SECCOMP_RET_ALLOW, 0, 0),
        // prlimit64 reaches every process of the same uid, the server included.
        // Pid zero means the caller. The kernel only reads the low 32 bits.
        ins(0x15, SYS_prlimit64 as u32, 0, 4),
        ins(0x20, 16, 0, 0),
        ins(0x15, 0, 0, 1),
        ins(6, SECCOMP_RET_ALLOW, 0, 0),
        ins(6, SECCOMP_RET_ERRNO | EPERM as u32, 0, 0),
    ];
    // fcntl can point pipe signals at another process (F_SETOWN, F_SETSIG,
    // O_ASYNC). Permit only plain descriptor work.
    let plain = [F_DUPFD, F_DUPFD_CLOEXEC, F_GETFD, F_SETFD, F_GETFL];
    v.push(ins(0x15, SYS_fcntl as u32, 0, 2 * plain.len() as u8 + 6));
    v.push(ins(0x20, 24, 0, 0));
    for command in plain {
        v.push(ins(0x15, command as u32, 0, 1));
        v.push(ins(6, SECCOMP_RET_ALLOW, 0, 0));
    }
    v.extend([
        ins(0x15, F_SETFL as u32, 0, 3),
        ins(0x20, 32, 0, 0),
        ins(0x45, O_ASYNC as u32, 1, 0),
        ins(6, SECCOMP_RET_ALLOW, 0, 0),
        ins(6, SECCOMP_RET_ERRNO | EPERM as u32, 0, 0),
    ]);
    // Explicit allow list. In particular no network, signal send, namespace,
    // kernel instrumentation, cross-process access, io_uring or filesystem mutation.
    for n in [
        SYS_read,
        SYS_write,
        SYS_readv,
        SYS_writev,
        SYS_pread64,
        SYS_close,
        SYS_lseek,
        SYS_fstat,
        SYS_newfstatat,
        SYS_statx,
        SYS_stat,
        SYS_lstat,
        SYS_access,
        SYS_faccessat,
        SYS_faccessat2,
        SYS_open,
        SYS_openat,
        SYS_getdents64,
        SYS_readlink,
        SYS_readlinkat,
        SYS_getcwd,
        SYS_mmap,
        SYS_mprotect,
        SYS_mremap,
        SYS_munmap,
        SYS_madvise,
        SYS_brk,
        SYS_memfd_create,
        SYS_ftruncate,
        SYS_membarrier,
        SYS_rt_sigaction,
        SYS_rt_sigreturn,
        SYS_rt_sigprocmask,
        SYS_sigaltstack,
        SYS_restart_syscall,
        SYS_poll,
        SYS_ppoll,
        SYS_pselect6,
        SYS_getrandom,
        SYS_clock_gettime,
        SYS_clock_getres,
        SYS_gettimeofday,
        SYS_nanosleep,
        SYS_clock_nanosleep,
        SYS_time,
        SYS_times,
        SYS_sched_getaffinity,
        SYS_sched_yield,
        SYS_futex,
        SYS_futex_waitv,
        SYS_rseq,
        SYS_set_robust_list,
        SYS_set_tid_address,
        SYS_getuid,
        SYS_geteuid,
        SYS_getgid,
        SYS_getegid,
        SYS_getpid,
        SYS_gettid,
        SYS_getppid,
        SYS_getcpu,
        SYS_getrusage,
        SYS_uname,
        SYS_sysinfo,
        SYS_getrlimit,
        SYS_prctl,
        SYS_arch_prctl,
        SYS_execve,
        SYS_exit,
        SYS_exit_group,
    ] {
        v.push(ins(0x15, n as u32, 0, 1));
        v.push(ins(6, SECCOMP_RET_ALLOW, 0, 0));
    }
    v.push(ins(6, SECCOMP_RET_ERRNO | EPERM as u32, 0, 0));
    v
}
pub fn spawn(path: &Path, check_only: bool) -> io::Result<Child> {
    let path = path.canonicalize()?;
    let mut cmd = Command::new(&path);
    if check_only {
        cmd.arg("--check");
    }
    cmd.env_clear()
        .env("AR_SEAL", "1")
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let open = |p: &Path| {
        OpenOptions::new()
            .read(true)
            .custom_flags(O_PATH | O_CLOEXEC)
            .open(p)
    };
    let files = [open(&path)?, open(Path::new("/usr/lib/x86_64-linux-gnu"))?];
    let rules = filter();
    // A small host or systemd unit can have lower hard limits. Raising one
    // would need CAP_SYS_RESOURCE, and the service has no capabilities.
    let mut limits = [
        (RLIMIT_AS, 1536 * 1024 * 1024),
        // Per real uid (a developer desktop can already have thousands of threads).
        // The dedicated production uid also has systemd TasksMax=96.
        (RLIMIT_NPROC, 8192),
        (RLIMIT_NOFILE, 64),
        (RLIMIT_FSIZE, 0),
        (RLIMIT_CORE, 0),
        (RLIMIT_CPU, 660),
    ];

    for (resource, n) in &mut limits {
        let mut inherited = rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        check(unsafe { getrlimit(*resource, &mut inherited) } as i64)?;
        *n = (*n).min(inherited.rlim_max);
    }
    unsafe {
        cmd.pre_exec(move || {
            check(prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) as i64)?;
            check(prctl(PR_SET_PDEATHSIG, SIGKILL, 0, 0, 0) as i64)?;
            check(syscall(
                SYS_close_range,
                3u32,
                u32::MAX,
                CLOSE_RANGE_CLOEXEC,
            ))?;
            for (resource, n) in limits {
                check(setrlimit(
                    resource,
                    &rlimit {
                        rlim_cur: n,
                        rlim_max: n,
                    },
                ) as i64)?;
            }
            // ABI 3 (Linux 6.2+) covers all filesystem actions through TRUNCATE.
            let handled: u64 = (1 << 15) - 1;
            let fd = syscall(SYS_landlock_create_ruleset, &handled, 8usize, 0);
            check(fd)?;
            for file in &files {
                let rule = PathRule {
                    access: 1 | 4,
                    fd: file.as_raw_fd(),
                };
                check(syscall(SYS_landlock_add_rule, fd, 1, &rule, 0))?;
            }
            check(syscall(SYS_landlock_restrict_self, fd, 0))?;
            close(fd as i32);
            let prog = sock_fprog {
                len: rules.len() as u16,
                filter: rules.as_ptr().cast_mut(),
            };
            check(prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &prog, 0, 0) as i64)
        });
    }
    cmd.spawn()
}
