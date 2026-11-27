//! Single-instance channel.
//!
//! On Windows `tauri-plugin-single-instance` accepts `WM_COPYDATA` with a fixed class/window name
//! and **does not verify the sender**: a foreign process in the same session
//! could send `argv` and make the app open files. This module moves the channel onto a
//! named pipe that verifies the sender's PID and image path and rejects remote
//! clients. Paths still go through `paths::validate_cli_paths`.
//!
//! The second instance exits without creating a window/DB; it leaves the work to the first instance. The pipe
//! server accepts a connection only from the same executable
//! (a foreign process is rejected). The first-instance name lives under `Local\` (session).

/// Upper bound of a single message (32 paths x 4 KB + envelope).
pub const MAX_MESSAGE_BYTES: usize = 64 * 1024;

/// Payload: `u32` little-endian length + JSON `Vec<String>` (the full `argv`).
pub fn encode_args(args: &[String]) -> Option<Vec<u8>> {
    let json = serde_json::to_vec(args).ok()?;
    if json.len() > MAX_MESSAGE_BYTES {
        return None;
    }
    let mut out = Vec::with_capacity(4 + json.len());
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&json);
    Some(out)
}

pub fn decode_args(bytes: &[u8]) -> Option<Vec<String>> {
    if bytes.len() < 4 {
        return None;
    }
    let len = u32::from_le_bytes(bytes[..4].try_into().ok()?) as usize;
    if len > MAX_MESSAGE_BYTES || bytes.len() < 4 + len {
        return None;
    }
    let args: Vec<String> = serde_json::from_slice(&bytes[4..4 + len]).ok()?;
    // A real second instance carries at most 32 files (exe + 32).
    (args.len() <= 33).then_some(args)
}

/// Is the sender's image our own executable? Path comparison
/// is case-insensitive on Windows.
pub fn is_trusted_image(client: &str, ours: &str) -> bool {
    !client.is_empty() && client.eq_ignore_ascii_case(ours)
}

