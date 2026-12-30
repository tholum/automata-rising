//! Called at worker entry after the one exec required to load the worker.
//! The server has already set NO_NEW_PRIVS and installed the primary filter.
pub fn seal() {
    if std::env::var_os("AR_SEAL").is_none() {
        return;
    }
    #[repr(C)]
    struct Program {
        len: u16,
        filter: *const [u32; 2],
    }
    unsafe extern "C" {
        fn prctl(option: i32, ...) -> i32;
    }
    // x86_64 classic BPF. The inherited filter also rejects i386 and x32.
    let filter: [[u32; 2]; 5] = [
        [0x20, 0],
        [0x010015, 59],    // execve
        [0x01000015, 322], // execveat
        [0x06, 0x50001],   // EPERM
        [0x06, 0x7fff0000],
    ];
    let prog = Program {
        len: filter.len() as u16,
        filter: filter.as_ptr(),
    };
    assert_eq!(
        unsafe { prctl(22, 2usize, &prog, 0usize, 0usize) },
        0,
        "cannot seal worker"
    );
}