/// Normalization for image-path comparison (the `\\?\` prefix and forward slashes).
fn normalize_image(path: &str) -> String {
    path.trim()
        .trim_start_matches(r"\\?\")
        .replace('/', "\\")
        .to_lowercase()
}

pub fn trusted_client_image(client: &str, ours: &str) -> bool {
    is_trusted_image(&normalize_image(client), &normalize_image(ours))
}

fn hash64(text: &str) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// A per-session name, stable per installation (leaks no personal path).
fn instance_id() -> String {
    let exe = std::env::current_exe().unwrap_or_default();
    format!("BookSmith-{:016x}", hash64(&exe.to_string_lossy()))
}

#[cfg(not(windows))]
mod unix {
    use std::io::{Read, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::PathBuf;
    use std::sync::OnceLock;
    use std::time::Duration;

    use tauri::AppHandle;

    use super::{MAX_MESSAGE_BYTES, decode_args, encode_args, instance_id};

    static APP: OnceLock<AppHandle> = OnceLock::new();

    #[derive(Clone, Copy, PartialEq, Eq)]
    pub enum Instance {
        Primary,
        Secondary,
    }

    fn socket_path() -> PathBuf {
        let base = std::env::var_os("XDG_RUNTIME_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .filter(|dir| dir.is_dir())
            .unwrap_or_else(std::env::temp_dir);
        base.join(format!("{}.sock", instance_id()))
    }

    pub fn claim() -> Instance {
        let path = socket_path();
        if UnixStream::connect(&path).is_ok() {
            return Instance::Secondary;
        }
        let _ = std::fs::remove_file(&path);
        match UnixListener::bind(&path) {
            Ok(listener) => {
                let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
                std::thread::spawn(move || serve(listener));
                Instance::Primary
            }
            Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => Instance::Secondary,
            Err(_) => Instance::Primary,
        }
    }

    fn serve(listener: UnixListener) {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else {
                continue;
            };
            if let Some(argv) = read_payload(&mut stream) {
                deliver(argv);
            }
        }
    }

    fn read_payload(stream: &mut UnixStream) -> Option<Vec<String>> {
        let mut length = [0u8; 4];
        stream.read_exact(&mut length).ok()?;
        let len = u32::from_le_bytes(length) as usize;
        if len > MAX_MESSAGE_BYTES {
            return None;
        }
        let mut bytes = Vec::with_capacity(4 + len);
        bytes.extend_from_slice(&length);
        let mut body = vec![0u8; len];
        stream.read_exact(&mut body).ok()?;
        bytes.extend_from_slice(&body);
        decode_args(&bytes)
    }

    pub fn install_app(app: &AppHandle) {
        let _ = APP.set(app.clone());
    }

    fn deliver(argv: Vec<String>) {
        if let Some(app) = APP.get() {
            crate::open_requests::notify_second_instance(app, &argv);
        } else {
            crate::open_requests::queue_early_args(
                crate::open_requests::parse_second_instance_argv(&argv),
            );
        }
    }

    pub fn forward_and_exit() -> ! {
        let argv: Vec<String> = std::env::args_os()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        if let Some(payload) = encode_args(&argv) {
            let path = socket_path();
            for _ in 0..50 {
                match UnixStream::connect(&path) {
                    Ok(mut stream) => {
                        let _ = stream.write_all(&payload);
                        let _ = stream.flush();
                        break;
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(100)),
                }
            }
        }
        std::process::exit(0)
    }
}

#[cfg(not(windows))]
pub use unix::{Instance, claim, forward_and_exit, install_app};

#[cfg(windows)]
mod windows {
    use std::io::Write;
    use std::sync::OnceLock;
    use std::time::Duration;

    use tauri::AppHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, HANDLE};
    use windows_sys::Win32::Storage::FileSystem::PIPE_ACCESS_INBOUND;
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId, PIPE_READMODE_BYTE,
        PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{
        CreateMutexW, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };

    use super::{MAX_MESSAGE_BYTES, decode_args, encode_args, instance_id, trusted_client_image};

    /// The first instance's mutex handle: not closed for as long as the process lives.
    struct PrimaryGuard(HANDLE);
    unsafe impl Send for PrimaryGuard {}
    unsafe impl Sync for PrimaryGuard {}
    impl Drop for PrimaryGuard {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    static PRIMARY: OnceLock<PrimaryGuard> = OnceLock::new();
    static APP: OnceLock<AppHandle> = OnceLock::new();

    #[derive(Clone, Copy, PartialEq, Eq)]
    pub enum Instance {
        Primary,
        Secondary,
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn object_name(suffix: &str) -> String {
        format!(r"Local\{}-{suffix}", instance_id())
    }

    fn pipe_path() -> String {
        format!(r"\\.\pipe\{}", object_name("pipe"))
    }

    pub fn claim() -> Instance {
        let name = wide(&object_name("mutex"));
        let handle = unsafe { CreateMutexW(std::ptr::null(), 1, name.as_ptr()) };
        if handle.is_null() {
            // If the mutex cannot be created, keep running (the single-instance guarantee is lost).
            return Instance::Primary;
        }
        if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
            unsafe { CloseHandle(handle) };
            return Instance::Secondary;
        }
        let _ = PRIMARY.set(PrimaryGuard(handle));
        let pipe = pipe_path();
        std::thread::spawn(move || serve(pipe));
        Instance::Primary
    }

    /// First-instance pipe server: opens a new pipe instance on every connection.
    fn serve(pipe: String) {
        let name = wide(&pipe);
        loop {
            let handle = unsafe {
                CreateNamedPipeW(
                    name.as_ptr(),
                    PIPE_ACCESS_INBOUND,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                    1,
                    0,
                    MAX_MESSAGE_BYTES as u32,
                    0,
                    std::ptr::null(),
                )
            };
            if handle.is_null() {
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
            let connected = unsafe { ConnectNamedPipe(handle, std::ptr::null_mut()) } != 0
                || unsafe { GetLastError() }
                    == windows_sys::Win32::Foundation::ERROR_PIPE_CONNECTED;
            if connected && let Some(argv) = read_trusted(handle) {
                deliver(argv);
            }
            unsafe { CloseHandle(handle) };
        }
    }

    /// Verifies the client's PID and image path; a connection from a foreign
    /// process is closed without being read.
    fn read_trusted(handle: HANDLE) -> Option<Vec<String>> {
        let mut pid = 0u32;
        if unsafe { GetNamedPipeClientProcessId(handle, &mut pid) } == 0 || pid == 0 {
            return None;
        }
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if process.is_null() {
            return None;
        }
        let mut buffer = [0u16; 1024];
        let mut size = buffer.len() as u32;
        let ok =
            unsafe { QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut size) } != 0;
        unsafe { CloseHandle(process) };
        if !ok {
            return None;
        }
        let client = String::from_utf16_lossy(&buffer[..size as usize]);
        let ours = std::env::current_exe()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default();
        if !trusted_client_image(&client, &ours) {
            return None;
        }
        read_payload(handle)
    }

    fn read_payload(handle: HANDLE) -> Option<Vec<String>> {
        let mut bytes = Vec::new();
        let mut length = [0u8; 4];
        read_exact(handle, &mut length)?;
        let len = u32::from_le_bytes(length) as usize;
        if len > MAX_MESSAGE_BYTES {
            return None;
        }
        bytes.extend_from_slice(&length);
        let mut body = vec![0u8; len];
        read_exact(handle, &mut body)?;
        bytes.extend_from_slice(&body);
        decode_args(&bytes)
    }

    fn read_exact(handle: HANDLE, buffer: &mut [u8]) -> Option<()> {
        use windows_sys::Win32::Storage::FileSystem::ReadFile;
        let mut offset = 0;
        while offset < buffer.len() {
            let mut read = 0u32;
            let remaining = (buffer.len() - offset) as u32;
            let ok = unsafe {
                ReadFile(
                    handle,
                    buffer[offset..].as_mut_ptr(),
                    remaining,
                    &mut read,
                    std::ptr::null_mut(),
                )
            };
            if ok == 0 || read == 0 {
                return None;
            }
            offset += read as usize;
        }
        Some(())
    }

    /// Called once `setup` completes: late second instances are handled directly.
    pub fn install_app(app: &AppHandle) {
        let _ = APP.set(app.clone());
    }

    fn deliver(argv: Vec<String>) {
        if let Some(app) = APP.get() {
            crate::open_requests::notify_second_instance(app, &argv);
        } else {
            crate::open_requests::queue_early_args(
                crate::open_requests::parse_second_instance_argv(&argv),
            );
        }
    }

    pub fn forward_and_exit() -> ! {
        let argv: Vec<String> = std::env::args_os()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        let Some(payload) = encode_args(&argv) else {
            std::process::exit(0);
        };
        let pipe = pipe_path();
        for _ in 0..50 {
            match std::fs::OpenOptions::new().write(true).open(&pipe) {
                Ok(mut file) => {
                    let _ = file.write_all(&payload);
                    let _ = file.flush();
                    break;
                }
                Err(_) => std::thread::sleep(Duration::from_millis(100)),
            }
        }
        // The second instance never opens a window/DB under any condition.
        std::process::exit(0)
    }
}

#[cfg(windows)]
pub use windows::{Instance, claim, forward_and_exit, install_app};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_are_length_prefixed_and_bounded() {
        let args = vec![r"C:\BookSmith.exe".to_owned(), r"C:\a\kitap.pdf".to_owned()];
        let bytes = encode_args(&args).expect("encode");
        assert_eq!(decode_args(&bytes).as_deref(), Some(args.as_slice()));
        assert_eq!(decode_args(&[0, 0]), None);
        assert_eq!(decode_args(&u32::MAX.to_le_bytes()), None);
        let huge = vec!["x".repeat(MAX_MESSAGE_BYTES + 1)];
        assert!(encode_args(&huge).is_none());
    }

    #[test]
    fn single_instance_ignores_messages_from_a_foreign_process() {
        let ours = r"C:\Program Files\BookSmith\BookSmith.exe";
        assert!(trusted_client_image(ours, ours));
        assert!(trusted_client_image(
            r"C:\PROGRAM FILES\BOOKSMITH\BOOKSMITH.EXE",
            ours
        ));
        assert!(trusted_client_image(
            r"\\?\C:\Program Files\BookSmith\BookSmith.exe",
            ours
        ));
        for foreign in [
            r"C:\Windows\System32\cmd.exe",
            r"C:\Users\Public\evil.exe",
            r"C:\Program Files\BookSmith\BookSmithHelper.exe",
            "",
        ] {
            assert!(
                !trusted_client_image(foreign, ours),
                "foreign image accepted: {foreign}"
            );
        }
    }

    #[test]
    fn untrusted_payloads_are_not_decoded() {
        let oversized = {
            let mut bytes = (MAX_MESSAGE_BYTES as u32 + 1).to_le_bytes().to_vec();
            bytes.push(b'[');
            bytes
        };
        assert_eq!(decode_args(&oversized), None);
        // Too many paths (more than 33): rejected.
        let many: Vec<String> = (0..40).map(|i| format!("C:\\a\\{i}.pdf")).collect();
        let bytes = encode_args(&many).expect("encodes under the size cap");
        assert_eq!(decode_args(&bytes), None);
    }
}
