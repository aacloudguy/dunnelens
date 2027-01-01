//! Desktop shell (macOS, Windows, Linux): the Rust supervisor for the Python sidecar and the
//! Node backend, the keychain bridge, the splash and the window. Not built for iOS or Android,
//! where `crate::mobile` runs the reader companion instead (Phase 5.2).

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::window_frame;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(unix)]
use std::os::unix::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Bundle identifier from `tauri.conf.json`. Tauri's `app_local_data_dir()`
/// resolves to `<platform data-local dir>/<identifier>`; the Node and Python
/// children use the same default when run standalone.
pub const APP_IDENTIFIER: &str = "com.dunnecorp.dunnelens";

/// Grace period between asking a child to stop and force-killing it.
const CHILD_STOP_GRACE: Duration = Duration::from_secs(2);
/// How long each child may take to print its `__DUNNELENS_BOOT__` line. Cold
/// starts are I/O-bound (thousands of node_modules files, torch): 30 s was too
/// short for Node loading from a USB disk (measured 11-27 s, once over 30 s).
const CHILD_BOOT_TIMEOUT: Duration = Duration::from_secs(120);

/// Appends the platform executable suffix (`.exe` on Windows, nothing elsewhere).
pub fn exe(name: &str) -> String {
    format!("{}{}", name, std::env::consts::EXE_SUFFIX)
}

fn sidecar_exe_name() -> String {
    exe("dunnelens-sidecar")
}

fn node_exe_name() -> String {
    exe("node")
}

/// Identity of a spawned child, recorded so a later launch can tell whether a
/// PID found in `pids.json` still belongs to our process or has been reused.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct ProcessIdentity {
    pub pid: u32,
    /// Process name as reported by the OS (e.g. `node.exe`, `python`).
    pub name: String,
    /// Full executable path, when the OS let us read it at spawn time.
    #[serde(default)]
    pub exe: Option<String>,
    /// Process start time in seconds since the Unix epoch (sysinfo clock).
    pub start_time: u64,
}

/// Snapshot of a live process, as returned by the OS process table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveProcessInfo {
    pub name: String,
    pub exe: Option<String>,
    pub start_time: u64,
}

/// `pids.json`. The legacy `sidecar_pid` / `node_pid` fields are still written so
/// older builds can read the file; entries that only carry a legacy PID (no
/// identity) are treated as unverifiable and are never killed.
#[derive(Serialize, Deserialize, Default, Debug, Clone, PartialEq, Eq)]
pub struct PidsFile {
    #[serde(default)]
    pub sidecar_pid: Option<u32>,
    #[serde(default)]
    pub node_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidecar: Option<ProcessIdentity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node: Option<ProcessIdentity>,
}

/// Per-launch shared secret handed to both children (`DUNNELENS_TOKEN`) and the
/// webview. Debug output is redacted so it can never leak through `{:?}` logging.
pub struct LaunchToken(String);

impl LaunchToken {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for LaunchToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("LaunchToken(<redacted>)")
    }
}

pub const LAUNCH_TOKEN_BYTES: usize = 32;
pub const LAUNCH_TOKEN_ENV: &str = "DUNNELENS_TOKEN";

/// Lowercase hex encoding.
fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// A launch token is exactly 64 lowercase hex characters (32 bytes).
pub fn is_valid_launch_token(token: &str) -> bool {
    token.len() == LAUNCH_TOKEN_BYTES * 2
        && token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Generates a fresh per-launch token from the OS CSPRNG.
pub fn generate_launch_token() -> Result<LaunchToken, String> {
    let mut buf = [0u8; LAUNCH_TOKEN_BYTES];
    getrandom::fill(&mut buf).map_err(|e| format!("OS random number generator unavailable: {}", e))?;
    let token = hex_lower(&buf);
    if !is_valid_launch_token(&token) {
        return Err("Generated launch token has an unexpected format".into());
    }
    Ok(LaunchToken(token))
}

/// How the main window looks, published to the webview so the frontend can
/// match it: `platform` picks native spacing (traffic lights, caption buttons)
/// and `vibrancy` says whether the sidebar may be translucent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WindowLook {
    pub platform: &'static str,
    pub vibrancy: bool,
}

/// Platform name for the frontend: "macos", "windows" or "linux" (other
/// targets report their `std::env::consts::OS` name).
pub fn shell_platform() -> &'static str {
    std::env::consts::OS
}

/// Applies the native window material behind the transparent webview:
/// the Sidebar vibrancy material on macOS, Mica on Windows 11. Linux has no
/// material, and Windows 10 rejects Mica; in both cases this returns false and
/// the frontend paints solid surfaces instead.
fn apply_window_material(window: &tauri::WebviewWindow) -> bool {
    // Mac App Store build: the webview is opaque (no private API), so a material behind
    // it would never show; report "no vibrancy" and the frontend paints solid surfaces.
    #[cfg(all(target_os = "macos", feature = "mas"))]
    {
        let _ = window;
        false
    }
    #[cfg(all(target_os = "macos", not(feature = "mas")))]
    {
        use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial, NSVisualEffectState};
        match apply_vibrancy(window, NSVisualEffectMaterial::Sidebar, Some(NSVisualEffectState::FollowsWindowActiveState), None) {
            Ok(()) => true,
            Err(e) => {
                eprintln!("[Supervisor] Sidebar vibrancy unavailable: {}", e);
                false
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        match window_vibrancy::apply_mica(window, None) {
            Ok(()) => true,
            Err(e) => {
                eprintln!("[Supervisor] Mica unavailable: {}", e);
                false
            }
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = window;
        false
    }
}

/// Builds the webview bootstrap script that publishes ports, token and window
/// look as `window.__DUNNELENS__` and in the `dunnelens_ports` sessionStorage
/// entry. The token is spliced into a JS string literal, so its format is
/// asserted first (hex only: no quotes, backslashes or `</script>` can appear).
/// The platform name comes from a compile-time constant, but is checked too.
pub fn build_bootstrap_script(node_port: u16, sidecar_port: u16, token: &str, look: WindowLook) -> Result<String, String> {
    if !is_valid_launch_token(token) {
        return Err("Refusing to inject a malformed launch token into the webview".into());
    }
    if look.platform.is_empty() || !look.platform.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) {
        return Err("Refusing to inject a malformed platform name into the webview".into());
    }
    let payload = format!(
        "{{ nodePort: {}, sidecarPort: {}, token: \"{}\", platform: \"{}\", vibrancy: {} }}",
        node_port, sidecar_port, token, look.platform, look.vibrancy
    );
    Ok(format!(
        "try {{ sessionStorage.setItem('dunnelens_ports', JSON.stringify({p})); }} catch(e) {{}} window.__DUNNELENS__ = Object.freeze({p}); window.dispatchEvent(new CustomEvent('dunnelens:ready', {{ detail: window.__DUNNELENS__ }}));",
        p = payload
    ))
}

/// Tells the main page that its window is on screen (or about to be), as a flag and an event;
/// `whenWindowShown` in frontend/src/lib/shell.ts reads both. The page loads at launch in a
/// hidden window, and the first Windows launch unpacks for minutes after that, so the page must
/// not count its "could not start" time limit from its own load.
const MAIN_SHOWN_SCRIPT: &str = "window.__DUNNELENS_SHOWN__ = true; window.dispatchEvent(new CustomEvent('dunnelens:shown'));";

struct ProcessManager {
    sidecar: Mutex<Option<Child>>,
    node: Mutex<Option<Child>>,
    app_dir: PathBuf,
    stopped: AtomicBool,
}

#[derive(Clone, Copy, Debug)]
pub struct DynamicPorts {
    pub node_port: u16,
    pub sidecar_port: u16,
}

impl ProcessManager {
    /// Stops both children (Node first, since it calls the sidecar). Safe to call
    /// repeatedly: close, destroy and exit events all route here.
    fn shutdown(&self) {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        let mut children = Vec::new();
        for slot in [&self.node, &self.sidecar] {
            let mut guard = slot.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(child) = guard.take() {
                children.push(child);
            }
        }
        stop_children(&mut children);
        let _ = fs::remove_file(self.app_dir.join("pids.json"));
    }
}

/// Owns children spawned during startup and stops them if startup fails part-way,
/// so an error after the sidecar spawns can never orphan it. The second field lets the
/// drop take the children out of `StartupPids` first: once stopped and reaped their
/// PIDs are free for reuse, and a later quit (after the startup error dialog) must not
/// kill whatever process gets them (on Windows, a whole tree with taskkill /T).
struct StartupChildren(Vec<Child>, Box<dyn Fn(&[u32]) + Send>);

impl StartupChildren {
    fn into_inner(mut self) -> Vec<Child> {
        std::mem::take(&mut self.0)
    }
}

impl Drop for StartupChildren {
    fn drop(&mut self) {
        // Handed over by `into_inner`, whose caller holds the `StartupPids` lock: taking it again
        // here would hang startup on the splash.
        if self.0.is_empty() {
            return;
        }
        let ours: Vec<u32> = self.0.iter().map(|c| c.id()).collect();
        (self.1)(&ours);
        stop_children(&mut self.0);
    }
}

/// The PIDs of children spawned while startup is still running, before the
/// `ProcessManager` exists. A quit in that window (the splash closed, Cmd-Q, a
/// signal) stops them from here: the startup thread itself may never get to run
/// `StartupChildren`'s drop before the process ends, and on Windows nothing else
/// would (Unix children also watch for the shell's death). The hand-over to the
/// `ProcessManager` happens under the same lock, so each child is stopped by
/// exactly one of the two.
#[derive(Default)]
struct StartupPids {
    state: Mutex<StartupPidsState>,
}

#[derive(Default)]
struct StartupPidsState {
    pids: Vec<u32>,
    quitting: bool,
}

/// Startup was stopped because the app is quitting; not an error to show.
const STARTUP_QUIT: &str = "DunneLens is quitting.";

impl StartupPids {
    fn lock(&self) -> std::sync::MutexGuard<'_, StartupPidsState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Records a child just spawned. Err once the app is quitting: the caller
    /// returns it, and `StartupChildren` stops the child.
    fn register(&self, pid: u32) -> Result<(), String> {
        let mut st = self.lock();
        if st.quitting {
            return Err(STARTUP_QUIT.into());
        }
        st.pids.push(pid);
        Ok(())
    }

    fn quitting(&self) -> bool {
        self.lock().quitting
    }

    /// Drops PIDs whose children the caller stops itself (failed startup), so a
    /// later `begin_quit` never kills a PID the OS has since given to another process.
    fn forget(&self, pids: &[u32]) {
        self.lock().pids.retain(|p| !pids.contains(p));
    }

    /// Marks the app as quitting and returns the children not yet handed over.
    fn begin_quit(&self) -> Vec<u32> {
        let mut st = self.lock();
        st.quitting = true;
        std::mem::take(&mut st.pids)
    }
}

impl Drop for ProcessManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn strip_windows_verbatim(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{}", stripped))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\unc\") {
        PathBuf::from(format!(r"\\{}", stripped))
    } else if let Some(stripped) = s.strip_prefix(r"//?/UNC/") {
        PathBuf::from(format!(r"//{}", stripped))
    } else if let Some(stripped) = s.strip_prefix(r"//?/unc/") {
        PathBuf::from(format!(r"//{}", stripped))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else if let Some(stripped) = s.strip_prefix(r"\\?/") {
        PathBuf::from(stripped)
    } else if let Some(stripped) = s.strip_prefix(r"//?/") {
        PathBuf::from(stripped)
    } else if let Some(stripped) = s.strip_prefix(r"//?\") {
        PathBuf::from(stripped)
    } else {
        path.to_path_buf()
    }
}

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// The directory Tauri's `app_local_data_dir()` resolves to, computed without an
/// `AppHandle` so a crash before the app is built can still be logged:
/// - Windows: `%LOCALAPPDATA%\com.dunnecorp.dunnelens`
/// - macOS: `~/Library/Application Support/com.dunnecorp.dunnelens`
/// - Linux: `$XDG_DATA_HOME/com.dunnecorp.dunnelens` (default `~/.local/share`)
pub fn default_app_data_dir() -> PathBuf {
    #[cfg(windows)]
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME")
        .map(|h| PathBuf::from(h).join("Library").join("Application Support"));
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share")));
    strip_windows_verbatim(&base.unwrap_or_else(std::env::temp_dir).join(APP_IDENTIFIER))
}

/// Reads an absolute directory override from the environment. Relative or
/// empty values are ignored (logged) so a typo cannot scatter data into the cwd.
pub fn env_dir_override(key: &str, value: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let raw = value?;
    if raw.is_empty() {
        return None;
    }
    let path = PathBuf::from(&raw);
    if !path.is_absolute() {
        eprintln!("[Supervisor] Ignoring {}: not an absolute path", key);
        return None;
    }
    Some(strip_windows_verbatim(&path))
}

/// Pins the data dir: `$DUNNELENS_DATA_DIR` when set (e.g. a library on an
/// external disk), otherwise the one Tauri reports. Called once from `setup`.
fn init_app_data_dir(app: &tauri::AppHandle) {
    let dir = env_dir_override("DUNNELENS_DATA_DIR", std::env::var_os("DUNNELENS_DATA_DIR")).unwrap_or_else(|| {
        app.path()
            .app_local_data_dir()
            .map(|d| strip_windows_verbatim(&d))
            .unwrap_or_else(|_| default_app_data_dir())
    });
    let _ = APP_DATA_DIR.set(dir);
}

fn get_app_data_dir() -> PathBuf {
    #[cfg(not(test))]
    let base = APP_DATA_DIR.get().cloned().unwrap_or_else(default_app_data_dir);
    // Tests must never write into the user's real data dir (crash.log, chmod).
    #[cfg(test)]
    let base = APP_DATA_DIR
        .get()
        .cloned()
        .unwrap_or_else(|| std::env::temp_dir().join(format!("dunnelens-test-data-{}", std::process::id())));
    let _ = fs::create_dir_all(base.join("logs"));
    let _ = fs::create_dir_all(base.join("models"));
    // Library, settings and logs are private to the user.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&base, fs::Permissions::from_mode(0o700));
    }
    base
}

fn log_crash(error_msg: &str) {
    let app_dir = get_app_data_dir();
    let crash_log = app_dir.join("logs").join("crash.log");
    rotate_log_if_needed(&crash_log);
    let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
    let entry = format!("[{}] [CRASH] {}\n", ts, error_msg);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&crash_log) {
        let _ = f.write_all(entry.as_bytes());
        let _ = f.flush();
    }
    eprintln!("[CRASH] {}", error_msg);
}

/// Shows a native error dialog and blocks until it is dismissed. Must not be
/// called on the main thread (the supervisor runs on its own thread).
fn show_error_dialog(app: &tauri::AppHandle, title: &str, message: &str) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    eprintln!("{}: {}", title, message);
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Error)
        .blocking_show();
}


fn rotate_log_if_needed(log_path: &Path) {
    if let Ok(meta) = fs::metadata(log_path) {
        if meta.len() > 5 * 1024 * 1024 {
            let old_path = log_path.with_extension("old.log");
            let _ = fs::rename(log_path, old_path);
        }
    }
}

/// PIDs we must never signal: 0/1 (on Unix `killpg(0)` means "my own group")
/// and this process itself.
fn is_signalable_pid(pid: u32) -> bool {
    pid > 1 && pid != std::process::id() && pid <= i32::MAX as u32
}

/// Sends `sig` to the process group led by `pid` (children are spawned as group
/// leaders), falling back to the single PID for processes from older builds.
#[cfg(unix)]
fn signal_group(pid: u32, sig: libc::c_int) -> bool {
    if !is_signalable_pid(pid) {
        return false;
    }
    let p = pid as libc::pid_t;
    unsafe { libc::killpg(p, sig) == 0 || libc::kill(p, sig) == 0 }
}

/// Windows: `taskkill /F /T` ends the whole process tree immediately.
#[cfg(windows)]
fn taskkill_tree(pid: u32) {
    if !is_signalable_pid(pid) {
        return;
    }
    let mut cmd = Command::new("taskkill");
    cmd.args(["/F", "/T", "/PID", &pid.to_string()]);
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::null());
    let _ = cmd.status();
}

/// Stops a process (and its group/tree) that is not our child, e.g. a verified
/// stale PID from a previous crashed launch.
fn kill_pid(pid: u32) {
    if !is_signalable_pid(pid) {
        return;
    }
    #[cfg(windows)]
    taskkill_tree(pid);
    #[cfg(unix)]
    {
        if !signal_group(pid, libc::SIGTERM) {
            return;
        }
        let deadline = Instant::now() + CHILD_STOP_GRACE;
        while Instant::now() < deadline && !exited(pid) {
            thread::sleep(Duration::from_millis(50));
        }
        signal_group(pid, libc::SIGKILL);
    }
}

/// True once `pid` has exited. A child of ours that exited is a zombie until reaped, and
/// `kill(pid, 0)` still finds a zombie, so a stop at quit ran its whole grace period and then
/// sent SIGKILL. `waitid(WNOWAIT)` sees the exit without reaping: the `Child` that owns the
/// process still reaps it, so no later signal can reach a reused PID. For a process that is not
/// our child (a stale one from pids.json) `waitid` fails and the plain liveness check answers.
#[cfg(unix)]
fn exited(pid: u32) -> bool {
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let r = unsafe {
        libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOHANG | libc::WNOWAIT)
    };
    if r == 0 {
        // Our child: with WNOHANG one still running leaves si_pid at 0.
        return unsafe { info.si_pid() } != 0;
    }
    !is_process_alive(pid)
}

/// Stops our own children: asks all of them to exit at once, waits up to
/// `CHILD_STOP_GRACE`, then force-kills whatever is left and reaps them.
fn stop_children(children: &mut Vec<Child>) {
    if children.is_empty() {
        return;
    }
    #[cfg(unix)]
    for child in children.iter() {
        signal_group(child.id(), libc::SIGTERM);
    }
    #[cfg(windows)]
    for child in children.iter() {
        taskkill_tree(child.id());
    }
    let deadline = Instant::now() + CHILD_STOP_GRACE;
    for child in children.iter_mut() {
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(_)) | Err(_) => break,
                Ok(None) => thread::sleep(Duration::from_millis(50)),
            }
        }
        if let Ok(None) = child.try_wait() {
            #[cfg(unix)]
            signal_group(child.id(), libc::SIGKILL);
            let _ = child.kill();
        }
        let _ = child.wait();
    }
    children.clear();
}

/// Children read this to watch for the shell's death (see `parentWatchdog.js`
/// and `sidecars/python/parent_watchdog.py`). Unix only: a child of a dead
/// parent is re-parented, so `getppid()` stops matching this PID.
pub const SUPERVISOR_PID_ENV: &str = "DUNNELENS_SUPERVISOR_PID";

/// Applies platform spawn flags: no console window on Windows; on Unix the
/// child leads its own process group so shutdown can signal its whole tree.
/// Because a group leader no longer receives the terminal's Ctrl+C, each child
/// also gets the shell's PID so it can exit on its own if the shell dies
/// without running `shutdown_children` (SIGKILL, crash).
fn configure_child_command(cmd: &mut Command) {
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    #[cfg(unix)]
    {
        cmd.process_group(0);
        cmd.env(SUPERVISOR_PID_ENV, std::process::id().to_string());
    }
}

/// Set by the Unix signal handler; polled by `install_exit_signal_bridge`.
#[cfg(unix)]
static EXIT_SIGNAL: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);

#[cfg(unix)]
extern "C" fn record_exit_signal(sig: libc::c_int) {
    // Only an atomic store: async-signal-safe.
    EXIT_SIGNAL.store(sig, Ordering::SeqCst);
}

/// Routes SIGINT / SIGTERM / SIGHUP (Ctrl+C in `tauri dev`, `kill`, logout)
/// into `app.exit(0)`, so `RunEvent::Exit` runs the graceful child shutdown
/// instead of the default action killing the shell and orphaning the children.
#[cfg(unix)]
fn install_exit_signal_bridge(app: &tauri::AppHandle) {
    for sig in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
        // SAFETY: the handler only performs an atomic store.
        unsafe {
            libc::signal(sig, record_exit_signal as extern "C" fn(libc::c_int) as libc::sighandler_t);
        }
    }
    let app = app.clone();
    thread::spawn(move || loop {
        let sig = EXIT_SIGNAL.load(Ordering::SeqCst);
        if sig != 0 {
            eprintln!("[Supervisor] Received signal {}; shutting down children.", sig);
            // Shut down here as well: exit() may not deliver RunEvent::Exit if the
            // event loop is already winding down.
            shutdown_children(&app);
            app.exit(0);
            return;
        }
        thread::sleep(Duration::from_millis(100));
    });
}

#[allow(dead_code)]
fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("tasklist");
        cmd.args(["/FI", &format!("PID eq {}", pid), "/NH"]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        if let Ok(output) = cmd.output() {
            let s = String::from_utf8_lossy(&output.stdout);
            return s.contains(&pid.to_string());
        }
        false
    }
    #[cfg(not(windows))]
    {
        let res = unsafe { libc::kill(pid as libc::pid_t, 0) };
        res == 0
    }
}

/// Reads the live process with `pid` from the OS process table.
fn lookup_live_process(pid: u32) -> Option<LiveProcessInfo> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    if pid == 0 {
        return None;
    }
    let spid = Pid::from_u32(pid);
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[spid]),
        true,
        ProcessRefreshKind::nothing().with_exe(UpdateKind::Always),
    );
    let p = sys.process(spid)?;
    Some(LiveProcessInfo {
        name: p.name().to_string_lossy().into_owned(),
        exe: p.exe().map(|e| e.to_string_lossy().into_owned()),
        start_time: p.start_time(),
    })
}

fn capture_process_identity(pid: u32) -> Option<ProcessIdentity> {
    let live = lookup_live_process(pid)?;
    if live.name.is_empty() || live.start_time == 0 {
        return None;
    }
    Some(ProcessIdentity {
        pid,
        name: live.name,
        exe: live.exe,
        start_time: live.start_time,
    })
}

fn process_strings_equal(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

/// Decides whether a live process is the same process we recorded. Both the
/// executable (path when recorded, otherwise name) and the start time must
/// match; anything we cannot positively verify is treated as "not ours".
pub fn process_identity_matches(recorded: &ProcessIdentity, live: &LiveProcessInfo) -> bool {
    if recorded.pid == 0 || recorded.name.is_empty() || recorded.start_time == 0 {
        return false;
    }
    // sysinfo reports whole seconds; allow 1s of rounding between reads.
    if live.start_time.abs_diff(recorded.start_time) > 1 {
        return false;
    }
    if !process_strings_equal(&recorded.name, &live.name) {
        return false;
    }
    match (&recorded.exe, &live.exe) {
        (Some(rec_exe), Some(live_exe)) => process_strings_equal(rec_exe, live_exe),
        // We recorded a path but can no longer read one: unverifiable.
        (Some(_), None) => false,
        // Path was unreadable at spawn time; name + start time must suffice.
        (None, _) => true,
    }
}

/// Parses `pids.json` (old or new format). Returns `None` for malformed JSON.
pub fn parse_pids_file(content: &str) -> Option<PidsFile> {
    serde_json::from_str::<PidsFile>(content).ok()
}

/// Returns the PIDs from `pids` that are verified to still be our processes
/// and may therefore be killed. Legacy entries (bare PID with no identity),
/// dead PIDs and reused PIDs are dropped.
pub fn verified_stale_pids<F>(pids: &PidsFile, lookup: F) -> Vec<u32>
where
    F: Fn(u32) -> Option<LiveProcessInfo>,
{
    let own_pid = std::process::id();
    let mut out = Vec::new();
    for ident in [pids.sidecar.as_ref(), pids.node.as_ref()].into_iter().flatten() {
        if ident.pid == 0 || ident.pid == own_pid || out.contains(&ident.pid) {
            continue;
        }
        if let Some(live) = lookup(ident.pid) {
            if process_identity_matches(ident, &live) {
                out.push(ident.pid);
            }
        }
    }
    out
}

fn cleanup_stale_pids(app_dir: &Path) {
    let pids_path = app_dir.join("pids.json");
    if pids_path.exists() {
        if let Ok(content) = fs::read_to_string(&pids_path) {
            if let Some(pids) = parse_pids_file(&content) {
                let targets = verified_stale_pids(&pids, lookup_live_process);
                for pid in &targets {
                    eprintln!("[Supervisor] Killing verified stale child process {}", pid);
                    kill_pid(*pid);
                }
                for pid in [pids.sidecar_pid, pids.node_pid].into_iter().flatten() {
                    if !targets.contains(&pid) {
                        eprintln!("[Supervisor] Dropping stale PID {} from pids.json (not verifiably ours)", pid);
                    }
                }
            }
        }
        let _ = fs::remove_file(&pids_path);
    }
}

fn write_atomic_pids(app_dir: &Path, sidecar_pid: u32, node_pid: u32) {
    let pids = PidsFile {
        sidecar_pid: Some(sidecar_pid),
        node_pid: Some(node_pid),
        sidecar: capture_process_identity(sidecar_pid),
        node: capture_process_identity(node_pid),
    };
    let tmp_path = app_dir.join("pids.json.tmp");
    let final_path = app_dir.join("pids.json");
    if let Ok(json) = serde_json::to_string_pretty(&pids) {
        if fs::write(&tmp_path, json).is_ok() {
            let _ = fs::rename(tmp_path, final_path);
        }
    }
}

#[cfg(debug_assertions)]
fn find_project_root() -> PathBuf {
    if let Ok(dir) = std::env::current_dir() {
        if dir.join("backend").join("server.js").exists() {
            return dir;
        }
        if dir.join("..").join("backend").join("server.js").exists() {
            return dir.join("..").canonicalize().unwrap_or_else(|_| dir.join(".."));
        }
    }
    if let Ok(mut exe) = std::env::current_exe() {
        while exe.pop() {
            if exe.join("backend").join("server.js").exists() {
                return exe;
            }
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn wipe_dir(dir: &Path) -> std::io::Result<()> {
    if !dir.exists() {
        return Ok(());
    }

    // Attempt direct removal first
    if fs::remove_dir_all(dir).is_ok() {
        return Ok(());
    }

    // On Windows, read-only file attributes or indexing can cause remove_dir_all to fail.
    // Recursively clear read-only permissions and retry with backoff.
    fn unset_readonly_recursive(p: &Path) {
        if let Ok(entries) = fs::read_dir(p) {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Ok(meta) = entry.metadata() {
                    let mut perms = meta.permissions();
                    if perms.readonly() {
                        perms.set_readonly(false);
                        let _ = fs::set_permissions(&path, perms);
                    }
                    if meta.is_dir() {
                        unset_readonly_recursive(&path);
                    }
                }
            }
        }
    }
    unset_readonly_recursive(dir);

    let mut last_err = None;
    for attempt in 0..5 {
        match fs::remove_dir_all(dir) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                thread::sleep(Duration::from_millis(50 * (attempt + 1)));
            }
        }
    }

    if dir.exists() {
        Err(last_err.unwrap_or_else(|| std::io::Error::new(std::io::ErrorKind::Other, "Failed to remove directory")))
    } else {
        Ok(())
    }
}

fn atomic_rename_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut last_err = None;
    for attempt in 0..5 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                thread::sleep(Duration::from_millis(50 * (attempt + 1)));
            }
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::new(std::io::ErrorKind::Other, "Failed to rename directory")))
}

// --- SHA-256 Digest Implementation ---

pub fn compute_sha256(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    format!("{:x}", hasher.finalize())
}

pub fn compute_file_sha256(path: &Path) -> std::io::Result<String> {
    let file = fs::File::open(path)?;
    let mut reader = BufReader::with_capacity(128 * 1024, file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

// --- Cross-Process Extraction Lock ---

/// Exclusive advisory file lock (`LockFileEx` on Windows, `flock` on Unix) that
/// serialises runtime extraction between concurrent launches. The OS releases it
/// if the holder dies, so there is no stale-lock state to recover from.
///
/// The lock file is intentionally never deleted: removing it while another
/// process waits on the same inode would let a third process lock a fresh file
/// and both would believe they hold the lock.
pub struct ExtractionLock {
    file: fs::File,
    pub lock_path: PathBuf,
}

/// Lock file name for a resource: lowercase, `[a-z0-9_]` only.
pub fn lock_file_name(name: &str) -> String {
    let safe_name: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    format!(".{}.lock", safe_name)
}

impl ExtractionLock {
    pub fn acquire(lock_dir: &Path, name: &str) -> Result<Self, Box<dyn std::error::Error>> {
        Self::acquire_with_timeout(lock_dir, name, Duration::from_secs(60))
    }

    pub fn acquire_with_timeout(lock_dir: &Path, name: &str, timeout: Duration) -> Result<Self, Box<dyn std::error::Error>> {
        let lock_path = strip_windows_verbatim(lock_dir).join(lock_file_name(name));
        let mut file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|e| format!("Failed to open extraction lock {:?}: {}", lock_path, e))?;

        let start = Instant::now();
        loop {
            match file.try_lock() {
                Ok(()) => break,
                Err(fs::TryLockError::WouldBlock) => {
                    if start.elapsed() >= timeout {
                        return Err(format!("Timeout ({:?}) waiting for extraction lock {:?}", timeout, lock_path).into());
                    }
                    thread::sleep(Duration::from_millis(25));
                }
                Err(fs::TryLockError::Error(e)) => {
                    return Err(format!("Failed to acquire extraction lock {:?}: {}", lock_path, e).into());
                }
            }
        }

        // Record the holder's PID for diagnostics only; correctness rests on the OS lock.
        let _ = file.set_len(0);
        let _ = writeln!(file, "{}", std::process::id());
        let _ = file.flush();

        Ok(Self { file, lock_path })
    }
}

impl Drop for ExtractionLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

// --- Decompression Resource Limits ---

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ArchiveLimits {
    pub max_uncompressed_bytes: u64,
    pub max_entries: usize,
    pub max_single_file_bytes: u64,
}

impl ArchiveLimits {
    pub fn node() -> Self {
        Self {
            max_uncompressed_bytes: 200 * 1024 * 1024,      // 200 MB (actual payload: ~83 MB)
            max_entries: 100,                               // 100 entries (actual payload: 1)
            max_single_file_bytes: 150 * 1024 * 1024,       // 150 MB (actual payload: ~83 MB)
        }
    }

    pub fn backend() -> Self {
        Self {
            max_uncompressed_bytes: 800 * 1024 * 1024,      // 800 MB (actual payload: ~253 MB across 7,799 entries)
            max_entries: 20_000,                            // 20,000 entries (actual payload: 7,799)
            max_single_file_bytes: 100 * 1024 * 1024,       // 100 MB (actual largest file: onnxruntime.dll @ 28.8 MB)
        }
    }

    pub fn sidecar() -> Self {
        Self {
            max_uncompressed_bytes: 8 * 1024 * 1024 * 1024, // 8.0 GiB (actual payload: ~5.14 GiB across 10,219 entries)
            max_entries: 25_000,                            // 25,000 entries (actual payload: 10,219)
            max_single_file_bytes: 1536 * 1024 * 1024,      // 1.5 GiB (actual largest file: torch_cuda.dll @ ~957 MB)
        }
    }

    pub fn default_for(target_name: &str, expected_file: &str) -> Self {
        if target_name.eq_ignore_ascii_case("node") || expected_file.eq_ignore_ascii_case(&node_exe_name()) {
            Self::node()
        } else if target_name.eq_ignore_ascii_case("backend") || expected_file.eq_ignore_ascii_case("server.js") {
            Self::backend()
        } else if target_name.eq_ignore_ascii_case("sidecar") || expected_file.eq_ignore_ascii_case(&sidecar_exe_name()) {
            Self::sidecar()
        } else {
            Self {
                max_uncompressed_bytes: 8 * 1024 * 1024 * 1024,
                max_entries: 25_000,
                max_single_file_bytes: 1536 * 1024 * 1024,
            }
        }
    }
}

// --- Windows Path Hardening & Attribute Validation ---

fn is_dos_reserved_device(name: &str) -> bool {
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "CLOCK$",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    RESERVED.iter().any(|&r| r.eq_ignore_ascii_case(name))
}

pub fn validate_entry_name(name: &str) -> Result<(), Box<dyn std::error::Error>> {
    if name.is_empty() {
        // Empty entry name represents the archive root directory in sevenz-rust
        return Ok(());
    }
    // Reject ASCII control characters (0x00..=0x1F)
    if name.chars().any(|c| (c as u32) < 32) {
        return Err("Archive entry contains forbidden null or control character".into());
    }
    // Reject colons anywhere in path (NTFS Alternate Data Streams, drive specifiers, ADS payload evasion)
    if name.contains(':') {
        return Err(format!("Archive entry contains colon / NTFS Alternate Data Stream: {:?}", name).into());
    }
    // Reject Windows forbidden characters: < > " | ? *
    const FORBIDDEN_CHARS: &[char] = &['<', '>', '"', '|', '?', '*'];
    if let Some(bad_char) = name.chars().find(|c| FORBIDDEN_CHARS.contains(c)) {
        return Err(format!("Archive entry contains forbidden Windows character {:?}: {:?}", bad_char, name).into());
    }
    if name.contains("..") {
        return Err(format!("Archive entry contains dangerous '..' path traversal: {:?}", name).into());
    }
    if name.starts_with('/') || name.starts_with('\\') {
        return Err(format!("Archive entry contains absolute root path: {:?}", name).into());
    }

    let components: Vec<&str> = name.split(['/', '\\']).collect();
    let num_components = components.len();

    for (idx, &comp) in components.iter().enumerate() {
        if comp.is_empty() {
            // Standard directory entries in 7z may have a trailing slash (e.g. "dir/")
            if idx == num_components - 1 && num_components > 1 {
                continue;
            }
            return Err(format!("Archive entry contains redundant slashes or empty component: {:?}", name).into());
        }

        if comp == "." {
            return Err(format!("Archive entry contains '.' current-directory token: {:?}", name).into());
        }

        if comp.ends_with('.') || comp.ends_with(' ') {
            return Err(format!("Archive entry component ends with dot or space: {:?}", name).into());
        }

        if comp.starts_with(' ') {
            return Err(format!("Archive entry component starts with space: {:?}", name).into());
        }

        let stem = comp.split('.').next().unwrap_or("").trim();
        if is_dos_reserved_device(stem) {
            return Err(format!("Archive entry component is a Windows DOS reserved device name: {:?}", name).into());
        }
    }

    Ok(())
}

pub fn validate_entry_attributes(entry: &sevenz_rust::SevenZArchiveEntry) -> Result<(), Box<dyn std::error::Error>> {
    if entry.has_windows_attributes {
        let attrs = entry.windows_attributes;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x00000400;
        if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err(format!(
                "Archive entry {:?} rejected: reparse point / symlink attribute detected ({:#010x})",
                entry.name(), attrs
            ).into());
        }
        let posix_type = (attrs >> 16) & 0xF000;
        if posix_type == 0xA000 {
            return Err(format!(
                "Archive entry {:?} rejected: POSIX symlink detected (mode {:#06o})",
                entry.name(), (attrs >> 16) & 0xFFFF
            ).into());
        }
    }
    Ok(())
}

pub fn validate_archive_entries(archive_path: &Path, limits: ArchiveLimits) -> Result<(), Box<dyn std::error::Error>> {
    let sz = sevenz_rust::SevenZReader::open(archive_path, sevenz_rust::Password::empty())
        .map_err(|e| format!("Failed to read 7z central directory of {:?}: {}", archive_path, e))?;

    let files = &sz.archive().files;
    if files.len() > limits.max_entries {
        return Err(format!(
            "Archive {:?} contains {} entries, exceeding maximum permitted limit of {}",
            archive_path, files.len(), limits.max_entries
        ).into());
    }

    let mut total_uncompressed_bytes: u64 = 0;
    for entry in files.iter() {
        validate_entry_name(entry.name())?;
        validate_entry_attributes(entry)?;

        if entry.size() > limits.max_single_file_bytes {
            return Err(format!(
                "Archive entry {:?} has uncompressed size {} bytes, exceeding maximum single file limit of {} bytes",
                entry.name(), entry.size(), limits.max_single_file_bytes
            ).into());
        }

        total_uncompressed_bytes = total_uncompressed_bytes.checked_add(entry.size())
            .ok_or_else(|| format!("Integer overflow calculating uncompressed size of {:?}", archive_path))?;

        if total_uncompressed_bytes > limits.max_uncompressed_bytes {
            return Err(format!(
                "Archive {:?} total uncompressed size exceeds maximum permitted limit of {} bytes",
                archive_path, limits.max_uncompressed_bytes
            ).into());
        }
    }

    Ok(())
}

// --- Completion Manifest & Verification ---

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct CriticalFileCheck {
    pub relative_path: String,
    pub min_size: u64,
    pub is_directory: bool,
}

/// SHA-256 of one extracted file, relative to the runtime's target directory
/// (forward slashes; may include the nested `dunnelens-sidecar/` prefix).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct FileHash {
    pub relative_path: String,
    pub size: u64,
    pub sha256: String,
}

/// Manifest format version. v2 added `file_hashes`; v1 manifests are rejected,
/// which triggers a re-extraction when the archive is still present.
pub const MANIFEST_VERSION: u32 = 2;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ExtractionManifest {
    pub version: u32,
    pub archive_name: String,
    pub archive_size: u64,
    pub archive_sha256: String,
    pub extracted_at: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub critical_files: Vec<CriticalFileCheck>,
    #[serde(default)]
    pub file_hashes: Vec<FileHash>,
}

/// Resolves a critical path either directly under `root` or under the nested
/// `dunnelens-sidecar/` folder, returning the path relative to `root`.
fn resolve_critical_relative(root: &Path, relative_path: &str) -> Option<String> {
    if root.join(relative_path).exists() {
        Some(relative_path.replace('\\', "/"))
    } else if root.join("dunnelens-sidecar").join(relative_path).exists() {
        Some(format!("dunnelens-sidecar/{}", relative_path.replace('\\', "/")))
    } else {
        None
    }
}

fn join_relative(root: &Path, relative_path: &str) -> PathBuf {
    let mut p = root.to_path_buf();
    for comp in relative_path.split('/') {
        p.push(comp);
    }
    p
}

/// Hashes every non-directory critical file (always includes the runtime's
/// executable / entry point). Only these key files are hashed: the sidecar
/// payload is ~5 GiB and hashing all of it on every launch would be too slow.
fn collect_file_hashes(root: &Path, critical_files: &[CriticalFileCheck]) -> Result<Vec<FileHash>, Box<dyn std::error::Error>> {
    let mut hashes = Vec::new();
    for check in critical_files.iter().filter(|c| !c.is_directory) {
        let rel = resolve_critical_relative(root, &check.relative_path)
            .ok_or_else(|| format!("Cannot hash missing critical file {:?}", check.relative_path))?;
        let path = join_relative(root, &rel);
        let size = fs::metadata(&path)?.len();
        let sha256 = compute_file_sha256(&path)?;
        hashes.push(FileHash { relative_path: rel, size, sha256 });
    }
    Ok(hashes)
}

/// Verifies recorded file hashes against the files under `root`.
pub fn verify_file_hashes(root: &Path, hashes: &[FileHash]) -> Result<(), String> {
    if hashes.is_empty() {
        return Err("manifest records no file hashes".into());
    }
    for h in hashes {
        validate_entry_name(&h.relative_path)
            .map_err(|e| format!("invalid hashed path {:?}: {}", h.relative_path, e))?;
        let path = join_relative(root, &h.relative_path);
        let size = fs::metadata(&path)
            .map_err(|e| format!("hashed file {:?} unreadable: {}", h.relative_path, e))?
            .len();
        if size != h.size {
            return Err(format!("size mismatch for {:?}: expected {}, found {}", h.relative_path, h.size, size));
        }
        let actual = compute_file_sha256(&path)
            .map_err(|e| format!("failed to hash {:?}: {}", h.relative_path, e))?;
        if !actual.eq_ignore_ascii_case(&h.sha256) {
            return Err(format!("SHA-256 mismatch for {:?}", h.relative_path));
        }
    }
    Ok(())
}

fn collect_critical_files_in_staging(staging_dir: &Path, expected_file: &str) -> Vec<CriticalFileCheck> {
    let mut critical = Vec::new();
    // 1. Always record expected_file with min_size: 1 (non-zero guard)
    critical.push(CriticalFileCheck {
        relative_path: expected_file.to_string(),
        min_size: 1,
        is_directory: false,
    });

    // 2. Discover standard structural markers if present in payload
    if staging_dir.join("package.json").exists() {
        critical.push(CriticalFileCheck {
            relative_path: "package.json".to_string(),
            min_size: 1,
            is_directory: false,
        });
    }
    if staging_dir.join("node_modules").is_dir() {
        critical.push(CriticalFileCheck {
            relative_path: "node_modules".to_string(),
            min_size: 0,
            is_directory: true,
        });
    }
    if staging_dir.join("_internal").is_dir() || staging_dir.join("dunnelens-sidecar").join("_internal").is_dir() {
        critical.push(CriticalFileCheck {
            relative_path: "_internal".to_string(),
            min_size: 0,
            is_directory: true,
        });
    }
    if staging_dir.join("config.json").exists() {
        critical.push(CriticalFileCheck {
            relative_path: "config.json".to_string(),
            min_size: 1,
            is_directory: false,
        });
    }

    critical
}

pub fn is_manifest_valid(target_dir: &Path, archive_path: &Path, expected_file: &str) -> bool {
    let manifest_path = target_dir.join(".extraction_manifest.json");
    if !manifest_path.exists() {
        return false;
    }

    let content = match fs::read_to_string(&manifest_path) {
        Ok(c) => c,
        Err(_) => return false,
    };

    let manifest: ExtractionManifest = match serde_json::from_str(&content) {
        Ok(m) => m,
        Err(_) => return false,
    };

    if manifest.version != MANIFEST_VERSION {
        eprintln!(
            "[Supervisor] Manifest version {} in {:?} is not {}; re-extraction required",
            manifest.version, target_dir, MANIFEST_VERSION
        );
        return false;
    }

    if archive_path.exists() {
        if let Some(fname) = archive_path.file_name() {
            if !fname.to_string_lossy().eq_ignore_ascii_case(&manifest.archive_name) {
                eprintln!(
                    "[Supervisor] Archive name mismatch for {:?}: manifest={}, current={}. Update detected!",
                    archive_path, manifest.archive_name, fname.to_string_lossy()
                );
                return false;
            }
        }

        if let Ok(meta) = archive_path.metadata() {
            if meta.len() != manifest.archive_size {
                eprintln!(
                    "[Supervisor] Archive size mismatch for {:?}: manifest={}, current={}. Update detected!",
                    archive_path, manifest.archive_size, meta.len()
                );
                return false;
            }
        } else {
            return false;
        }

        match compute_file_sha256(archive_path) {
            Ok(hash) => {
                if !hash.eq_ignore_ascii_case(&manifest.archive_sha256) {
                    eprintln!(
                        "[Supervisor] Archive SHA-256 mismatch for {:?}: manifest={}, current={}. Update detected!",
                        archive_path, manifest.archive_sha256, hash
                    );
                    return false;
                }
            }
            Err(e) => {
                eprintln!("[Supervisor] Failed to compute archive SHA-256 for {:?}: {}", archive_path, e);
                return false;
            }
        }
    }

    match verify_extracted_runtime(target_dir, expected_file) {
        Ok(()) => true,
        Err(e) => {
            eprintln!("[Supervisor] Manifest check failed for {:?}: {}", target_dir, e);
            false
        }
    }
}

/// Verifies an extracted runtime directory without consulting its source
/// archive: manifest version, critical files, the expected entry point and
/// the recorded per-file SHA-256 hashes. Used before launching a runtime whose
/// archive has been deleted, and after every extraction.
pub fn verify_extracted_runtime(target_dir: &Path, expected_file: &str) -> Result<(), String> {
    let manifest_path = target_dir.join(".extraction_manifest.json");
    let content = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("manifest {:?} unreadable: {}", manifest_path, e))?;
    let manifest: ExtractionManifest = serde_json::from_str(&content)
        .map_err(|e| format!("manifest {:?} malformed: {}", manifest_path, e))?;
    if manifest.version != MANIFEST_VERSION {
        return Err(format!("manifest version {} is not {}", manifest.version, MANIFEST_VERSION));
    }

    // Verify critical files
    for check in &manifest.critical_files {
        let p1 = target_dir.join(&check.relative_path);
        let p2 = target_dir.join("dunnelens-sidecar").join(&check.relative_path);
        let path = if p1.exists() {
            p1
        } else if p2.exists() {
            p2
        } else {
            return Err(format!("missing critical file {:?}", check.relative_path));
        };

        if check.is_directory {
            if !path.is_dir() {
                return Err(format!("{:?} is not a directory", path));
            }
        } else {
            let size = path.metadata().map(|m| m.len()).unwrap_or(0);
            if size < check.min_size {
                return Err(format!("{:?} size {} < min_size {}", path, size, check.min_size));
            }
        }
    }

    // Verify expected verification file is non-zero
    let exp1 = target_dir.join(expected_file);
    let exp2 = target_dir.join("dunnelens-sidecar").join(expected_file);
    let exp_size = exp1.metadata().map(|m| m.len())
        .or_else(|_| exp2.metadata().map(|m| m.len()))
        .unwrap_or(0);
    if exp_size == 0 {
        return Err(format!("expected file {:?} is 0 bytes or missing", expected_file));
    }

    // The expected entry point must be among the hashed files.
    let expected_rel = resolve_critical_relative(target_dir, expected_file)
        .ok_or_else(|| format!("expected file {:?} missing", expected_file))?;
    if !manifest.file_hashes.iter().any(|h| h.relative_path == expected_rel) {
        return Err(format!("manifest has no hash for expected file {:?}", expected_rel));
    }

    verify_file_hashes(target_dir, &manifest.file_hashes)
}

fn write_manifest(
    staging_dir: &Path,
    archive_path: &Path,
    file_count: usize,
    total_bytes: u64,
    critical_files: Vec<CriticalFileCheck>,
) -> Result<(), Box<dyn std::error::Error>> {
    let archive_name = archive_path.file_name().unwrap_or_default().to_string_lossy().to_string();
    let archive_size = fs::metadata(archive_path)?.len();
    let archive_sha256 = compute_file_sha256(archive_path)?;
    let extracted_at = chrono::Utc::now().to_rfc3339();
    let file_hashes = collect_file_hashes(staging_dir, &critical_files)?;

    let manifest = ExtractionManifest {
        version: MANIFEST_VERSION,
        archive_name,
        archive_size,
        archive_sha256,
        extracted_at,
        file_count,
        total_bytes,
        critical_files,
        file_hashes,
    };

    let json = serde_json::to_string_pretty(&manifest)?;
    let manifest_path = staging_dir.join(".extraction_manifest.json");
    fs::write(manifest_path, json)?;
    Ok(())
}

// --- Rollback-Safe Promotion & Startup Recovery ---

pub fn recover_interrupted_rotations(target_dir: &Path, expected_file: &str) {
    let backup_dir = target_dir.with_extension("backup");
    let staging_dir = target_dir.with_extension("staging");

    let target_has_expected = target_dir.exists() && (
        target_dir.join(expected_file).exists() || target_dir.join("dunnelens-sidecar").join(expected_file).exists()
    );
    let backup_has_expected = backup_dir.exists() && (
        backup_dir.join(expected_file).exists() || backup_dir.join("dunnelens-sidecar").join(expected_file).exists()
    );

    // Case 1: Target is missing or broken (e.g. empty stub or interrupted promotion),
    // but backup contains the valid runtime.
    // Invariant: Never delete the last validated runtime -> restore backup -> target.
    if !target_has_expected && backup_has_expected {
        eprintln!(
            "[Supervisor] Interrupted rotation detected: target {:?} missing or broken, but valid backup found. Restoring {:?} -> {:?}",
            target_dir, backup_dir, target_dir
        );
        if target_dir.exists() {
            let _ = wipe_dir(target_dir);
        }
        if let Err(e) = atomic_rename_dir(&backup_dir, target_dir) {
            eprintln!("[Supervisor] Error restoring backup directory to target: {}", e);
        }
        if staging_dir.exists() {
            let _ = wipe_dir(&staging_dir);
        }
        return;
    }

    // Case 2: Target contains the valid runtime and backup_dir exists (promotion finished, but backup cleanup was interrupted).
    if target_has_expected && backup_dir.exists() {
        eprintln!("[Supervisor] Interrupted cleanup detected: removing leftover backup directory {:?}", backup_dir);
        if let Err(e) = wipe_dir(&backup_dir) {
            eprintln!("[Supervisor] Notice: Leftover backup directory cleanup deferred: {}", e);
        }
    }
}

pub fn promote_staging_dir(staging_dir: &Path, target_dir: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let backup_dir = target_dir.with_extension("backup");

    if backup_dir.exists() {
        let _ = wipe_dir(&backup_dir);
        if backup_dir.exists() {
            return Err(format!("Cannot promote: failed to remove stale backup directory {:?}", backup_dir).into());
        }
    }

    let had_existing_target = target_dir.exists();

    // Step A: Move existing target to backup if it exists
    if had_existing_target {
        atomic_rename_dir(target_dir, &backup_dir)
            .map_err(|e| format!("Failed to move existing target {:?} to backup {:?}: {}", target_dir, backup_dir, e))?;
    }

    // Step B: Promote staging to target
    if let Err(e) = atomic_rename_dir(staging_dir, target_dir) {
        eprintln!("[Supervisor] Promotion failed: {}. Attempting rollback...", e);
        if had_existing_target && backup_dir.exists() {
            match atomic_rename_dir(&backup_dir, target_dir) {
                Ok(()) => eprintln!("[Supervisor] Rollback succeeded: previous target runtime restored."),
                Err(rollback_err) => eprintln!("[Supervisor] FATAL: Rollback failed: {}. Backup preserved at {:?}", rollback_err, backup_dir),
            }
        }
        if staging_dir.exists() {
            let _ = wipe_dir(staging_dir);
        }
        return Err(format!("Failed to promote staging to target (rollback attempted): {}", e).into());
    }

    // Step C: Cleanup backup after successful promotion (failure is non-fatal)
    if backup_dir.exists() {
        if let Err(e) = wipe_dir(&backup_dir) {
            eprintln!("[Supervisor] Notice: Cleanup of backup {:?} deferred: {}", backup_dir, e);
        }
    }

    Ok(())
}

pub fn unpack_managed_archive_7z(
    archive_path: &Path,
    target_dir: &Path,
    expected_file: &str,
    delete_archive_on_success: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let archive_path = strip_windows_verbatim(archive_path);
    let target_dir = strip_windows_verbatim(target_dir);

    // Startup recovery of any interrupted rotations
    recover_interrupted_rotations(&target_dir, expected_file);

    // Fast-path: check if target directory already has a verified manifest matching archive SHA-256
    if is_manifest_valid(&target_dir, &archive_path, expected_file) {
        return Ok(());
    }

    let parent_dir = target_dir.parent().ok_or("Target directory has no parent")?;
    fs::create_dir_all(parent_dir)?;

    let target_name = target_dir.file_name().unwrap_or_default().to_string_lossy();
    let _lock = ExtractionLock::acquire(parent_dir, &target_name)?;

    // Re-check post-lock: another process may have completed extraction while we waited
    recover_interrupted_rotations(&target_dir, expected_file);
    if is_manifest_valid(&target_dir, &archive_path, expected_file) {
        return Ok(());
    }

    eprintln!("[Supervisor] Unpacking managed archive from {:?} to {:?}", archive_path, target_dir);

    let limits = ArchiveLimits::default_for(&target_name, expected_file);

    // Step 1: Pre-extraction archive header and entry validation
    validate_archive_entries(&archive_path, limits)?;

    // Step 2: Clean and prepare staging directory
    let staging_dir = target_dir.with_extension("staging");
    if staging_dir.exists() {
        eprintln!("[Supervisor] Cleaning stale staging directory {:?}", staging_dir);
        wipe_dir(&staging_dir)
            .map_err(|e| format!("Failed to remove stale staging directory {:?}: {}", staging_dir, e))?;
    }
    fs::create_dir_all(&staging_dir)
        .map_err(|e| format!("Failed to create staging directory {:?}: {}", staging_dir, e))?;

    // Step 3: Decompress into staging directory with in-flight validation
    let mut extracted_file_count: usize = 0;
    let mut extracted_bytes: u64 = 0;

    let decompress_res = sevenz_rust::decompress_file_with_extract_fn(
        &archive_path,
        &staging_dir,
        |entry, reader, dest_path| {
            validate_entry_name(entry.name())
                .map_err(|e| sevenz_rust::Error::other(e.to_string()))?;
            validate_entry_attributes(entry)
                .map_err(|e| sevenz_rust::Error::other(e.to_string()))?;

            if !dest_path.starts_with(&staging_dir) {
                return Err(sevenz_rust::Error::other(format!(
                    "Path containment violation: {:?} escapes staging dir {:?}",
                    dest_path, staging_dir
                )));
            }

            if entry.size() > limits.max_single_file_bytes {
                return Err(sevenz_rust::Error::other(format!(
                    "File {:?} size {} exceeds max single file limit {}",
                    entry.name(), entry.size(), limits.max_single_file_bytes
                )));
            }

            extracted_file_count += 1;
            if extracted_file_count > limits.max_entries {
                return Err(sevenz_rust::Error::other(format!(
                    "Archive exceeds max entry count limit {}",
                    limits.max_entries
                )));
            }

            if entry.is_directory() {
                if !dest_path.exists() {
                    fs::create_dir_all(dest_path).map_err(sevenz_rust::Error::io)?;
                }
            } else {
                if let Some(parent) = dest_path.parent() {
                    if !parent.exists() {
                        fs::create_dir_all(parent).map_err(sevenz_rust::Error::io)?;
                    }
                }
                let file = fs::File::create(dest_path)
                    .map_err(|e| sevenz_rust::Error::io_msg(e, dest_path.to_string_lossy().to_string()))?;
                let mut writer = std::io::BufWriter::new(file);
                let mut limited_reader = reader.take(limits.max_single_file_bytes + 1);
                let bytes_copied = std::io::copy(&mut limited_reader, &mut writer)
                    .map_err(sevenz_rust::Error::io)?;
                writer.flush().map_err(sevenz_rust::Error::io)?;

                if bytes_copied > limits.max_single_file_bytes {
                    return Err(sevenz_rust::Error::other(format!(
                        "File {:?} decompressed stream exceeded max single file limit of {} bytes",
                        entry.name(), limits.max_single_file_bytes
                    )));
                }

                extracted_bytes = extracted_bytes.checked_add(bytes_copied)
                    .ok_or_else(|| sevenz_rust::Error::other("Integer overflow in extracted bytes counter"))?;

                if extracted_bytes > limits.max_uncompressed_bytes {
                    return Err(sevenz_rust::Error::other(format!(
                        "Archive exceeded max uncompressed bytes limit of {} bytes during decompression",
                        limits.max_uncompressed_bytes
                    )));
                }
            }
            Ok(true)
        },
    );

    if let Err(e) = decompress_res {
        let _ = wipe_dir(&staging_dir);
        return Err(format!("Failed to decompress 7z archive {:?}: {}", archive_path, e).into());
    }

    // Step 4: Verify expected file exists inside staging directory before swap
    let staging_expected = staging_dir.join(expected_file);
    let nested_expected = staging_dir.join("dunnelens-sidecar").join(expected_file);
    let expected_len = staging_expected.metadata().map(|m| m.len())
        .or_else(|_| nested_expected.metadata().map(|m| m.len()))
        .unwrap_or(0);
    if expected_len == 0 {
        let _ = wipe_dir(&staging_dir);
        return Err(format!(
            "Decompressed archive {:?}, but expected verification file {:?} was not found or was 0 bytes in staging",
            archive_path, expected_file
        ).into());
    }

    // Step 5: Verify critical files in staging and collect manifest list
    let critical_files = collect_critical_files_in_staging(&staging_dir, expected_file);
    for check in &critical_files {
        let p1 = staging_dir.join(&check.relative_path);
        let p2 = staging_dir.join("dunnelens-sidecar").join(&check.relative_path);
        let found = if p1.exists() {
            Some(p1)
        } else if p2.exists() {
            Some(p2)
        } else {
            None
        };
        match found {
            None => {
                let _ = wipe_dir(&staging_dir);
                return Err(format!("Critical path {:?} missing in staging for archive {:?}", check.relative_path, archive_path).into());
            }
            Some(ref path) => {
                if check.is_directory {
                    if !path.is_dir() {
                        let _ = wipe_dir(&staging_dir);
                        return Err(format!("Critical path {:?} in staging is not a directory", path).into());
                    }
                } else {
                    let size = path.metadata().map(|m| m.len()).unwrap_or(0);
                    if size < check.min_size {
                        let _ = wipe_dir(&staging_dir);
                        return Err(format!("Critical file {:?} in staging is undersized ({} < min {})", path, size, check.min_size).into());
                    }
                }
            }
        }
    }

    // Step 6: Write completion manifest into staging directory
    if let Err(e) = write_manifest(&staging_dir, &archive_path, extracted_file_count, extracted_bytes, critical_files) {
        let _ = wipe_dir(&staging_dir);
        return Err(format!("Failed to write extraction manifest for {:?}: {}", archive_path, e).into());
    }

    // Step 7: Rollback-safe promotion of staging directory into target directory
    promote_staging_dir(&staging_dir, &target_dir)?;

    // Step 8: Post-swap verification
    let target_expected = target_dir.join(expected_file);
    let nested_target_expected = target_dir.join("dunnelens-sidecar").join(expected_file);
    if !target_expected.exists() && !nested_target_expected.exists() {
        return Err(format!(
            "Swapped content into {:?}, but verified file {:?} is missing",
            target_dir, expected_file
        ).into());
    }
    // Re-verify the recorded per-file hashes against the promoted runtime. A
    // mismatch right after a fresh extraction means the disk or archive is bad;
    // surface it (startup error dialog) instead of launching a corrupt runtime.
    if let Err(e) = verify_extracted_runtime(&target_dir, expected_file) {
        return Err(format!(
            "Extracted runtime {:?} failed integrity verification after re-extraction: {}",
            target_dir, e
        ).into());
    }

    // Step 9: Optional archive deletion to reclaim disk space. Only Windows
    // installs ship archives into a user-writable install dir; never delete
    // anything from a (signed, possibly read-only) Unix bundle.
    if delete_archive_on_success && cfg!(windows) {
        if let Err(e) = fs::remove_file(&archive_path) {
            eprintln!("[Supervisor] Notice: Could not remove archive {:?}: {}", archive_path, e);
        } else {
            eprintln!("[Supervisor] Removed archive {:?} to reclaim disk space", archive_path);
        }
    }

    Ok(())
}

pub fn unpack_sidecar_7z(archive_path: &Path, target_dir: &Path) -> Result<(), Box<dyn std::error::Error>> {
    unpack_managed_archive_7z(archive_path, target_dir, &sidecar_exe_name(), true)
}

fn is_root_or_empty(s: &str) -> bool {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed == "C:" || trimmed == r"C:\" || trimmed == "C:/"
        || trimmed.eq_ignore_ascii_case("c:")
        || trimmed.eq_ignore_ascii_case(r"c:\")
        || trimmed.eq_ignore_ascii_case("c:/") {
        return true;
    }
    if trimmed == "/" || trimmed == "\\" {
        return true;
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return true;
    }
    if bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/') {
        return true;
    }
    false
}

fn resolve_node_paths(install_dir: &Path) -> Option<(PathBuf, Vec<String>, PathBuf)> {
    let clean_install_dir = strip_windows_verbatim(install_dir);
    let dir_str = clean_install_dir.to_string_lossy();
    if is_root_or_empty(&dir_str) || !clean_install_dir.exists() {
        return None;
    }

    let node_bin = strip_windows_verbatim(&clean_install_dir.join("resources").join("node").join(node_exe_name()));
    let server_js = strip_windows_verbatim(&clean_install_dir.join("resources").join("backend").join("server.js"));
    let working_dir = strip_windows_verbatim(&clean_install_dir.join("resources").join("backend"));
    let server_arg = server_js.to_string_lossy().to_string();

    if !is_root_or_empty(&server_arg) && !is_root_or_empty(&node_bin.to_string_lossy()) {
        if node_bin.exists() && server_js.exists() {
            return Some((node_bin, vec![server_arg], working_dir));
        }
    }

    // Fallback: check alongside exe (install_dir without 'resources' nesting)
    let alt_node = strip_windows_verbatim(&clean_install_dir.join("node").join(node_exe_name()));
    let alt_server = strip_windows_verbatim(&clean_install_dir.join("backend").join("server.js"));
    let alt_working_dir = strip_windows_verbatim(&clean_install_dir.join("backend"));
    let alt_server_arg = alt_server.to_string_lossy().to_string();

    if !is_root_or_empty(&alt_server_arg) && !is_root_or_empty(&alt_node.to_string_lossy()) {
        if alt_node.exists() && alt_server.exists() {
            return Some((alt_node, vec![alt_server_arg], alt_working_dir));
        }
    }

    None
}

fn resolve_bundled_sidecar_exe(install_dir: &Path) -> Option<(PathBuf, Vec<String>, PathBuf)> {
    let clean_dir = strip_windows_verbatim(install_dir);
    let dir_str = clean_dir.to_string_lossy();
    if is_root_or_empty(&dir_str) || !clean_dir.exists() {
        return None;
    }

    let prebundled_res = strip_windows_verbatim(&clean_dir.join("resources").join("sidecar").join(sidecar_exe_name()));
    if !is_root_or_empty(&prebundled_res.to_string_lossy()) && prebundled_res.exists() {
        let working_dir = prebundled_res.parent().unwrap_or(&clean_dir).to_path_buf();
        return Some((prebundled_res, vec![], working_dir));
    }

    let prebundled_direct = strip_windows_verbatim(&clean_dir.join("sidecar").join(sidecar_exe_name()));
    if !is_root_or_empty(&prebundled_direct.to_string_lossy()) && prebundled_direct.exists() {
        let working_dir = prebundled_direct.parent().unwrap_or(&clean_dir).to_path_buf();
        return Some((prebundled_direct, vec![], working_dir));
    }

    None
}

#[cfg_attr(not(windows), allow(dead_code))]
fn get_candidate_sidecar_archives(install_dir: &Path) -> Vec<PathBuf> {
    let clean_dir = strip_windows_verbatim(install_dir);
    let dir_str = clean_dir.to_string_lossy();
    if is_root_or_empty(&dir_str) {
        return Vec::new();
    }
    let mut candidate_archives = Vec::new();
    candidate_archives.push(strip_windows_verbatim(&clean_dir.join("resources").join("sidecar.7z")));
    candidate_archives.push(strip_windows_verbatim(&clean_dir.join("sidecar.7z")));
    candidate_archives
}

#[cfg_attr(not(windows), allow(dead_code))]
fn get_candidate_node_archives(install_dir: &Path) -> Vec<PathBuf> {
    let clean_dir = strip_windows_verbatim(install_dir);
    let dir_str = clean_dir.to_string_lossy();
    if is_root_or_empty(&dir_str) {
        return Vec::new();
    }
    vec![
        strip_windows_verbatim(&clean_dir.join("resources").join("node.7z")),
        strip_windows_verbatim(&clean_dir.join("node.7z")),
    ]
}

#[cfg_attr(not(windows), allow(dead_code))]
fn get_candidate_backend_archives(install_dir: &Path) -> Vec<PathBuf> {
    let clean_dir = strip_windows_verbatim(install_dir);
    let dir_str = clean_dir.to_string_lossy();
    if is_root_or_empty(&dir_str) {
        return Vec::new();
    }
    vec![
        strip_windows_verbatim(&clean_dir.join("resources").join("backend.7z")),
        strip_windows_verbatim(&clean_dir.join("backend.7z")),
    ]
}

/// Directory holding bundled runtime resources: next to the exe on Windows,
/// `DunneLens.app/Contents/Resources` on macOS, the package's lib dir or the
/// AppImage mount on Linux.
fn resolve_install_dir(app: &tauri::AppHandle) -> Result<PathBuf, Box<dyn std::error::Error>> {
    let dir = strip_windows_verbatim(&app.path().resource_dir()?);
    if is_root_or_empty(&dir.to_string_lossy()) {
        return Err(format!("Resource directory resolves to root or empty: {:?}", dir).into());
    }
    Ok(dir)
}

/// Dev venv interpreter: `.venv\Scripts\python.exe` on Windows, `.venv/bin/python3` elsewhere.
#[cfg_attr(not(debug_assertions), allow(dead_code))]
fn venv_python(root: &Path) -> PathBuf {
    let venv = root.join("sidecars").join("python").join(".venv");
    if cfg!(windows) {
        venv.join("Scripts").join("python.exe")
    } else {
        venv.join("bin").join("python3")
    }
}

/// Bundled Unix binaries are copied as plain resources; the build sets 0o755.
/// Signed bundles must not be modified at runtime, so a missing exec bit is an
/// install error rather than something to chmod.
#[cfg(unix)]
fn ensure_executable(path: &Path) -> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::fs::PermissionsExt;
    let mode = fs::metadata(path)
        .map_err(|e| format!("Cannot read bundled runtime {:?}: {}", path, e))?
        .permissions()
        .mode();
    if mode & 0o111 == 0 {
        return Err(format!(
            "Bundled runtime {:?} is not executable (mode {:o}). Please reinstall DunneLens.",
            path,
            mode & 0o777
        )
        .into());
    }
    Ok(())
}

fn find_sidecar_executable(app: &tauri::AppHandle, _project_root: &Path) -> Result<(PathBuf, Vec<String>, PathBuf), Box<dyn std::error::Error>> {
    // Dev: prefer the venv interpreter running main.py, then a locally frozen sidecar.
    #[cfg(debug_assertions)]
    {
        let roots = [_project_root.to_path_buf(), _project_root.join("..")];
        for root in &roots {
            let python = strip_windows_verbatim(&venv_python(root));
            let script = strip_windows_verbatim(&root.join("sidecars").join("python").join("main.py"));
            if python.exists() && script.exists() {
                // Canonicalise the cwd only: resolving the venv's python symlink
                // would escape the venv.
                let cwd = root.canonicalize().unwrap_or_else(|_| root.clone());
                return Ok((python, vec![script.to_string_lossy().to_string()], strip_windows_verbatim(&cwd)));
            }
        }
        for root in &roots {
            let frozen = strip_windows_verbatim(&root.join("dist-sidecar").join("dunnelens-sidecar").join(sidecar_exe_name()));
            if frozen.exists() {
                let working_dir = frozen.parent().unwrap_or(root).to_path_buf();
                return Ok((frozen, vec![], working_dir));
            }
        }
    }

    let install_dir = resolve_install_dir(app)?;
    eprintln!("[Supervisor] Resource directory for sidecar: {:?}", install_dir);

    #[cfg(windows)]
    {
        find_extracted_sidecar(&install_dir, _project_root)
    }
    #[cfg(not(windows))]
    {
        // macOS / Linux ship the PyInstaller onedir as a plain resource.
        let (bin, args, cwd) = resolve_bundled_sidecar_exe(&install_dir).ok_or_else(|| {
            format!(
                "Failed to locate DunneLens sidecar executable under {:?}",
                install_dir.join("sidecar").join(sidecar_exe_name())
            )
        })?;
        ensure_executable(&bin)?;
        Ok((bin, args, cwd))
    }
}

/// Windows: the sidecar ships as `sidecar.7z` (NSIS 2 GB limit) and is
/// extracted into the app data dir, then hash-verified on every launch.
#[cfg(windows)]
fn find_extracted_sidecar(install_dir: &Path, _project_root: &Path) -> Result<(PathBuf, Vec<String>, PathBuf), Box<dyn std::error::Error>> {
    let sidecar_exe = sidecar_exe_name();
    let app_data = strip_windows_verbatim(&get_app_data_dir());
    let local_sidecar_dir = strip_windows_verbatim(&app_data.join("sidecar"));
    let local_sidecar_exe = strip_windows_verbatim(&local_sidecar_dir.join(&sidecar_exe));
    let nested_local_exe = strip_windows_verbatim(&local_sidecar_dir.join("dunnelens-sidecar").join(&sidecar_exe));

    #[allow(unused_mut)]
    let mut candidate_archives = get_candidate_sidecar_archives(install_dir);
    #[cfg(debug_assertions)]
    {
        candidate_archives.push(strip_windows_verbatim(&_project_root.join("resources").join("sidecar.7z")));
        candidate_archives.push(strip_windows_verbatim(&_project_root.join("..").join("resources").join("sidecar.7z")));
    }

    for archive_path in &candidate_archives {
        if archive_path.exists() {
            unpack_sidecar_7z(archive_path, &local_sidecar_dir)?;
            if local_sidecar_exe.exists() {
                return Ok((local_sidecar_exe, vec![], local_sidecar_dir));
            }
            if nested_local_exe.exists() {
                let nested_dir = strip_windows_verbatim(&local_sidecar_dir.join("dunnelens-sidecar"));
                return Ok((nested_local_exe, vec![], nested_dir));
            }
            return Err(format!(
                "Unpacked sidecar archive {:?} into {:?}, but executable {:?} was not found",
                archive_path, local_sidecar_dir, local_sidecar_exe
            ).into());
        }
    }

    if local_sidecar_exe.exists() || nested_local_exe.exists() {
        // The archive is deleted after a successful extraction, so this is the
        // normal path from the second launch on. Verify the recorded hashes
        // before launching; with no archive left there is nothing to re-extract.
        if let Err(e) = verify_extracted_runtime(&local_sidecar_dir, &sidecar_exe) {
            return Err(format!(
                "Extracted sidecar runtime {:?} failed integrity verification ({}) and its archive is no longer available to re-extract. Please reinstall DunneLens.",
                local_sidecar_dir, e
            ).into());
        }
    }
    if local_sidecar_exe.exists() {
        return Ok((local_sidecar_exe, vec![], local_sidecar_dir));
    }
    if nested_local_exe.exists() {
        let nested_dir = strip_windows_verbatim(&local_sidecar_dir.join("dunnelens-sidecar"));
        return Ok((nested_local_exe, vec![], nested_dir));
    }

    // Pre-extracted sidecar shipped next to the exe.
    if let Some(paths) = resolve_bundled_sidecar_exe(install_dir) {
        return Ok(paths);
    }

    let checked_archive = install_dir.join("resources").join("sidecar.7z");
    let checked_prebundled = install_dir.join("resources").join("sidecar").join(&sidecar_exe);

    Err(format!(
        "Failed to locate DunneLens sidecar executable. Checked local directory ({:?}), archive ({:?}), and pre-bundled executable ({:?})",
        local_sidecar_exe, checked_archive, checked_prebundled
    ).into())
}

fn find_node_executable(app: &tauri::AppHandle, _project_root: &Path) -> Result<(PathBuf, Vec<String>, PathBuf), Box<dyn std::error::Error>> {
    // Dev: project backend with Node from NODE_BIN or PATH.
    #[cfg(debug_assertions)]
    {
        let candidate_server = strip_windows_verbatim(&_project_root.join("backend").join("server.js"));
        let parent_server = strip_windows_verbatim(&_project_root.join("..").join("backend").join("server.js"));

        let (server_js, working_dir) = if candidate_server.exists() {
            (candidate_server, strip_windows_verbatim(_project_root))
        } else if parent_server.exists() {
            let parent_root = _project_root.join("..").canonicalize().unwrap_or_else(|_| _project_root.join(".."));
            (parent_server, strip_windows_verbatim(&parent_root))
        } else {
            (candidate_server, strip_windows_verbatim(_project_root))
        };

        // Dev override: NODE_BIN may point at a specific Node binary (e.g. an nvm install).
        if let Some(node_bin) = std::env::var_os("NODE_BIN").map(PathBuf::from) {
            if node_bin.exists() && server_js.exists() {
                return Ok((strip_windows_verbatim(&node_bin), vec![server_js.to_string_lossy().to_string()], working_dir));
            }
        }
        if server_js.exists() {
            return Ok(("node".into(), vec![server_js.to_string_lossy().to_string()], working_dir));
        }
    }

    let install_dir = resolve_install_dir(app)?;
    eprintln!("[Supervisor] Resource directory for Node: {:?}", install_dir);

    #[cfg(windows)]
    {
        find_extracted_node(&install_dir, _project_root)
    }
    #[cfg(not(windows))]
    {
        // macOS / Linux ship node and the pruned backend as plain resources.
        let (bin, args, cwd) = resolve_node_paths(&install_dir).ok_or_else(|| {
            format!(
                "Could not find bundled Node.js ({:?}) and backend ({:?})",
                install_dir.join("node").join(node_exe_name()),
                install_dir.join("backend").join("server.js")
            )
        })?;
        ensure_executable(&bin)?;
        Ok((bin, args, cwd))
    }
}

/// Windows: Node and the backend ship as `node.7z` / `backend.7z` and are
/// extracted into the app data dir, then hash-verified on every launch.
#[cfg(windows)]
fn find_extracted_node(install_dir: &Path, _project_root: &Path) -> Result<(PathBuf, Vec<String>, PathBuf), Box<dyn std::error::Error>> {
    let node_exe = node_exe_name();
    let app_data = strip_windows_verbatim(&get_app_data_dir());
    let local_node_dir = strip_windows_verbatim(&app_data.join("node"));
    let local_node_bin = strip_windows_verbatim(&local_node_dir.join(&node_exe));
    let local_backend_dir = strip_windows_verbatim(&app_data.join("backend"));
    let local_server_js = strip_windows_verbatim(&local_backend_dir.join("server.js"));

    #[allow(unused_mut)]
    let mut candidate_node_archives = get_candidate_node_archives(install_dir);
    #[allow(unused_mut)]
    let mut candidate_backend_archives = get_candidate_backend_archives(install_dir);
    #[cfg(debug_assertions)]
    {
        candidate_node_archives.push(strip_windows_verbatim(&_project_root.join("resources").join("node.7z")));
        candidate_node_archives.push(strip_windows_verbatim(&_project_root.join("..").join("resources").join("node.7z")));
        candidate_backend_archives.push(strip_windows_verbatim(&_project_root.join("resources").join("backend.7z")));
        candidate_backend_archives.push(strip_windows_verbatim(&_project_root.join("..").join("resources").join("backend.7z")));
    }

    // unpack_managed_archive_7z verifies (and if needed re-extracts) the runtime.
    let mut node_verified = false;
    for archive in &candidate_node_archives {
        if archive.exists() {
            unpack_managed_archive_7z(archive, &local_node_dir, &node_exe, false)?;
            node_verified = true;
            break;
        }
    }

    let mut backend_verified = false;
    for archive in &candidate_backend_archives {
        if archive.exists() {
            unpack_managed_archive_7z(archive, &local_backend_dir, "server.js", false)?;
            backend_verified = true;
            break;
        }
    }

    if local_node_bin.exists() && local_server_js.exists() {
        // No archive to verify against (e.g. removed after install): check the
        // recorded hashes before launching.
        if !node_verified {
            verify_extracted_runtime(&local_node_dir, &node_exe).map_err(|e| format!(
                "Extracted Node runtime {:?} failed integrity verification ({}) and no node.7z is available to re-extract. Please reinstall DunneLens.",
                local_node_dir, e
            ))?;
        }
        if !backend_verified {
            verify_extracted_runtime(&local_backend_dir, "server.js").map_err(|e| format!(
                "Extracted backend {:?} failed integrity verification ({}) and no backend.7z is available to re-extract. Please reinstall DunneLens.",
                local_backend_dir, e
            ))?;
        }
        return Ok((local_node_bin, vec![local_server_js.to_string_lossy().to_string()], local_backend_dir));
    }

    if let Some(paths) = resolve_node_paths(install_dir) {
        return Ok(paths);
    }

    Err(format!(
        "Could not find or unpack Node.js and backend/server.js. Checked: local_node={:?}, local_server={:?}, install_dir={:?}",
        local_node_bin, local_server_js, install_dir
    ).into())
}

/// Returns true when it consumed the line (the line is then not logged).
type LineHook = Box<dyn Fn(&str) -> bool + Send>;

fn stream_output(
    prefix: &'static str,
    stream: impl std::io::Read + Send + 'static,
    log_file: PathBuf,
    expected_service: &'static str,
    port_sender: Option<Sender<u16>>,
    line_hook: Option<LineHook>,
) {
    thread::spawn(move || {
        let reader = BufReader::new(stream);
        let regex = Regex::new(r"^__DUNNELENS_BOOT__\s+([a-zA-Z0-9_\-]+)\s+port=(\d+)\s*$").unwrap();
        let mut sender = port_sender;

        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_file)
            .ok();

        for line in reader.lines() {
            if let Ok(line) = line {
                if let Some(hook) = line_hook.as_ref() {
                    if hook(&line) {
                        continue;
                    }
                }
                let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
                let log_entry = format!("[{}] [{}] {}\n", ts, prefix, line);

                if let Some(ref mut f) = file {
                    let _ = f.write_all(log_entry.as_bytes());
                    let _ = f.flush();
                }

                // Dev echo. Never eprintln!: it panics when stderr is gone (a restarted dev app
                // outlives `tauri dev`), which would end this reader and look like a child crash.
                #[cfg(debug_assertions)]
                let _ = writeln!(std::io::stderr(), "[{}] {}", prefix, line);

                // Check for sentinel line
                if let Some(s) = sender.take() {
                    let trimmed = line.trim();
                    if let Some(caps) = regex.captures(trimmed) {
                        let service = caps.get(1).map_or("", |m| m.as_str());
                        let port_str = caps.get(2).map_or("", |m| m.as_str());
                        if service == expected_service {
                            if let Ok(port) = port_str.parse::<u16>() {
                                let _ = s.send(port);
                            } else {
                                sender = Some(s);
                            }
                        } else {
                            sender = Some(s);
                        }
                    } else {
                        sender = Some(s);
                    }
                }
            }
        }
    });
}

// --- OS keychain bridge for the Node backend ---
//
// Node asks for keychain operations by writing one line to its stdout:
//   __DUNNELENS_KEYCHAIN__ {"id":1,"op":"get","account":"openrouter.apiKey"}
// and reads the JSON reply (one line) from its stdin. Only this supervised
// child holds those pipes, so no other process can use the bridge. Request
// lines are consumed here and never logged (a `set` carries the secret).

pub const KEYCHAIN_SENTINEL: &str = "__DUNNELENS_KEYCHAIN__";
/// Env var telling Node the bridge is available on its stdio.
pub const KEYCHAIN_ENV: &str = "DUNNELENS_KEYCHAIN";
pub const KEYCHAIN_SERVICE: &str = APP_IDENTIFIER;
/// The only keychain entries the backend may touch.
pub const KEYCHAIN_ACCOUNTS: &[&str] = &["openrouter.apiKey", "local.apiKey", "turnstile.token"];
const MAX_SECRET_BYTES: usize = 8 * 1024;

pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, value: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// The platform keychain via the `keyring` crate.
pub struct OsKeychain;

impl SecretStore for OsKeychain {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, account).map_err(|e| e.to_string())?;
        match entry.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, account).map_err(|e| e.to_string())?;
        entry.set_password(value).map_err(|e| e.to_string())
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, account).map_err(|e| e.to_string())?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

#[derive(Deserialize)]
struct KeychainRequest {
    id: u64,
    op: String,
    #[serde(default)]
    account: String,
    #[serde(default)]
    value: Option<String>,
}

/// Handles one request payload (the text after the sentinel) and returns the
/// one-line JSON reply. Never echoes the secret except as the `get` result.
pub fn handle_keychain_request(payload: &str, store: &dyn SecretStore) -> String {
    let err = |id: u64, code: &str, message: &str| {
        serde_json::json!({ "id": id, "ok": false, "code": code, "error": message }).to_string()
    };
    let req: KeychainRequest = match serde_json::from_str(payload.trim()) {
        Ok(r) => r,
        Err(_) => return err(0, "BAD_REQUEST", "malformed keychain request"),
    };
    if req.op == "ping" {
        return serde_json::json!({ "id": req.id, "ok": true }).to_string();
    }
    if !KEYCHAIN_ACCOUNTS.contains(&req.account.as_str()) {
        return err(req.id, "ACCOUNT_NOT_ALLOWED", "keychain account not allowed");
    }
    let result = match req.op.as_str() {
        "get" => store.get(&req.account).map(|v| serde_json::json!({ "id": req.id, "ok": true, "value": v })),
        "set" => match req.value.as_deref() {
            Some(v) if !v.is_empty() && v.len() <= MAX_SECRET_BYTES => {
                store.set(&req.account, v).map(|_| serde_json::json!({ "id": req.id, "ok": true }))
            }
            _ => return err(req.id, "BAD_REQUEST", "set needs a non-empty value of at most 8 KiB"),
        },
        "delete" => store.delete(&req.account).map(|_| serde_json::json!({ "id": req.id, "ok": true })),
        _ => return err(req.id, "BAD_REQUEST", "unknown keychain op"),
    };
    match result {
        Ok(v) => v.to_string(),
        Err(e) => err(req.id, "UNAVAILABLE", &format!("OS keychain error: {}", e)),
    }
}

/// Builds the stdout line hook for the Node child: consumes keychain request
/// lines (answering on Node's stdin from a worker thread, since an OS
/// keychain prompt can block) and lets every other line through to the log.
fn keychain_line_hook(stdin: std::process::ChildStdin, app: tauri::AppHandle) -> LineHook {
    let stdin = std::sync::Arc::new(Mutex::new(stdin));
    let store: std::sync::Arc<dyn SecretStore> = std::sync::Arc::new(OsKeychain);
    Box::new(move |line: &str| {
        // Shell requests (the model folder, restart: model_folder.rs) share the channel.
        if let Some(payload) = line.trim_start().strip_prefix(crate::model_folder::SHELL_SENTINEL) {
            let payload = payload.to_string();
            let stdin = std::sync::Arc::clone(&stdin);
            let app = app.clone();
            thread::spawn(move || {
                let reply = crate::model_folder::handle_request(&app, &payload);
                let mut guard = stdin.lock().unwrap_or_else(|e| e.into_inner());
                let _ = writeln!(guard, "{}", reply);
                let _ = guard.flush();
            });
            return true;
        }
        let Some(payload) = line.trim_start().strip_prefix(KEYCHAIN_SENTINEL) else {
            return false;
        };
        let payload = payload.to_string();
        let stdin = std::sync::Arc::clone(&stdin);
        let store = std::sync::Arc::clone(&store);
        thread::spawn(move || {
            let reply = handle_keychain_request(&payload, store.as_ref());
            let mut guard = stdin.lock().unwrap_or_else(|e| e.into_inner());
            let _ = writeln!(guard, "{}", reply);
            let _ = guard.flush();
        });
        true
    })
}

/// Paths both children receive explicitly in dev and release, so neither has to
/// guess a per-OS default.
pub struct ChildDirs {
    pub data_dir: PathBuf,
    pub storage_dir: PathBuf,
    pub db_path: PathBuf,
    pub settings_file: PathBuf,
    pub model_dir: PathBuf,
}

impl ChildDirs {
    pub fn for_data_dir(data_dir: &Path) -> Self {
        Self::with_model_override(data_dir, None)
    }

    /// `model_dir` overrides `<data_dir>/models`, e.g. to keep the multi-GB
    /// model downloads on an external disk (`$DUNNELENS_MODEL_DIR`).
    pub fn with_model_override(data_dir: &Path, model_dir: Option<PathBuf>) -> Self {
        let data_dir = strip_windows_verbatim(data_dir);
        Self {
            storage_dir: data_dir.clone(),
            db_path: data_dir.join("data.db"),
            settings_file: data_dir.join("settings.json"),
            model_dir: model_dir.unwrap_or_else(|| data_dir.join("models")),
            data_dir,
        }
    }

    pub fn env_pairs(&self) -> Vec<(&'static str, &Path)> {
        vec![
            ("DUNNELENS_DATA_DIR", self.data_dir.as_path()),
            ("STORAGE_DIR", self.storage_dir.as_path()),
            ("DB_PATH", self.db_path.as_path()),
            ("SETTINGS_FILE_PATH", self.settings_file.as_path()),
            ("DUNNELENS_MODEL_DIR", self.model_dir.as_path()),
        ]
    }

    fn apply(&self, cmd: &mut Command) {
        for (key, value) in self.env_pairs() {
            cmd.env(key, value);
        }
    }
}

/// Boot stages the splash lists (frontend/public/splashscreen.js). Fixed ids and states only, so the
/// script passed to `eval` never carries outside text.
const SPLASH_STAGES: [&str; 4] = ["prepare", "engine", "library", "open"];
const SPLASH_STATES: [&str; 4] = ["waiting", "active", "done", "error"];

/// The latest state of each splash stage, replayed when the splash page (re)loads.
#[derive(Default)]
struct SplashState(Mutex<Vec<(&'static str, &'static str)>>);

fn splash_script(stage: &str, state: &str) -> String {
    format!("window.__dlSplash&&window.__dlSplash.set('{}','{}');", stage, state)
}

/// Records a boot stage and shows it on the splash, if the splash is still open.
fn splash_stage(app: &tauri::AppHandle, stage: &'static str, state: &'static str) {
    debug_assert!(SPLASH_STAGES.contains(&stage) && SPLASH_STATES.contains(&state));
    if let Some(s) = app.try_state::<SplashState>() {
        if let Ok(mut v) = s.0.lock() {
            v.retain(|(k, _)| *k != stage);
            v.push((stage, state));
        }
    }
    if let Some(w) = app.get_webview_window("splashscreen") {
        let _ = w.eval(&splash_script(stage, state));
    }
}

/// Marks whichever stage was in progress as failed (before the error dialog appears).
fn splash_fail(app: &tauri::AppHandle) {
    let active = app.try_state::<SplashState>().and_then(|s| {
        s.0.lock().ok().and_then(|v| v.iter().rev().find(|(_, st)| *st == "active").map(|(k, _)| *k))
    });
    if let Some(stage) = active {
        splash_stage(app, stage, "error");
    }
}

/// Every recorded stage as one script, for a splash page that finished loading late.
fn splash_replay_script(app: &tauri::AppHandle) -> String {
    app.try_state::<SplashState>()
        .and_then(|s| s.0.lock().ok().map(|v| v.iter().map(|(k, st)| splash_script(k, st)).collect::<String>()))
        .unwrap_or_default()
}

/// Waits for a child's `__DUNNELENS_BOOT__` sentinel, failing fast if it exits.
fn await_boot_port(
    rx: &std::sync::mpsc::Receiver<u16>,
    child: &mut Child,
    label: &str,
    log_path: &Path,
    timeout: Duration,
) -> Result<u16, Box<dyn std::error::Error>> {
    let start = Instant::now();
    loop {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(port) => return Ok(port),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(Some(status)) = child.try_wait() {
                    return Err(format!("{} exited prematurely with {}. Check {:?} for details.", label, status, log_path).into());
                }
                if start.elapsed() >= timeout {
                    return Err(format!(
                        "Timeout ({}s) waiting for {} boot handshake sentinel. Check {:?} for details.",
                        timeout.as_secs(), label, log_path
                    ).into());
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                let status_msg = match child.try_wait() {
                    Ok(Some(status)) => format!("exited with {}", status),
                    _ => "stdout/stderr stream closed unexpectedly".into(),
                };
                return Err(format!("{} stream disconnected ({}). Check {:?} for details.", label, status_msg, log_path).into());
            }
        }
    }
}

fn setup_supervisor(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let app_dir = strip_windows_verbatim(&get_app_data_dir());
    let logs_dir = strip_windows_verbatim(&app_dir.join("logs"));
    // The model folder: $DUNNELENS_MODEL_DIR, else the user's choice, else <data dir>/models
    // (model_folder.rs). A chosen folder that is not there is never created: ask first.
    let env_models = env_dir_override("DUNNELENS_MODEL_DIR", std::env::var_os("DUNNELENS_MODEL_DIR"));
    let (model_dir, model_source) = match crate::model_folder::resolve(&app_dir, env_models, crate::model_folder::open_saved) {
        crate::model_folder::Resolved::Ready { dir, source } => (dir, source),
        crate::model_folder::Resolved::Missing { path } => {
            if let Some(splash) = app.get_webview_window("splashscreen") {
                let _ = splash.set_always_on_top(false); // never above the dialog
            }
            let crate::model_folder::MissingChoice::Use(dir, source) = crate::model_folder::ask_when_missing(app, &app_dir, &path);
            (dir, source)
        }
    };
    let dirs = ChildDirs::with_model_override(&app_dir, Some(model_dir));
    if model_source == crate::model_folder::Source::Default {
        fs::create_dir_all(&dirs.model_dir)
            .map_err(|e| format!("Cannot create model directory {:?}: {}", dirs.model_dir, e))?;
    }
    crate::model_folder::set_active(&app_dir, &dirs.model_dir, model_source);
    let boot_timeout = CHILD_BOOT_TIMEOUT;

    // 1. Clean stale processes from previous crashes
    cleanup_stale_pids(&app_dir);

    // Per-launch auth token shared with both children and the webview.
    // Never log it: it only travels via child env vars and the webview script.
    let launch_token = generate_launch_token()?;

    // 2. Setup log paths and rotation
    let sidecar_log = strip_windows_verbatim(&logs_dir.join("sidecar.log"));
    rotate_log_if_needed(&sidecar_log);
    let node_log = strip_windows_verbatim(&logs_dir.join("node.log"));
    rotate_log_if_needed(&node_log);

    #[cfg(debug_assertions)]
    let project_root = strip_windows_verbatim(&find_project_root());
    #[cfg(not(debug_assertions))]
    let project_root = PathBuf::new();

    // Anything spawned below is stopped again if a later step fails.
    let forget_in = app.clone();
    let mut spawned = StartupChildren(
        Vec::new(),
        Box::new(move |pids| {
            if let Some(startup) = forget_in.try_state::<StartupPids>() {
                startup.forget(pids);
            }
        }),
    );

    // 3. Spawn Python sidecar (on Windows, finding it may first extract the bundled runtime)
    splash_stage(app, "prepare", "active");
    let (sidecar_bin, mut sidecar_args, sidecar_cwd) = find_sidecar_executable(app, &project_root)?;
    let sidecar_bin = strip_windows_verbatim(&sidecar_bin);
    let sidecar_cwd = strip_windows_verbatim(&sidecar_cwd);
    sidecar_args.extend(["--port".into(), "0".into()]);

    let mut sidecar_cmd = Command::new(&sidecar_bin);
    sidecar_cmd.args(&sidecar_args);
    sidecar_cmd.current_dir(&sidecar_cwd);
    dirs.apply(&mut sidecar_cmd);
    sidecar_cmd.env("PYTHONUNBUFFERED", "1");
    sidecar_cmd.env(LAUNCH_TOKEN_ENV, launch_token.as_str());
    sidecar_cmd.stdout(Stdio::piped());
    sidecar_cmd.stderr(Stdio::piped());
    configure_child_command(&mut sidecar_cmd);

    let (node_bin, mut node_args, node_cwd) = find_node_executable(app, &project_root)?;
    splash_stage(app, "prepare", "done");
    splash_stage(app, "engine", "active");
    let mut sidecar_child = sidecar_cmd.spawn()
        .map_err(|e| format!("Failed to spawn Python sidecar ({:?}): {}", sidecar_bin, e))?;
    let sidecar_pid = sidecar_child.id();

    let (sidecar_port_tx, sidecar_port_rx) = channel();
    let sidecar_stdout = sidecar_child.stdout.take().ok_or("Failed to capture sidecar stdout")?;
    let sidecar_stderr = sidecar_child.stderr.take().ok_or("Failed to capture sidecar stderr")?;
    stream_output("sidecar", sidecar_stdout, sidecar_log.clone(), "python-sidecar", Some(sidecar_port_tx), None);
    stream_output("sidecar:err", sidecar_stderr, sidecar_log.clone(), "python-sidecar", None, None);
    spawned.0.push(sidecar_child);
    register_startup_child(app, sidecar_pid)?;

    let sidecar_port = await_boot_port(&sidecar_port_rx, &mut spawned.0[0], "Python sidecar", &sidecar_log, boot_timeout)?;
    splash_stage(app, "engine", "done");

    // 4. Spawn Node backend with DUNNELENS_SIDECAR_PORT
    splash_stage(app, "library", "active");
    let node_bin = strip_windows_verbatim(&node_bin);
    let node_cwd = strip_windows_verbatim(&node_cwd);

    if node_args.is_empty() {
        return Err("Node script arguments are empty before extending flags".into());
    }
    // Clean Windows verbatim prefix from script argument
    node_args[0] = strip_windows_verbatim(Path::new(&node_args[0])).to_string_lossy().to_string();
    if is_root_or_empty(&node_args[0]) {
        return Err(format!("Node script argument resolves to root or empty: {:?}", node_args[0]).into());
    }
    node_args.extend(["--port".into(), "0".into()]);

    let mut node_cmd = Command::new(&node_bin);
    node_cmd.args(&node_args);
    node_cmd.current_dir(&node_cwd);
    node_cmd.env("DUNNELENS_SIDECAR_PORT", sidecar_port.to_string());
    node_cmd.env("PYTHON_SIDECAR_URL", format!("http://127.0.0.1:{}", sidecar_port));
    dirs.apply(&mut node_cmd);
    node_cmd.env(LAUNCH_TOKEN_ENV, launch_token.as_str());
    node_cmd.env(KEYCHAIN_ENV, "pipe");
    node_cmd.stdin(Stdio::piped());
    node_cmd.stdout(Stdio::piped());
    node_cmd.stderr(Stdio::piped());
    configure_child_command(&mut node_cmd);

    eprintln!("[Supervisor] About to spawn Node: {:?} {:?} in {:?}", node_bin, node_args, node_cwd);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&node_log) {
        let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
        let _ = writeln!(f, "[{}] [supervisor] Spawning node: {:?} {:?} in {:?}", ts, node_bin, node_args, node_cwd);
        let _ = f.flush();
    }

    let mut node_child = node_cmd.spawn()
        .map_err(|e| format!("Failed to spawn Node backend ({:?}): {}", node_bin, e))?;
    let node_pid = node_child.id();

    let (node_port_tx, node_port_rx) = channel();
    let node_stdout = node_child.stdout.take().ok_or("Failed to capture node stdout")?;
    let node_stderr = node_child.stderr.take().ok_or("Failed to capture node stderr")?;
    let node_stdin = node_child.stdin.take().ok_or("Failed to capture node stdin")?;
    stream_output("node", node_stdout, node_log.clone(), "node-backend", Some(node_port_tx), Some(keychain_line_hook(node_stdin, app.clone())));
    stream_output("node:err", node_stderr, node_log.clone(), "node-backend", None, None);
    spawned.0.push(node_child);
    register_startup_child(app, node_pid)?;

    let node_port = await_boot_port(&node_port_rx, &mut spawned.0[1], "Node backend", &node_log, boot_timeout)?;
    splash_stage(app, "library", "done");
    splash_stage(app, "open", "active");

    // 5. Write atomic PID record
    write_atomic_pids(&app_dir, sidecar_pid, node_pid);

    // Startup succeeded: hand the children to the process manager, unless the app is
    // quitting (then `spawned` stops them as it drops).
    {
        let startup = app.try_state::<StartupPids>();
        let mut st = startup.as_ref().map(|s| s.lock());
        if st.as_ref().is_some_and(|st| st.quitting) {
            return Err(STARTUP_QUIT.into());
        }
        let mut children = spawned.into_inner().into_iter();
        let sidecar_child = children.next();
        let node_child = children.next();
        app.manage(ProcessManager {
            sidecar: Mutex::new(sidecar_child),
            node: Mutex::new(node_child),
            app_dir,
            stopped: AtomicBool::new(false),
        });
        if let Some(st) = st.as_mut() {
            st.pids.clear();
        }
    }

    // 6. Publish dynamic ports + token to the (still hidden) main window
    app.manage(DynamicPorts {
        node_port,
        sidecar_port,
    });

    let look = app.try_state::<WindowLook>().map(|l| *l).unwrap_or(WindowLook { platform: shell_platform(), vibrancy: false });
    let init_script = build_bootstrap_script(node_port, sidecar_port, launch_token.as_str(), look)?;
    app.manage(launch_token);

    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(&init_script);
    }

    Ok(())
}

/// A second launch focuses the running instance instead of starting new children.
fn focus_running_instance(app: &tauri::AppHandle) {
    // Until the supervisor is ready the main window stays hidden; surface the splash.
    let label = if app.try_state::<DynamicPorts>().is_some() { "main" } else { "splashscreen" };
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Records a child spawned during startup (see `StartupPids`).
fn register_startup_child(app: &tauri::AppHandle, pid: u32) -> Result<(), String> {
    match app.try_state::<StartupPids>() {
        Some(startup) => startup.register(pid),
        None => Ok(()),
    }
}

fn shutdown_children(app: &tauri::AppHandle) {
    // Children still starting are not in the ProcessManager yet: stop them by PID.
    if let Some(startup) = app.try_state::<StartupPids>() {
        for pid in startup.begin_quit() {
            kill_pid(pid);
        }
    }
    if let Some(pm) = app.try_state::<ProcessManager>() {
        pm.shutdown();
    }
}

/// Downloads the main window may start: only a `.dunnelens` bundle the page built itself
/// (a `blob:` URL from "Send to tablet or phone"). Every other download is refused, so a
/// page can never write arbitrary files into the user's Downloads folder.
fn download_allowed(url: &str, destination: &Path) -> bool {
    url.starts_with("blob:")
        && destination
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("dunnelens"))
}

/// Script that tells the page how a download ended (`lib/bundles.ts` waits for it).
fn download_event_script(url: &str, name: Option<&str>, ok: bool) -> String {
    let detail = serde_json::json!({ "url": url, "name": name, "ok": ok });
    format!("window.dispatchEvent(new CustomEvent('dunnelens:download', {{ detail: {detail} }}));")
}

/// Shows saved files in Finder (all selected) or Explorer and the Linux file manager (the
/// first one), so they are ready for AirDrop or a cable.
fn reveal_in_file_manager(paths: &[PathBuf]) {
    let Some(path) = paths.first() else {
        return;
    };
    // NSWorkspace rather than `open -R`: a sandboxed (Mac App Store) app may not launch
    // /usr/bin/open, and one code path serves both builds.
    #[cfg(target_os = "macos")]
    let result: std::io::Result<()> = {
        use objc2_app_kit::NSWorkspace;
        use objc2_foundation::{NSArray, NSString, NSURL};
        let urls: Vec<_> = paths
            .iter()
            .filter_map(|p| p.to_str())
            .map(|p| NSURL::fileURLWithPath(&NSString::from_str(p)))
            .collect();
        if urls.is_empty() {
            Err(std::io::Error::other("path is not valid UTF-8"))
        } else {
            NSWorkspace::sharedWorkspace().activateFileViewerSelectingURLs(&NSArray::from_retained_slice(&urls));
            Ok(())
        }
    };
    #[cfg(windows)]
    let result = {
        let mut arg = std::ffi::OsString::from("/select,");
        arg.push(path);
        Command::new("explorer").arg(arg).spawn()
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = Command::new("xdg-open").arg(path.parent().unwrap_or(path)).spawn();
    #[cfg(target_os = "macos")]
    let _ = path;
    if let Err(e) = result {
        eprintln!("[Supervisor] Could not show the saved file: {e}");
    }
}

/// How long the shell waits after a bundle finishes saving for more to follow. "Send to tablet
/// or phone" for several books starts all their downloads together, so they finish within
/// moments of each other and are offered in one picker; a single book waits only this long.
const SAVE_BATCH_QUIET: Duration = Duration::from_millis(1500);

/// Saved bundles waiting to be offered together. Each save restarts the quiet period: only the
/// timer started by the latest save (same generation) may take the batch.
#[derive(Debug, Default)]
struct SaveBatch {
    paths: Vec<PathBuf>,
    generation: u64,
}

impl SaveBatch {
    /// Adds a saved file and returns the generation its timer must present.
    fn add(&mut self, path: PathBuf) -> u64 {
        self.paths.push(path);
        self.generation += 1;
        self.generation
    }

    /// The whole batch, if no file was saved since the timer for `generation` started.
    fn take_if_quiet(&mut self, generation: u64) -> Option<Vec<PathBuf>> {
        if generation != self.generation || self.paths.is_empty() {
            return None;
        }
        Some(std::mem::take(&mut self.paths))
    }
}

/// Queues a saved bundle and offers the batch once no other save has finished for
/// `SAVE_BATCH_QUIET`.
fn offer_saved_file(webview: &tauri::Webview, path: PathBuf) {
    static BATCH: OnceLock<Mutex<SaveBatch>> = OnceLock::new();
    let batch = BATCH.get_or_init(Default::default);
    let Ok(generation) = batch.lock().map(|mut b| b.add(path.clone())) else {
        offer_saved_files(webview, vec![path]);
        return;
    };
    let wv = webview.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SAVE_BATCH_QUIET);
        if let Some(paths) = batch.lock().ok().and_then(|mut b| b.take_if_quiet(generation)) {
            offer_saved_files(&wv, paths);
        }
    });
}

/// Hands saved bundles to the user. On macOS that is the system share picker (AirDrop to the
/// iPad or iPhone is one click, for all of them at once), shown where the pointer is, which is
/// on the button just pressed. Elsewhere, or if the window cannot be found, the files are shown
/// in the file manager.
fn offer_saved_files(webview: &tauri::Webview, paths: Vec<PathBuf>) {
    #[cfg(target_os = "macos")]
    {
        let wv = webview.clone();
        let ps = paths.clone();
        let queued = webview.run_on_main_thread(move || {
            if !show_share_picker(&wv, &ps) {
                reveal_in_file_manager(&ps);
            }
        });
        if queued.is_ok() {
            return;
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = webview;
    reveal_in_file_manager(&paths);
}

// The open share picker. AppKit does not promise to keep it alive while it is on screen,
// so the shell holds it until the next one replaces it.
#[cfg(target_os = "macos")]
thread_local! {
    static SHARE_PICKER: std::cell::RefCell<Option<objc2::rc::Retained<objc2_app_kit::NSSharingServicePicker>>> =
        const { std::cell::RefCell::new(None) };
}

/// Shows NSSharingServicePicker for the files under the pointer. Main thread only.
/// Returns false if it could not (no window, no content view, no path in UTF-8).
#[cfg(target_os = "macos")]
fn show_share_picker(webview: &tauri::Webview, paths: &[PathBuf]) -> bool {
    use objc2::rc::Retained;
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSSharingServicePicker, NSView};
    use objc2_foundation::{NSArray, NSRect, NSRectEdge, NSSize, NSString, NSURL};

    if MainThreadMarker::new().is_none() {
        return false;
    }
    let names: Vec<&str> = paths.iter().filter_map(|p| p.to_str()).collect();
    let (false, Ok(view_ptr)) = (names.is_empty(), webview.window().ns_view()) else {
        return false;
    };
    // SAFETY: Tauri returns the window's live content view, and this runs on the main thread.
    let Some(view) = (unsafe { (view_ptr as *mut NSView).as_ref() }) else {
        return false;
    };
    let Some(window) = view.window() else {
        return false;
    };
    let at = view.convertPoint_fromView(window.mouseLocationOutsideOfEventStream(), None);
    // The picker takes an untyped NSArray: NSURL -> NSObject -> AnyObject.
    let items: Vec<_> = names
        .iter()
        .map(|p| Retained::into_super(Retained::into_super(NSURL::fileURLWithPath(&NSString::from_str(p)))))
        .collect();
    let items = NSArray::from_retained_slice(&items);
    // SAFETY: the items are NSURLs, which the picker accepts.
    let picker = unsafe { NSSharingServicePicker::initWithItems(NSSharingServicePicker::alloc(), &items) };
    picker.showRelativeToRect_ofView_preferredEdge(NSRect::new(at, NSSize::new(1.0, 1.0)), view, NSRectEdge::MinY);
    SHARE_PICKER.with(|slot| *slot.borrow_mut() = Some(picker));
    true
}

/// WebKit cancels every download unless the webview has a handler (wry 0.57,
/// `navigation_policy`), so without this "Send to tablet or phone" saved nothing on macOS.
/// The file lands in Downloads (wry picks the name and never overwrites), then is offered
/// together with any others saved at the same time (`offer_saved_file`).
fn handle_download(webview: tauri::Webview, event: tauri::webview::DownloadEvent<'_>) -> bool {
    static PENDING: OnceLock<Mutex<std::collections::HashMap<String, PathBuf>>> = OnceLock::new();
    let pending = PENDING.get_or_init(Default::default);
    match event {
        tauri::webview::DownloadEvent::Requested { url, destination } => {
            let url = url.to_string();
            if !download_allowed(&url, destination) {
                eprintln!("[Supervisor] Refused a download that is not a .dunnelens bundle.");
                let _ = webview.eval(&download_event_script(&url, None, false));
                return false;
            }
            if let Ok(mut map) = pending.lock() {
                map.insert(url, destination.clone());
            }
            true
        }
        tauri::webview::DownloadEvent::Finished { url, path, success } => {
            let url = url.to_string();
            let remembered = pending.lock().ok().and_then(|mut map| map.remove(&url));
            // macOS reports no path on finish, so fall back to the destination chosen above.
            let saved = path.or(remembered).filter(|p| success && p.exists());
            let name = saved.as_deref().and_then(|p| p.file_name()).and_then(|n| n.to_str());
            let _ = webview.eval(&download_event_script(&url, name, saved.is_some()));
            if let Some(p) = saved {
                offer_saved_file(&webview, p);
            }
            true
        }
        _ => false,
    }
}

/// Builds the main window from its `tauri.conf.json` entry (`"create": false` there), so it
/// can carry the download handler, which the config file cannot express.
fn create_main_window(app: &tauri::App) -> tauri::Result<()> {
    let Some(conf) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() else {
        return Ok(());
    };
    // The Mac App Store build has no private macOS API, so no transparent webview:
    // the window is opaque and the sidebar paints its solid colour.
    #[cfg(feature = "mas")]
    let conf = tauri::utils::config::WindowConfig { transparent: false, ..conf };
    let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &conf)?
        .on_download(handle_download)
        .on_new_window(|url, _features| {
            handle_new_window(&url);
            tauri::webview::NewWindowResponse::Deny
        })
        .build()?;
    let min = (conf.min_width.unwrap_or(0.0), conf.min_height.unwrap_or(0.0));
    window_frame::open(&window, get_app_data_dir(), min);
    Ok(())
}

/// A link that asks for a new window (`target="_blank"`, or "Open Link in New Window" from
/// the context menu), such as a reference in a book's original text. WebKit drops it unless
/// the webview has a handler, so it did nothing. The app never opens a second window: a web
/// or mail link goes to the default browser or mail app, anything else is refused.
fn handle_new_window(url: &tauri::Url) {
    match external_link_target(url) {
        Some(target) => open_in_browser(&target),
        None => eprintln!("[Supervisor] Refused to open a link that is not a web or mail link."),
    }
}

/// The URL to hand to the system, for `http(s)` links to another host and `mailto:` links;
/// `None` for everything else (the app's own pages, loopback, files, custom schemes).
fn external_link_target(url: &tauri::Url) -> Option<String> {
    match url.scheme() {
        "mailto" => Some(url.to_string()),
        "http" | "https" => {
            let host = url.host_str()?.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
            let loopback = host == "localhost"
                || host.ends_with(".localhost")
                || host.parse::<std::net::IpAddr>().map(|ip| ip.is_loopback() || ip.is_unspecified()).unwrap_or(false);
            (!loopback).then(|| url.to_string())
        }
        _ => None,
    }
}

fn open_in_browser(url: &str) {
    // NSWorkspace rather than `open`: it works inside the App Sandbox too (see reveal_in_file_manager).
    #[cfg(target_os = "macos")]
    let result: std::io::Result<()> = {
        use objc2_app_kit::NSWorkspace;
        use objc2_foundation::{NSString, NSURL};
        match NSURL::URLWithString(&NSString::from_str(url)) {
            Some(u) if NSWorkspace::sharedWorkspace().openURL(&u) => Ok(()),
            _ => Err(std::io::Error::other("the system could not open the link")),
        }
    };
    // No shell: the URL is one argument, so `&` and quotes in it are never interpreted.
    #[cfg(windows)]
    let result = Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn().map(|_| ());
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = Command::new("xdg-open").arg(url).spawn().map(|_| ());
    if let Err(e) = result {
        eprintln!("[Supervisor] Could not open a link: {e}");
    }
}

/// The splash may start on top (`alwaysOnTop` in tauri.conf.json) for this long while
/// start-up settles. Focus events during start-up are unreliable (the hidden main window
/// takes and gives focus while it is built), so the splash's focus is polled after it.
const SPLASH_ON_TOP_GRACE: Duration = Duration::from_secs(2);

/// The splash starts on top but must not stay there (DunneCorp standard §9): as soon as
/// it is not the focused window (the user clicked another window, or the app was started
/// in the background), drop always-on-top once, so other windows can come over it.
fn splash_on_top_watch(app: &tauri::AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(SPLASH_ON_TOP_GRACE);
        while let Some(splash) = app.get_webview_window("splashscreen") {
            if !splash.is_focused().unwrap_or(false) {
                let _ = splash.set_always_on_top(false);
                eprintln!("[Supervisor] The splash lost focus; it is no longer kept on top.");
                return;
            }
            thread::sleep(Duration::from_millis(250));
        }
    });
}

/// The desktop app: the supervisor that starts the Python sidecar and Node, then the window.
pub fn run() {
    let builder = tauri::Builder::default();
    // Must be registered first so a second instance exits before doing any work. Not in the
    // Mac App Store build: the sandbox denies its socket in /tmp, and there LaunchServices
    // already sends a second launch to the running app.
    #[cfg(not(feature = "mas"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        eprintln!("[Supervisor] Another DunneLens launch was redirected to this instance.");
        focus_running_instance(app);
    }));
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .on_page_load(|webview, payload| {
            if webview.label() == "splashscreen" && payload.event() == tauri::webview::PageLoadEvent::Finished {
                let script = splash_replay_script(webview.app_handle());
                if !script.is_empty() {
                    let _ = webview.eval(&script);
                }
            }
            if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Finished {
                // A page that (re)loads once startup is over missed the message sent at `show()`.
                if webview.try_state::<DynamicPorts>().is_some() {
                    let _ = webview.eval(MAIN_SHOWN_SCRIPT);
                }
                if let (Some(ports), Some(token), Some(look)) = (
                    webview.try_state::<DynamicPorts>(),
                    webview.try_state::<LaunchToken>(),
                    webview.try_state::<WindowLook>(),
                ) {
                    if let Ok(script) = build_bootstrap_script(ports.node_port, ports.sidecar_port, token.as_str(), *look) {
                        let _ = webview.eval(&script);
                    }
                }
            }
        })
        .setup(|app| {
            init_app_data_dir(app.handle());
            create_main_window(app)?;
            splash_on_top_watch(app.handle());
            app.manage(SplashState::default());
            // Window material must be applied on the main thread, before the
            // supervisor thread publishes the look to the webview.
            let vibrancy = app.get_webview_window("main").map(|w| apply_window_material(&w)).unwrap_or(false);
            app.manage(WindowLook { platform: shell_platform(), vibrancy });
            app.manage(StartupPids::default());
            #[cfg(unix)]
            install_exit_signal_bridge(app.handle());
            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                match setup_supervisor(&app_handle) {
                    Ok(()) => {
                        if let Some(splash) = app_handle.get_webview_window("splashscreen") {
                            let _ = splash.close();
                        }
                        if let Some(main) = app_handle.get_webview_window("main") {
                            let _ = main.show();
                            let _ = main.set_focus();
                            let _ = main.eval(MAIN_SHOWN_SCRIPT);
                            window_frame::shown(&main);
                        }
                    }
                    Err(_) if app_handle.try_state::<StartupPids>().is_some_and(|s| s.quitting()) => {
                        // The user quit while startup ran: the children are stopped; no error to show.
                        // Finish the quit: on Windows a close request (logoff, End task) can close
                        // the hidden main window and leave the splash up, so the app would linger.
                        eprintln!("[Supervisor] Startup stopped: the app is quitting.");
                        if let Some(splash) = app_handle.get_webview_window("splashscreen") {
                            let _ = splash.close();
                        }
                        app_handle.exit(0);
                    }
                    Err(e) => {
                        // Show which stage failed while the error dialog is up; close the splash after.
                        splash_fail(&app_handle);
                        if let Some(splash) = app_handle.get_webview_window("splashscreen") {
                            let _ = splash.set_always_on_top(false); // never above the error dialog
                        }
                        let err_str = e.to_string();
                        log_crash(&err_str);
                        show_error_dialog(&app_handle, "DunneLens Startup Error", &err_str);
                        // destroy, not close: a close request on the splash is a quit (exit 0).
                        if let Some(splash) = app_handle.get_webview_window("splashscreen") {
                            let _ = splash.destroy();
                        }
                        // Nothing usable is running (the main window never showed): quit.
                        app_handle.exit(1);
                    }
                }
            });
            Ok(())
        });

    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(err) => {
            // No AppHandle exists yet, so no dialog: log and exit.
            log_crash(&format!("Fatal error building Tauri application: {}", err));
            std::process::exit(1);
        }
    };

    app.run(|app_handle, event| match event {
        tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
            window_frame::keep(app_handle);
            shutdown_children(app_handle);
        }
        // While starting, the splash is the only visible window, so on Windows every close
        // request lands on it (Alt+F4, the taskbar, logoff, Task Manager's End task). Without
        // this the app went on unpacking and starting with no window to show for it. Startup
        // closes the splash itself only after the ProcessManager exists.
        tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { .. }, .. }
            if label == "splashscreen" && app_handle.try_state::<ProcessManager>().is_none() =>
        {
            shutdown_children(app_handle);
            app_handle.exit(0);
        }
        tauri::RunEvent::WindowEvent { label, event, .. } if label == "main" => {
            match event {
                tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => window_frame::changed(app_handle),
                tauri::WindowEvent::CloseRequested { .. } => window_frame::keep(app_handle),
                _ => {}
            }
            if matches!(event, tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed) {
                shutdown_children(app_handle);
                // Still starting (main window hidden, no ProcessManager): a close request here
                // (Windows logoff, End task) is a quit. Exit now rather than when startup next
                // looks: unpacking the runtimes on a first Windows launch takes minutes, and an
                // interrupted unpack is verified and redone at the next launch.
                if app_handle.try_state::<ProcessManager>().is_none() {
                    app_handle.exit(0);
                }
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn handing_over_the_children_does_not_take_the_startup_lock_again() {
        let pids = std::sync::Arc::new(StartupPids::default());
        let (tx, rx) = channel();
        let startup = pids.clone();
        thread::spawn(move || {
            let child = Command::new("sleep").arg("5").spawn().unwrap();
            startup.register(child.id()).unwrap();
            let forget_in = startup.clone();
            let spawned = StartupChildren(vec![child], Box::new(move |p| forget_in.forget(p)));
            // As setup_supervisor does: the hand-over happens under the lock.
            let st = startup.lock();
            let mut children = spawned.into_inner();
            drop(st);
            assert!(!exited(children[0].id()), "a child handed over keeps running");
            let _ = children[0].kill();
            let _ = children[0].wait();

            // A failed startup still stops its children and forgets their PIDs.
            let child = Command::new("sleep").arg("5").spawn().unwrap();
            startup.register(child.id()).unwrap();
            let forget_in = startup.clone();
            drop(StartupChildren(vec![child], Box::new(move |p| forget_in.forget(p))));
            tx.send(startup.lock().pids.len()).unwrap();
        });
        let left = rx.recv_timeout(Duration::from_secs(20)).expect("startup hung handing over its children");
        assert_eq!(left, 1, "only the child that was handed over is still listed");
    }

    #[cfg(unix)]
    #[test]
    fn exited_sees_a_finished_child_without_reaping_it() {
        let mut running = Command::new("sleep").arg("5").spawn().unwrap();
        assert!(!exited(running.id()), "a running child has not exited");
        let _ = running.kill();
        let _ = running.wait();

        let mut done = Command::new("true").spawn().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !exited(done.id()) {
            assert!(Instant::now() < deadline, "a finished child (a zombie) counts as exited");
            thread::sleep(Duration::from_millis(10));
        }
        // Not reaped by the check: its Child still collects the exit status.
        assert!(done.wait().unwrap().success());
    }

    #[test]
    fn startup_pids_are_stopped_once_by_quit_or_handed_over() {
        let reg = StartupPids::default();
        reg.register(101).unwrap();
        reg.register(102).unwrap();
        assert!(!reg.quitting());
        // A quit takes the children still starting, once.
        assert_eq!(reg.begin_quit(), vec![101, 102]);
        assert!(reg.quitting());
        assert!(reg.begin_quit().is_empty());
        // A child spawned after the quit is refused, so startup stops it itself.
        assert_eq!(reg.register(103), Err(STARTUP_QUIT.to_string()));
        assert!(reg.begin_quit().is_empty());
    }

    #[test]
    fn failed_startup_forgets_its_children_before_a_later_quit() {
        let reg = StartupPids::default();
        reg.register(201).unwrap();
        reg.register(202).unwrap();
        // StartupChildren's drop (startup failed): those children are stopped and reaped
        // there, so the quit after the error dialog must not kill their reused PIDs.
        reg.forget(&[201, 202]);
        assert!(reg.begin_quit().is_empty());
    }
    use std::fs;

    #[test]
    fn new_window_links_go_out_only_for_web_and_mail() {
        let target = |s: &str| external_link_target(&tauri::Url::parse(s).unwrap());
        for ok in [
            "https://pubmed.ncbi.nlm.nih.gov/17600185/",
            "http://example.org/a?b=1&c=2",
            "https://www.semanticscholar.org/paper/Sociality-in-cats%3A-A-comparative-review",
            "mailto:someone@example.org",
        ] {
            assert_eq!(target(ok).as_deref(), Some(tauri::Url::parse(ok).unwrap().as_str()), "{ok}");
        }
        for refused in [
            "http://localhost:3000/api/books",
            "http://127.0.0.1:8765/v1/tts/status",
            "http://[::1]:3000/",
            "http://0.0.0.0/",
            "http://dlapi.localhost/api/books",
            "tauri://localhost/index.html",
            "file:///etc/hosts",
            "javascript:alert(1)",
            "about:blank",
        ] {
            assert_eq!(target(refused), None, "{refused}");
        }
    }

    #[test]
    fn download_policy_allows_only_page_built_bundles() {
        let bundle = Path::new("/test-home/Downloads/Les Misérables Tome I.dunnelens");
        assert!(download_allowed("blob:http://localhost:5173/3f2a", bundle));
        assert!(download_allowed("blob:tauri://localhost/3f2a", Path::new("/d/BOOK.DUNNELENS")));
        // Not a blob the page made: a remote or local URL is never saved.
        assert!(!download_allowed("https://example.com/x.dunnelens", bundle));
        assert!(!download_allowed("http://127.0.0.1:3000/api/books/1/export", bundle));
        // A blob, but not a bundle.
        assert!(!download_allowed("blob:tauri://localhost/3f2a", Path::new("/d/run.command")));
        assert!(!download_allowed("blob:tauri://localhost/3f2a", Path::new("/d/dunnelens")));
    }

    #[test]
    fn save_batch_offers_files_saved_together_once() {
        let mut b = SaveBatch::default();
        let first = b.add(PathBuf::from("/d/A.dunnelens"));
        let second = b.add(PathBuf::from("/d/B.dunnelens"));
        // The first timer is stale: a later save restarted the quiet period.
        assert_eq!(b.take_if_quiet(first), None);
        assert_eq!(
            b.take_if_quiet(second),
            Some(vec![PathBuf::from("/d/A.dunnelens"), PathBuf::from("/d/B.dunnelens")])
        );
        // Taken once only.
        assert_eq!(b.take_if_quiet(second), None);
        // A single book later is a batch of one.
        let third = b.add(PathBuf::from("/d/C.dunnelens"));
        assert_eq!(b.take_if_quiet(third), Some(vec![PathBuf::from("/d/C.dunnelens")]));
    }

    #[test]
    fn download_event_script_escapes_the_file_name() {
        let s = download_event_script("blob:x", Some("a'\"</script>.dunnelens"), true);
        assert!(s.starts_with("window.dispatchEvent(new CustomEvent('dunnelens:download', { detail: {"));
        let json = s.split_once("detail: ").unwrap().1.trim_end_matches(" }));");
        let v: serde_json::Value = serde_json::from_str(json).expect("detail is JSON");
        assert_eq!(v["name"], "a'\"</script>.dunnelens");
        assert_eq!(v["ok"], true);
        let failed = download_event_script("blob:x", None, false);
        assert!(failed.contains("\"name\":null") && failed.contains("\"ok\":false"));
    }

    #[test]
    fn test_unpack_sidecar_7z_success() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_unpack_success");
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src_dir = temp_dir.join("src_sidecar");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join(sidecar_exe_name()), b"mock binary content").unwrap();
        fs::write(src_dir.join("config.json"), b"mock config").unwrap();

        let archive_path = temp_dir.join("sidecar.7z");
        sevenz_rust::compress_to_path(&src_dir, &archive_path).unwrap();
        assert!(archive_path.exists());

        let target_dir = temp_dir.join("sidecar");
        let staging_dir = target_dir.with_extension("staging");

        let res = unpack_sidecar_7z(&archive_path, &target_dir);
        assert!(res.is_ok(), "unpack_sidecar_7z failed: {:?}", res.err());

        assert!(target_dir.join(sidecar_exe_name()).exists());
        assert!(target_dir.join("config.json").exists());
        assert!(!staging_dir.exists(), "staging directory should not exist after rename");
        // Archives are only ever deleted from a Windows install dir.
        assert_eq!(archive_path.exists(), !cfg!(windows), "archive deletion must be Windows-only");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_unpack_sidecar_7z_cleans_stale_staging() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_unpack_stale");
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src_dir = temp_dir.join("src_sidecar");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join(sidecar_exe_name()), b"mock binary content").unwrap();

        let archive_path = temp_dir.join("sidecar.7z");
        sevenz_rust::compress_to_path(&src_dir, &archive_path).unwrap();

        let target_dir = temp_dir.join("sidecar");
        let staging_dir = target_dir.with_extension("staging");
        fs::create_dir_all(&staging_dir).unwrap();
        fs::write(staging_dir.join("stale_garbage.txt"), b"stale data").unwrap();

        let res = unpack_sidecar_7z(&archive_path, &target_dir);
        assert!(res.is_ok(), "unpack_sidecar_7z failed: {:?}", res.err());

        assert!(target_dir.join(sidecar_exe_name()).exists());
        assert!(!target_dir.join("stale_garbage.txt").exists(), "stale staging contents should be wiped");
        assert!(!staging_dir.exists());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_unpack_sidecar_7z_corrupt_archive_fails_cleanly() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_unpack_corrupt");
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let archive_path = temp_dir.join("corrupt.7z");
        fs::write(&archive_path, b"not a real 7z archive file").unwrap();

        let target_dir = temp_dir.join("sidecar");
        let staging_dir = target_dir.with_extension("staging");

        let res = unpack_sidecar_7z(&archive_path, &target_dir);
        assert!(res.is_err(), "unpack_sidecar_7z should fail on corrupt archive");
        assert!(!staging_dir.exists(), "staging dir should be cleaned up on error");
        assert!(!target_dir.exists(), "target dir should not have been created");

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_unpack_sidecar_7z_cleans_stale_staging_with_readonly_file() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_unpack_readonly");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src_dir = temp_dir.join("src_sidecar");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join(sidecar_exe_name()), b"mock binary content").unwrap();

        let archive_path = temp_dir.join("sidecar.7z");
        sevenz_rust::compress_to_path(&src_dir, &archive_path).unwrap();

        let target_dir = temp_dir.join("sidecar");
        let staging_dir = target_dir.with_extension("staging");
        fs::create_dir_all(&staging_dir).unwrap();
        let ro_file = staging_dir.join("readonly_stale.txt");
        fs::write(&ro_file, b"cannot delete me easily").unwrap();
        let mut perms = fs::metadata(&ro_file).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&ro_file, perms).unwrap();

        let res = unpack_sidecar_7z(&archive_path, &target_dir);
        assert!(res.is_ok(), "unpack_sidecar_7z failed with readonly file in staging: {:?}", res.err());

        assert!(target_dir.join(sidecar_exe_name()).exists());
        assert!(!staging_dir.exists());

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_unpack_sidecar_7z_created_by_7z_exe() {
        let candidate_7z = [
            r"C:\Program Files\7-Zip\7z.exe",
            r"C:\Program Files (x86)\7-Zip\7z.exe",
        ];
        let mut seven_zip = None;
        for c in &candidate_7z {
            if Path::new(c).exists() {
                seven_zip = Some(*c);
                break;
            }
        }
        let Some(seven_zip_path) = seven_zip else {
            eprintln!("Skipping test_unpack_sidecar_7z_created_by_7z_exe: 7z.exe not found");
            return;
        };

        let temp_dir = std::env::temp_dir().join("dunnelens_test_unpack_7z_exe");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src_dir = temp_dir.join("src_sidecar");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join(sidecar_exe_name()), b"real 7z binary content").unwrap();
        fs::create_dir_all(src_dir.join("_internal")).unwrap();
        fs::write(src_dir.join("_internal").join("test_dll.dll"), b"mock internal dll").unwrap();

        let archive_path = temp_dir.join("sidecar.7z");
        let mut cmd = Command::new(seven_zip_path);
        cmd.args(["a", "-t7z", "-mx=5", &archive_path.to_string_lossy(), "*"]);
        cmd.current_dir(&src_dir);
        let status = cmd.status().expect("failed to execute 7z.exe");
        assert!(status.success(), "7z.exe compression failed");
        assert!(archive_path.exists());

        let target_dir = temp_dir.join("sidecar");
        let res = unpack_sidecar_7z(&archive_path, &target_dir);
        assert!(res.is_ok(), "unpack_sidecar_7z failed on 7z.exe archive: {:?}", res.err());

        assert!(target_dir.join(sidecar_exe_name()).exists());
        assert!(target_dir.join("_internal").join("test_dll.dll").exists());
        assert!(!archive_path.exists(), "archive file should have been removed to save space");

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_log_crash() {
        let unique_marker = format!("TEST_CRASH_MARKER_{}", chrono::Local::now().timestamp_nanos_opt().unwrap_or(0));
        log_crash(&unique_marker);

        let crash_log = get_app_data_dir().join("logs").join("crash.log");
        assert!(crash_log.exists());
        let content = fs::read_to_string(&crash_log).unwrap();
        assert!(content.contains(&unique_marker));
    }

    #[test]
    fn test_resolve_node_paths_install_dir_valid() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_node_install_dir");
        let _ = wipe_dir(&temp_dir);
        let node_dir = temp_dir.join("resources").join("node");
        let backend_dir = temp_dir.join("resources").join("backend");
        fs::create_dir_all(&node_dir).unwrap();
        fs::create_dir_all(&backend_dir).unwrap();
        fs::write(node_dir.join(node_exe_name()), b"mock node").unwrap();
        fs::write(backend_dir.join("server.js"), b"mock server").unwrap();

        let resolved = resolve_node_paths(&temp_dir);
        assert!(resolved.is_some());
        let (bin, args, cwd) = resolved.unwrap();
        assert_eq!(bin, node_dir.join(node_exe_name()));
        assert_eq!(args, vec![backend_dir.join("server.js").to_string_lossy().to_string()]);
        assert_eq!(cwd, backend_dir);

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_resolve_node_paths_fallback_alongside_exe() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_node_fallback");
        let _ = wipe_dir(&temp_dir);
        let node_dir = temp_dir.join("node");
        let backend_dir = temp_dir.join("backend");
        fs::create_dir_all(&node_dir).unwrap();
        fs::create_dir_all(&backend_dir).unwrap();
        fs::write(node_dir.join(node_exe_name()), b"mock node").unwrap();
        fs::write(backend_dir.join("server.js"), b"mock server").unwrap();

        let resolved = resolve_node_paths(&temp_dir);
        assert!(resolved.is_some());
        let (bin, args, cwd) = resolved.unwrap();
        assert_eq!(bin, node_dir.join(node_exe_name()));
        assert_eq!(args, vec![backend_dir.join("server.js").to_string_lossy().to_string()]);
        assert_eq!(cwd, backend_dir);

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_strip_windows_verbatim() {
        assert_eq!(
            strip_windows_verbatim(Path::new(r"\\?\C:\Program Files\DunneLens\server.js")),
            PathBuf::from(r"C:\Program Files\DunneLens\server.js")
        );
        assert_eq!(
            strip_windows_verbatim(Path::new(r"\\?\UNC\server\share\file.txt")),
            PathBuf::from(r"\\server\share\file.txt")
        );
        assert_eq!(
            strip_windows_verbatim(Path::new(r"\\?\unc\server\share\file.txt")),
            PathBuf::from(r"\\server\share\file.txt")
        );
        assert_eq!(
            strip_windows_verbatim(Path::new(r"//?/UNC/server/share/file.txt")),
            PathBuf::from(r"//server/share/file.txt")
        );
        assert_eq!(
            strip_windows_verbatim(Path::new(r"\\?/C:/Program Files/DunneLens/server.js")),
            PathBuf::from(r"C:/Program Files/DunneLens/server.js")
        );
        assert_eq!(
            strip_windows_verbatim(Path::new(r"//?/C:/Program Files/DunneLens/server.js")),
            PathBuf::from(r"C:/Program Files/DunneLens/server.js")
        );
        assert_eq!(
            strip_windows_verbatim(Path::new(r"C:\Users\DunneLens")),
            PathBuf::from(r"C:\Users\DunneLens")
        );
        assert_eq!(
            strip_windows_verbatim(Path::new("relative/path/test.js")),
            PathBuf::from("relative/path/test.js")
        );
        assert_eq!(
            strip_windows_verbatim(Path::new("")),
            PathBuf::from("")
        );
    }

    #[test]
    fn test_resolve_node_paths_strips_windows_verbatim() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_node_verbatim");
        let _ = wipe_dir(&temp_dir);
        let node_dir = temp_dir.join("resources").join("node");
        let backend_dir = temp_dir.join("resources").join("backend");
        fs::create_dir_all(&node_dir).unwrap();
        fs::create_dir_all(&backend_dir).unwrap();
        fs::write(node_dir.join(node_exe_name()), b"mock node").unwrap();
        fs::write(backend_dir.join("server.js"), b"mock server").unwrap();

        let verbatim_path = PathBuf::from(format!(r"\\?\{}", temp_dir.to_string_lossy()));
        let resolved = resolve_node_paths(&verbatim_path);
        assert!(resolved.is_some());
        let (bin, args, cwd) = resolved.unwrap();
        assert!(!bin.to_string_lossy().starts_with(r"\\?\"), "node binary should not have verbatim prefix: {:?}", bin);
        assert!(!args[0].starts_with(r"\\?\"), "server arg should not have verbatim prefix: {:?}", args[0]);
        assert!(!cwd.to_string_lossy().starts_with(r"\\?\"), "working dir should not have verbatim prefix: {:?}", cwd);

        assert_eq!(bin, node_dir.join(node_exe_name()));
        assert_eq!(args, vec![backend_dir.join("server.js").to_string_lossy().to_string()]);
        assert_eq!(cwd, backend_dir);

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_resolve_node_paths_partial_or_missing_fails() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_node_missing");
        let _ = wipe_dir(&temp_dir);
        let node_dir = temp_dir.join("resources").join("node");
        fs::create_dir_all(&node_dir).unwrap();
        fs::write(node_dir.join(node_exe_name()), b"mock node").unwrap();

        // Node exists but server.js is missing
        assert!(resolve_node_paths(&temp_dir).is_none());

        // server.js exists but node.exe is missing
        let temp_dir2 = std::env::temp_dir().join("dunnelens_test_node_missing_exe");
        let _ = wipe_dir(&temp_dir2);
        let backend_dir2 = temp_dir2.join("resources").join("backend");
        fs::create_dir_all(&backend_dir2).unwrap();
        fs::write(backend_dir2.join("server.js"), b"mock server").unwrap();
        assert!(resolve_node_paths(&temp_dir2).is_none());
        let _ = wipe_dir(&temp_dir2);

        // Entire directory does not exist
        let non_existent = temp_dir.join("does_not_exist");
        assert!(resolve_node_paths(&non_existent).is_none());

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_is_root_or_empty() {
        assert!(is_root_or_empty(""));
        assert!(is_root_or_empty("   "));
        assert!(is_root_or_empty("C:"));
        assert!(is_root_or_empty(r"C:\"));
        assert!(is_root_or_empty("C:/"));
        assert!(is_root_or_empty("c:"));
        assert!(is_root_or_empty(r"c:\"));
        assert!(is_root_or_empty("c:/"));
        assert!(is_root_or_empty("D:"));
        assert!(is_root_or_empty(r"D:\"));
        assert!(is_root_or_empty("D:/"));
        assert!(is_root_or_empty("/"));
        assert!(is_root_or_empty("\\"));
        assert!(!is_root_or_empty(r"C:\backend\server.js"));
        assert!(!is_root_or_empty("backend/server.js"));
        assert!(!is_root_or_empty(r"C:\Program Files\DunneLens"));
    }

    #[test]
    fn test_resolve_node_paths_rejects_root_and_empty() {
        assert!(resolve_node_paths(Path::new("")).is_none());
        assert!(resolve_node_paths(Path::new("   ")).is_none());
        assert!(resolve_node_paths(Path::new("C:")).is_none());
        assert!(resolve_node_paths(Path::new(r"C:\")).is_none());
        assert!(resolve_node_paths(Path::new("C:/")).is_none());
        assert!(resolve_node_paths(Path::new("c:")).is_none());
        assert!(resolve_node_paths(Path::new(r"c:\")).is_none());
        assert!(resolve_node_paths(Path::new("c:/")).is_none());
        assert!(resolve_node_paths(Path::new("D:")).is_none());
        assert!(resolve_node_paths(Path::new(r"D:\")).is_none());
        assert!(resolve_node_paths(Path::new("D:/")).is_none());
        assert!(resolve_node_paths(Path::new("/")).is_none());
        assert!(resolve_node_paths(Path::new("\\")).is_none());
    }

    #[test]
    fn test_resolve_bundled_sidecar_exe_locations() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_sidecar_bundled");
        let _ = wipe_dir(&temp_dir);

        // 1. install_dir/resources/sidecar/dunnelens-sidecar.exe hit
        let sidecar_res_dir = temp_dir.join("resources").join("sidecar");
        fs::create_dir_all(&sidecar_res_dir).unwrap();
        fs::write(sidecar_res_dir.join(sidecar_exe_name()), b"mock exe").unwrap();
        let res = resolve_bundled_sidecar_exe(&temp_dir);
        assert!(res.is_some());
        let (bin, _, cwd) = res.unwrap();
        assert_eq!(bin, sidecar_res_dir.join(sidecar_exe_name()));
        assert_eq!(cwd, sidecar_res_dir);

        // 2. install_dir/sidecar/dunnelens-sidecar.exe fallback hit
        let temp_dir2 = std::env::temp_dir().join("dunnelens_test_sidecar_bundled_fallback");
        let _ = wipe_dir(&temp_dir2);
        let sidecar_direct_dir = temp_dir2.join("sidecar");
        fs::create_dir_all(&sidecar_direct_dir).unwrap();
        fs::write(sidecar_direct_dir.join(sidecar_exe_name()), b"mock exe").unwrap();
        let res2 = resolve_bundled_sidecar_exe(&temp_dir2);
        assert!(res2.is_some());
        let (bin2, _, cwd2) = res2.unwrap();
        assert_eq!(bin2, sidecar_direct_dir.join(sidecar_exe_name()));
        assert_eq!(cwd2, sidecar_direct_dir);

        // 3. Verbatim prefix stripping
        let verbatim_temp = PathBuf::from(format!(r"\\?\{}", temp_dir.to_string_lossy()));
        let res3 = resolve_bundled_sidecar_exe(&verbatim_temp);
        assert!(res3.is_some());
        let (bin3, _, cwd3) = res3.unwrap();
        assert!(!bin3.to_string_lossy().starts_with(r"\\?\"));
        assert!(!cwd3.to_string_lossy().starts_with(r"\\?\"));

        // 4. Root and empty checks
        assert!(resolve_bundled_sidecar_exe(Path::new("")).is_none());
        assert!(resolve_bundled_sidecar_exe(Path::new(r"C:\")).is_none());

        let _ = wipe_dir(&temp_dir);
        let _ = wipe_dir(&temp_dir2);
    }

    #[test]
    fn test_get_candidate_node_archives_strict_order() {
        let install_dir = PathBuf::from(r"C:\Program Files\DunneLens");
        let archives = get_candidate_node_archives(&install_dir);
        assert_eq!(archives.len(), 2);
        assert_eq!(archives[0], install_dir.join("resources").join("node.7z"));
        assert_eq!(archives[1], install_dir.join("node.7z"));
    }

    #[test]
    fn test_get_candidate_backend_archives_strict_order() {
        let install_dir = PathBuf::from(r"C:\Program Files\DunneLens");
        let archives = get_candidate_backend_archives(&install_dir);
        assert_eq!(archives.len(), 2);
        assert_eq!(archives[0], install_dir.join("resources").join("backend.7z"));
        assert_eq!(archives[1], install_dir.join("backend.7z"));
    }

    #[test]
    fn test_extraction_lock_acquire_and_drop() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_lock_acquire");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let lock_path = {
            let lock = ExtractionLock::acquire(&temp_dir, "test_resource").expect("lock acquire failed");
            assert!(lock.lock_path.exists());
            lock.lock_path.clone()
        };
        // Read after release: Windows refuses reads of a byte-range-locked file (os error 33).
        let content = fs::read_to_string(&lock_path).unwrap();
        assert_eq!(content.trim(), std::process::id().to_string());
        // The lock file persists by design (deleting it races with waiters),
        // but the lock itself is released on drop and can be re-acquired at once.
        assert!(ExtractionLock::acquire_with_timeout(&temp_dir, "test_resource", Duration::from_millis(0)).is_ok());

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_unpack_managed_archive_7z_success_and_fast_path() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_unpack_managed");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src_dir = temp_dir.join("src");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join("node.exe"), b"mock node content").unwrap();
        fs::write(src_dir.join("readme.txt"), b"documentation").unwrap();

        let archive_path = temp_dir.join("node.7z");
        sevenz_rust::compress_to_path(&src_dir, &archive_path).unwrap();
        assert!(archive_path.exists());

        let target_dir = temp_dir.join("node");
        // 1. Initial unpack
        let res = unpack_managed_archive_7z(&archive_path, &target_dir, "node.exe", false);
        assert!(res.is_ok(), "initial unpack failed: {:?}", res.err());
        assert!(target_dir.join("node.exe").exists());
        assert!(target_dir.join("readme.txt").exists());

        // 2. Fast-path check: calling again skips extraction instantly
        let res2 = unpack_managed_archive_7z(&archive_path, &target_dir, "node.exe", false);
        assert!(res2.is_ok(), "fast-path unpack failed: {:?}", res2.err());

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_unpack_managed_archive_7z_missing_expected_file_fails() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_unpack_missing_expected");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src_dir = temp_dir.join("src");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join("other_file.txt"), b"not the expected file").unwrap();

        let archive_path = temp_dir.join("package.7z");
        sevenz_rust::compress_to_path(&src_dir, &archive_path).unwrap();

        let target_dir = temp_dir.join("output");
        let res = unpack_managed_archive_7z(&archive_path, &target_dir, "expected_binary.exe", false);
        assert!(res.is_err(), "unpacking without expected file must fail");
        assert!(!target_dir.exists(), "target dir must not exist on failed validation");
        assert!(!target_dir.with_extension("staging").exists(), "staging dir must be wiped");

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_unpack_real_scratch_test_archives() {
        let scratch_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("scratch");
        let node_7z = scratch_dir.join("node.test.7z");
        let backend_7z = scratch_dir.join("backend.test.7z");

        if node_7z.exists() {
            let temp_node = std::env::temp_dir().join("dunnelens_test_unpack_real_node");
            let _ = wipe_dir(&temp_node);
            let res = unpack_managed_archive_7z(&node_7z, &temp_node, "node.exe", false);
            assert!(res.is_ok(), "failed to unpack scratch/node.test.7z: {:?}", res.err());
            assert!(temp_node.join("node.exe").exists(), "node.exe must exist in unpacked node archive");
            let _ = wipe_dir(&temp_node);
        }

        if backend_7z.exists() {
            let temp_backend = std::env::temp_dir().join("dunnelens_test_unpack_real_backend");
            let _ = wipe_dir(&temp_backend);
            let res = unpack_managed_archive_7z(&backend_7z, &temp_backend, "server.js", false);
            assert!(res.is_ok(), "failed to unpack scratch/backend.test.7z: {:?}", res.err());
            assert!(temp_backend.join("server.js").exists(), "server.js must exist in unpacked backend archive");
            assert!(temp_backend.join("node_modules").is_dir(), "node_modules must exist in unpacked backend archive");
            let _ = wipe_dir(&temp_backend);
        }
    }

    #[test]
    fn test_validate_entry_name() {
        // Safe entries
        assert!(validate_entry_name("node.exe").is_ok());
        assert!(validate_entry_name("sub/dir/server.js").is_ok());
        assert!(validate_entry_name("node_modules/@tauri-apps/api/index.js").is_ok());

        // Path traversal attempts
        assert!(validate_entry_name("../evil.exe").is_err());
        assert!(validate_entry_name("..\\evil.exe").is_err());
        assert!(validate_entry_name("foo/../../bar.exe").is_err());
        assert!(validate_entry_name("a/b/../c").is_err());

        // Root path attempts
        assert!(validate_entry_name("/root.exe").is_err());
        assert!(validate_entry_name("\\root.exe").is_err());
        assert!(validate_entry_name("/etc/passwd").is_err());

        // Drive specifier attempts
        assert!(validate_entry_name(r"C:\Windows\System32\cmd.exe").is_err());
        assert!(validate_entry_name("d:malicious.dll").is_err());
        assert!(validate_entry_name("D:/games").is_err());
    }

    #[test]
    fn test_get_candidate_sidecar_archives_strict_order() {
        let install_dir = PathBuf::from(r"C:\Program Files\DunneLens");
        let archives = get_candidate_sidecar_archives(&install_dir);
        assert_eq!(archives.len(), 2);
        assert_eq!(archives[0], install_dir.join("resources").join("sidecar.7z"));
        assert_eq!(archives[1], install_dir.join("sidecar.7z"));

        // With verbatim prefix
        let verbatim_install = PathBuf::from(r"\\?\C:\Program Files\DunneLens");
        let verbatim_archives = get_candidate_sidecar_archives(&verbatim_install);
        assert_eq!(verbatim_archives.len(), 2);
        assert!(!verbatim_archives[0].to_string_lossy().starts_with(r"\\?\"));
        assert_eq!(verbatim_archives[0], install_dir.join("resources").join("sidecar.7z"));

        // Root and empty check
        assert!(get_candidate_sidecar_archives(Path::new("")).is_empty());
        assert!(get_candidate_sidecar_archives(Path::new(r"C:\")).is_empty());
    }

    /// The Mac App Store flavour (build.mjs --mas): no private macOS API, and the sandbox
    /// entitlement sets that the build signs with.
    #[test]
    fn test_mas_config_and_entitlements() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let mas: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(dir.join("tauri.mas.conf.json")).unwrap()).unwrap();
        assert_eq!(mas["app"]["macOSPrivateApi"], false, "the App Store rejects private API use");
        let base: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(dir.join("tauri.conf.json")).unwrap()).unwrap();
        assert_eq!(base["bundle"]["category"], "Education", "the Mac App Store needs a category");

        let app = fs::read_to_string(dir.join("entitlements.mas.plist")).unwrap();
        for key in [
            "com.apple.security.app-sandbox",
            "com.apple.security.network.client",
            "com.apple.security.network.server",
            "com.apple.security.files.downloads.read-write",
        ] {
            assert!(app.contains(&format!("<key>{key}</key>")), "entitlements.mas.plist lacks {key}");
        }
        assert!(!app.contains("team-identifier</key>"), "the team ID is added at sign time, never committed");

        // Apple: a helper that inherits the sandbox carries exactly these two entitlements.
        let child = fs::read_to_string(dir.join("entitlements.mas-child.plist")).unwrap();
        let keys: Vec<&str> = child.match_indices("<key>").map(|(i, _)| &child[i + 5..child[i..].find("</key>").unwrap() + i]).collect();
        assert_eq!(keys, ["com.apple.security.app-sandbox", "com.apple.security.inherit"]);
    }

    #[test]
    fn test_tauri_conf_windows_and_nsis_configuration() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let conf_path = manifest_dir.join("tauri.conf.json");
        assert!(conf_path.exists(), "tauri.conf.json must exist");

        let content = fs::read_to_string(&conf_path).expect("failed to read tauri.conf.json");
        let v: serde_json::Value = serde_json::from_str(&content).expect("invalid json in tauri.conf.json");

        let windows = v["app"]["windows"].as_array().expect("app.windows should be an array");
        assert_eq!(windows.len(), 2, "must configure exactly 2 windows");

        let main_win = windows.iter().find(|w| w["label"] == "main").expect("main window missing");
        assert_eq!(main_win["url"], "index.html");
        assert_eq!(main_win["visible"], false, "main window must start hidden");
        // Built in setup() instead, so it can carry the download handler.
        assert_eq!(main_win["create"], false, "main window is created by create_main_window");
        // Mac-native shell: the webview draws under an overlay title bar and is
        // transparent so the sidebar material shows through (Phase 3).
        assert_eq!(main_win["titleBarStyle"], "Overlay");
        assert_eq!(main_win["hiddenTitle"], true);
        assert_eq!(main_win["transparent"], true);
        assert!(main_win["trafficLightPosition"]["x"].is_number());
        assert_eq!(v["app"]["macOSPrivateApi"], true, "transparent windows on macOS need macOSPrivateApi");

        let splash_win = windows.iter().find(|w| w["label"] == "splashscreen").expect("splashscreen window missing");
        assert_eq!(splash_win["url"], "splashscreen.html");
        assert_eq!(splash_win["width"], 450);
        assert_eq!(splash_win["height"], 300);
        assert_eq!(splash_win["center"], true);
        assert_eq!(splash_win["decorations"], false);
        assert_eq!(splash_win["alwaysOnTop"], true);
        assert_eq!(splash_win["visible"], true);
        assert_eq!(splash_win["resizable"], false);

        // The splash can be dragged out of the way (DunneCorp standard §9), and that is
        // the only thing its JavaScript may ask of the shell.
        let cap_path = conf_path.parent().unwrap().join("capabilities").join("splash-window.json");
        let cap: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&cap_path).expect("splash-window.json missing")).expect("invalid json");
        assert_eq!(cap["windows"], serde_json::json!(["splashscreen"]));
        assert_eq!(cap["permissions"], serde_json::json!(["core:window:allow-start-dragging"]));
        let splash_html = conf_path.parent().unwrap().join("../frontend/public/splashscreen.html");
        let html = fs::read_to_string(&splash_html).expect("splashscreen.html missing");
        assert!(html.contains(r#"<body data-tauri-drag-region="deep">"#), "splash must be draggable from anywhere");

        // Runtime resources are injected by scripts/build at bundle time only, so
        // dev builds and `cargo test` never need them on disk.
        assert!(v["bundle"].get("resources").is_none(), "base config must not list bundled resources");

        let read_conf = |name: &str| -> serde_json::Value {
            let content = fs::read_to_string(manifest_dir.join(name)).unwrap_or_else(|_| panic!("{} must exist", name));
            serde_json::from_str(&content).unwrap_or_else(|_| panic!("invalid json in {}", name))
        };

        let win = read_conf("tauri.windows.conf.json");
        assert_eq!(win["bundle"]["targets"], serde_json::json!(["nsis"]));
        let nsis = &win["bundle"]["windows"]["nsis"];
        assert_eq!(nsis["installMode"], "currentUser");
        assert!(nsis.get("installerHooks").is_none(), "installerHooks must not be configured");

        let mac = read_conf("tauri.macos.conf.json");
        assert_eq!(mac["bundle"]["targets"], serde_json::json!(["app", "dmg"]));
        let macos = &mac["bundle"]["macOS"];
        assert_eq!(macos["minimumSystemVersion"], "13.0");
        assert_eq!(macos["hardenedRuntime"], true);
        assert!(macos["signingIdentity"].is_null(), "signing identity must come from the environment, not the repo");
        let entitlements = fs::read_to_string(manifest_dir.join(macos["entitlements"].as_str().unwrap())).unwrap();
        for key in [
            "com.apple.security.cs.allow-jit",
            "com.apple.security.cs.allow-unsigned-executable-memory",
            "com.apple.security.cs.disable-library-validation",
        ] {
            assert!(entitlements.contains(key), "entitlements.plist missing {}", key);
        }

        let linux = read_conf("tauri.linux.conf.json");
        // A .deb only: an AppImage of the 11 GB AppDir failed (docs/BUILDING_WINDOWS_LINUX.md).
        assert_eq!(linux["bundle"]["targets"], serde_json::json!(["deb"]));
    }

    #[test]
    fn test_exe_suffix_helpers() {
        if cfg!(windows) {
            assert_eq!(node_exe_name(), "node.exe");
            assert_eq!(sidecar_exe_name(), "dunnelens-sidecar.exe");
        } else {
            assert_eq!(node_exe_name(), "node");
            assert_eq!(sidecar_exe_name(), "dunnelens-sidecar");
        }
    }

    #[test]
    fn test_default_app_data_dir_uses_bundle_identifier() {
        let dir = default_app_data_dir();
        assert_eq!(dir.file_name().unwrap(), APP_IDENTIFIER);
        assert!(dir.is_absolute());
        #[cfg(target_os = "macos")]
        assert!(dir.to_string_lossy().contains("/Library/Application Support/"));

        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let conf: serde_json::Value = serde_json::from_str(&fs::read_to_string(manifest_dir.join("tauri.conf.json")).unwrap()).unwrap();
        assert_eq!(conf["identifier"], APP_IDENTIFIER, "APP_IDENTIFIER must match tauri.conf.json");
    }

    #[test]
    fn test_child_dirs_env_contract() {
        let base = std::env::temp_dir().join("dunnelens_test_child_dirs");
        let dirs = ChildDirs::for_data_dir(&base);
        let env: std::collections::HashMap<_, _> = dirs.env_pairs().into_iter().collect();
        assert_eq!(env["DUNNELENS_DATA_DIR"], base.as_path());
        assert_eq!(env["STORAGE_DIR"], base.as_path());
        assert_eq!(env["DB_PATH"], base.join("data.db").as_path());
        assert_eq!(env["SETTINGS_FILE_PATH"], base.join("settings.json").as_path());
        assert_eq!(env["DUNNELENS_MODEL_DIR"], base.join("models").as_path());
    }

    #[derive(Default)]
    struct MemStore(Mutex<std::collections::HashMap<String, String>>, bool);

    impl SecretStore for MemStore {
        fn get(&self, account: &str) -> Result<Option<String>, String> {
            if self.1 { return Err("no secret service".into()); }
            Ok(self.0.lock().unwrap().get(account).cloned())
        }
        fn set(&self, account: &str, value: &str) -> Result<(), String> {
            if self.1 { return Err("no secret service".into()); }
            self.0.lock().unwrap().insert(account.into(), value.into());
            Ok(())
        }
        fn delete(&self, account: &str) -> Result<(), String> {
            self.0.lock().unwrap().remove(account);
            Ok(())
        }
    }

    fn reply(payload: &str, store: &dyn SecretStore) -> serde_json::Value {
        serde_json::from_str(&handle_keychain_request(payload, store)).unwrap()
    }

    #[test]
    fn test_keychain_protocol_round_trip() {
        let store = MemStore::default();
        assert_eq!(reply(r#"{"id":1,"op":"ping"}"#, &store)["ok"], true);
        let r = reply(r#"{"id":2,"op":"get","account":"openrouter.apiKey"}"#, &store);
        assert_eq!((r["ok"].clone(), r["value"].clone()), (serde_json::json!(true), serde_json::Value::Null));
        let r = reply(r#"{"id":3,"op":"set","account":"openrouter.apiKey","value":"sk-test-0000"}"#, &store);
        assert_eq!(r["ok"], true);
        assert!(r.get("value").is_none(), "set reply must not echo the secret");
        let r = reply(r#"{"id":4,"op":"get","account":"openrouter.apiKey"}"#, &store);
        assert_eq!((r["id"].clone(), r["value"].clone()), (serde_json::json!(4), serde_json::json!("sk-test-0000")));
        assert_eq!(reply(r#"{"id":5,"op":"delete","account":"openrouter.apiKey"}"#, &store)["ok"], true);
        assert!(reply(r#"{"id":6,"op":"get","account":"openrouter.apiKey"}"#, &store)["value"].is_null());
    }

    #[test]
    fn test_keychain_protocol_rejections() {
        let store = MemStore::default();
        assert_eq!(reply("not json", &store)["code"], "BAD_REQUEST");
        assert_eq!(reply(r#"{"id":1,"op":"get","account":"login.keychain"}"#, &store)["code"], "ACCOUNT_NOT_ALLOWED");
        assert_eq!(reply(r#"{"id":2,"op":"set","account":"local.apiKey"}"#, &store)["code"], "BAD_REQUEST");
        assert_eq!(reply(r#"{"id":3,"op":"set","account":"local.apiKey","value":""}"#, &store)["code"], "BAD_REQUEST");
        let big = format!(r#"{{"id":4,"op":"set","account":"local.apiKey","value":"{}"}}"#, "x".repeat(MAX_SECRET_BYTES + 1));
        assert_eq!(reply(&big, &store)["code"], "BAD_REQUEST");
        assert_eq!(reply(r#"{"id":5,"op":"wipe","account":"local.apiKey"}"#, &store)["code"], "BAD_REQUEST");

        let broken = MemStore(Mutex::default(), true);
        let r = reply(r#"{"id":6,"op":"set","account":"local.apiKey","value":"sk-test-0000"}"#, &broken);
        assert_eq!(r["code"], "UNAVAILABLE");
        assert!(!r.to_string().contains("sk-test-0000"), "errors must not leak the secret");
    }

    #[test]
    fn test_dir_overrides() {
        let abs = std::env::temp_dir().join("dunnelens_override");
        assert_eq!(env_dir_override("K", Some(abs.clone().into_os_string())), Some(abs.clone()));
        assert_eq!(env_dir_override("K", Some("relative/dir".into())), None);
        assert_eq!(env_dir_override("K", Some("".into())), None);
        assert_eq!(env_dir_override("K", None), None);

        let data = std::env::temp_dir().join("dunnelens_data");
        let dirs = ChildDirs::with_model_override(&data, Some(abs.clone()));
        assert_eq!(dirs.model_dir, abs);
        assert_eq!(dirs.db_path, data.join("data.db"));
    }

    /// Children lead their own process group, so they must also learn the
    /// shell's PID to notice its death (parent watchdog in Node and Python).
    #[cfg(unix)]
    #[test]
    fn test_child_command_gets_supervisor_pid() {
        let mut cmd = Command::new("true");
        configure_child_command(&mut cmd);
        let pid = std::process::id().to_string();
        let found = cmd
            .get_envs()
            .find(|(k, _)| *k == std::ffi::OsStr::new(SUPERVISOR_PID_ENV))
            .and_then(|(_, v)| v.map(|v| v.to_os_string()));
        assert_eq!(found.as_deref(), Some(std::ffi::OsStr::new(&pid)));
    }

    #[test]
    fn test_is_signalable_pid_guards() {
        assert!(!is_signalable_pid(0));
        assert!(!is_signalable_pid(1));
        assert!(!is_signalable_pid(std::process::id()));
        assert!(!is_signalable_pid(u32::MAX));
        assert!(is_signalable_pid(4242));
    }

    /// A child's own children (uvicorn workers, tokenizer helpers...) must die
    /// with it: on Unix the child leads a process group that shutdown signals.
    #[test]
    #[cfg(unix)]
    fn test_stop_children_kills_process_group() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_process_group");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();
        let pid_file = temp_dir.join("grandchild.pid");

        let mut cmd = Command::new("/bin/sh");
        cmd.arg("-c").arg(format!("sleep 30 & echo $! > '{}'; wait", pid_file.display()));
        configure_child_command(&mut cmd);
        let child = cmd.spawn().expect("spawn sh");

        let start = Instant::now();
        let grandchild: u32 = loop {
            if let Ok(s) = fs::read_to_string(&pid_file) {
                if let Ok(pid) = s.trim().parse() {
                    break pid;
                }
            }
            assert!(start.elapsed() < Duration::from_secs(5), "grandchild never started");
            thread::sleep(Duration::from_millis(20));
        };
        assert!(is_process_alive(grandchild));

        let mut children = vec![child];
        stop_children(&mut children);
        assert!(children.is_empty());

        // The grandchild is reparented to init and reaped there; give it a moment.
        let start = Instant::now();
        while is_process_alive(grandchild) && start.elapsed() < Duration::from_secs(3) {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(!is_process_alive(grandchild), "grandchild {} survived shutdown", grandchild);
        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_splashscreen_html_content() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let splash_path = manifest_dir.parent().unwrap().join("frontend").join("public").join("splashscreen.html");
        assert!(splash_path.exists(), "splashscreen.html must exist in frontend/public");

        let content = fs::read_to_string(&splash_path).expect("failed to read splashscreen.html");
        // Every stage the supervisor drives must exist in the page, and the script must be external (CSP).
        for stage in SPLASH_STAGES {
            assert!(content.contains(&format!("data-stage=\"{}\"", stage)), "splash is missing stage {}", stage);
        }
        assert!(content.contains("<script src=\"splashscreen.js\"></script>"));
        assert!(!content.contains("<script>"), "inline scripts are blocked by the CSP");
        let js = fs::read_to_string(splash_path.with_file_name("splashscreen.js")).expect("splashscreen.js must exist");
        assert!(js.contains("window.__dlSplash"));
        for state in SPLASH_STATES {
            assert!(js.contains(state), "splash script does not handle state {}", state);
        }
    }

    #[test]
    fn test_splash_script_is_fixed_shape() {
        assert_eq!(splash_script("engine", "done"), "window.__dlSplash&&window.__dlSplash.set('engine','done');");
    }

    #[test]
    fn test_validate_entry_name_windows_dos_devices() {
        let reserved = [
            "CON", "PRN", "AUX", "NUL",
            "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
            "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
        ];

        for dev in &reserved {
            // Direct device name
            assert!(validate_entry_name(dev).is_err(), "Device {} should be rejected", dev);
            // Lowercase
            assert!(validate_entry_name(&dev.to_lowercase()).is_err(), "Lowercase {} should be rejected", dev);
            // With extension
            let with_ext = format!("{}.txt", dev);
            assert!(validate_entry_name(&with_ext).is_err(), "{} should be rejected", with_ext);
            let with_js = format!("{}.js", dev.to_lowercase());
            assert!(validate_entry_name(&with_js).is_err(), "{} should be rejected", with_js);
            // Nested in subdirectories
            let nested = format!("sub/dir/{}", dev);
            assert!(validate_entry_name(&nested).is_err(), "{} should be rejected", nested);
            let nested_ext = format!("node_modules/{}.exe", dev);
            assert!(validate_entry_name(&nested_ext).is_err(), "{} should be rejected", nested_ext);
        }

        // Permitted legitimate names that contain similar substrings
        assert!(validate_entry_name("contact.txt").is_ok());
        assert!(validate_entry_name("auxiliary.js").is_ok());
        assert!(validate_entry_name("sub/nursery.png").is_ok());
        assert!(validate_entry_name("computer.dll").is_ok());
    }

    #[test]
    fn test_validate_entry_name_ads_colons() {
        assert!(validate_entry_name("server.js:stream").is_err());
        assert!(validate_entry_name("file.txt::$DATA").is_err());
        assert!(validate_entry_name("sub/module.js:hidden").is_err());
        assert!(validate_entry_name("C:payload.exe").is_err());
        assert!(validate_entry_name(":colon_start").is_err());
    }

    #[test]
    fn test_validate_entry_name_trailing_dots_and_spaces() {
        assert!(validate_entry_name("file.txt.").is_err());
        assert!(validate_entry_name("file.txt ").is_err());
        assert!(validate_entry_name("sub./file.txt").is_err());
        assert!(validate_entry_name("sub /file.txt").is_err());
        assert!(validate_entry_name(" sub/file.txt").is_err());
        assert!(validate_entry_name("sub//file.txt").is_err());
        assert!(validate_entry_name("sub/./file.txt").is_err());
    }

    #[test]
    fn test_validate_entry_attributes_reparse_point_and_symlinks() {
        let mut entry = sevenz_rust::SevenZArchiveEntry::new();
        entry.name = "symlink_test".to_string();

        // 1. Normal file attributes pass
        entry.has_windows_attributes = true;
        entry.windows_attributes = 0x20; // FILE_ATTRIBUTE_ARCHIVE
        assert!(validate_entry_attributes(&entry).is_ok());

        // 2. Windows Reparse Point (0x400) rejected
        entry.windows_attributes = 0x00000420; // Reparse point + Archive
        let res = validate_entry_attributes(&entry);
        assert!(res.is_err(), "Reparse point must be rejected");
        assert!(res.unwrap_err().to_string().contains("reparse point"));

        // 3. POSIX symlink (0o120000 << 16 = 0xA0000000) rejected
        entry.windows_attributes = 0xA1ED0020;
        let res_posix = validate_entry_attributes(&entry);
        assert!(res_posix.is_err(), "POSIX symlink must be rejected");
        assert!(res_posix.unwrap_err().to_string().contains("POSIX symlink"));
    }

    #[test]
    fn test_compute_sha256_known_nist_vectors() {
        assert_eq!(
            compute_sha256(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            compute_sha256(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn test_archive_resource_limits_rejection() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_limits_rejection");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src_dir = temp_dir.join("src");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join("f1.txt"), vec![b'A'; 2000]).unwrap();
        fs::write(src_dir.join("f2.txt"), vec![b'B'; 2000]).unwrap();
        fs::write(src_dir.join("f3.txt"), vec![b'C'; 2000]).unwrap();

        let archive_path = temp_dir.join("test_limits.7z");
        sevenz_rust::compress_to_path(&src_dir, &archive_path).unwrap();

        // 1. Max entries rejection
        let tight_entries = ArchiveLimits {
            max_entries: 2,
            max_uncompressed_bytes: 100_000,
            max_single_file_bytes: 100_000,
        };
        let res_entries = validate_archive_entries(&archive_path, tight_entries);
        assert!(res_entries.is_err(), "Should reject when entry count exceeds limit");
        assert!(res_entries.unwrap_err().to_string().contains("exceeding maximum permitted limit of 2"));

        // 2. Max uncompressed size rejection
        let tight_bytes = ArchiveLimits {
            max_entries: 50,
            max_uncompressed_bytes: 3_000,
            max_single_file_bytes: 100_000,
        };
        let res_bytes = validate_archive_entries(&archive_path, tight_bytes);
        assert!(res_bytes.is_err(), "Should reject when uncompressed size exceeds limit");
        assert!(res_bytes.unwrap_err().to_string().contains("total uncompressed size exceeds"));

        // 3. Max single file size rejection
        let tight_single = ArchiveLimits {
            max_entries: 50,
            max_uncompressed_bytes: 100_000,
            max_single_file_bytes: 1_000,
        };
        let res_single = validate_archive_entries(&archive_path, tight_single);
        assert!(res_single.is_err(), "Should reject when single file exceeds limit");
        assert!(res_single.unwrap_err().to_string().contains("exceeding maximum single file limit"));

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_extraction_lock_timeout_and_concurrency() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_lock_timeout");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let lock1 = ExtractionLock::acquire_with_timeout(&temp_dir, "shared_res", Duration::from_secs(5))
            .expect("First acquire should succeed");

        // Concurrent acquire through a second file handle (another thread) must time out
        let t_dir = temp_dir.clone();
        let handle = thread::spawn(move || {
            let start = std::time::Instant::now();
            let res = ExtractionLock::acquire_with_timeout(&t_dir, "shared_res", Duration::from_millis(150));
            (res.is_err(), start.elapsed())
        });

        let (timed_out, elapsed) = handle.join().unwrap();
        assert!(timed_out, "Concurrent acquire from another thread must time out");
        assert!(elapsed >= Duration::from_millis(100), "Should wait for timeout duration");

        // Drop first lock; subsequent acquire from another thread should succeed immediately
        drop(lock1);

        let t_dir2 = temp_dir.clone();
        let handle2 = thread::spawn(move || {
            ExtractionLock::acquire_with_timeout(&t_dir2, "shared_res", Duration::from_secs(2)).is_ok()
        });
        assert!(handle2.join().unwrap(), "Acquire after release should succeed");

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_promote_staging_dir_success_and_rollback() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_promote_rollback");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let target_dir = temp_dir.join("runtime");
        let staging_dir = temp_dir.join("runtime.staging");
        let backup_dir = temp_dir.join("runtime.backup");

        // 1. Initial promote
        fs::create_dir_all(&staging_dir).unwrap();
        fs::write(staging_dir.join("version.txt"), b"v1").unwrap();
        promote_staging_dir(&staging_dir, &target_dir).unwrap();
        assert!(target_dir.join("version.txt").exists());
        assert_eq!(fs::read_to_string(target_dir.join("version.txt")).unwrap(), "v1");
        assert!(!staging_dir.exists());
        assert!(!backup_dir.exists());

        // 2. Successful update promote
        fs::create_dir_all(&staging_dir).unwrap();
        fs::write(staging_dir.join("version.txt"), b"v2").unwrap();
        promote_staging_dir(&staging_dir, &target_dir).unwrap();
        assert_eq!(fs::read_to_string(target_dir.join("version.txt")).unwrap(), "v2");
        assert!(!backup_dir.exists());

        // 3. Rollback simulation: if staging cannot be renamed, target v2 must be preserved
        // We simulate this by having target exist, but staging_dir does NOT exist
        let non_existent_staging = temp_dir.join("runtime.staging_ghost");
        let promote_err = promote_staging_dir(&non_existent_staging, &target_dir);
        assert!(promote_err.is_err(), "Promoting non-existent staging must fail");
        // Target must remain intact with v2 content via rollback
        assert!(target_dir.join("version.txt").exists(), "Target must be restored after rollback");
        assert_eq!(fs::read_to_string(target_dir.join("version.txt")).unwrap(), "v2");

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_startup_recovery_interrupted_rotations() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_startup_recovery");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let target_dir = temp_dir.join("runtime");
        let backup_dir = temp_dir.join("runtime.backup");
        let staging_dir = temp_dir.join("runtime.staging");

        // Case A: target missing, backup has valid runtime, partial staging present
        fs::create_dir_all(&backup_dir).unwrap();
        fs::write(backup_dir.join("server.js"), b"working server v1").unwrap();
        fs::create_dir_all(&staging_dir).unwrap();
        fs::write(staging_dir.join("partial.tmp"), b"incomplete").unwrap();

        recover_interrupted_rotations(&target_dir, "server.js");

        assert!(target_dir.join("server.js").exists(), "Target directory must be restored from backup");
        assert_eq!(fs::read_to_string(target_dir.join("server.js")).unwrap(), "working server v1");
        assert!(!backup_dir.exists(), "Backup directory should have been rotated to target");
        assert!(!staging_dir.exists(), "Partial staging directory must be swept");

        // Case B: target exists, leftover backup present
        fs::create_dir_all(&backup_dir).unwrap();
        fs::write(backup_dir.join("old.txt"), b"stale").unwrap();

        recover_interrupted_rotations(&target_dir, "server.js");

        assert!(target_dir.join("server.js").exists(), "Target directory must remain intact");
        assert!(!backup_dir.exists(), "Leftover backup directory must be wiped");

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_manifest_generation_update_detection_and_stub_rejection() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_manifest_lifecycle");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        // 1. Initial extraction of v1 archive
        let src_v1 = temp_dir.join("src_v1");
        fs::create_dir_all(&src_v1).unwrap();
        fs::write(src_v1.join("node.exe"), b"node binary version 1.0").unwrap();
        fs::write(src_v1.join("package.json"), b"{\"name\": \"dunnelens\"}").unwrap();

        let archive_v1 = temp_dir.join("node_v1.7z");
        sevenz_rust::compress_to_path(&src_v1, &archive_v1).unwrap();

        let target_dir = temp_dir.join("node");
        unpack_managed_archive_7z(&archive_v1, &target_dir, "node.exe", false).expect("Unpack v1 failed");

        // Manifest must exist and be valid
        let manifest_path = target_dir.join(".extraction_manifest.json");
        assert!(manifest_path.exists(), "Manifest must be written upon extraction");
        assert!(is_manifest_valid(&target_dir, &archive_v1, "node.exe"));

        // Fast path skips instantly
        assert!(unpack_managed_archive_7z(&archive_v1, &target_dir, "node.exe", false).is_ok());

        // 2. Update detection: archive changes to v2
        let src_v2 = temp_dir.join("src_v2");
        fs::create_dir_all(&src_v2).unwrap();
        fs::write(src_v2.join("node.exe"), b"node binary version 2.0 UPDATED").unwrap();
        fs::write(src_v2.join("package.json"), b"{\"name\": \"dunnelens-v2\"}").unwrap();

        let archive_v2 = temp_dir.join("node_v2.7z");
        sevenz_rust::compress_to_path(&src_v2, &archive_v2).unwrap();

        // Calling unpack with updated archive must detect hash mismatch and promote v2
        assert!(!is_manifest_valid(&target_dir, &archive_v2, "node.exe"), "Must detect archive hash mismatch");
        unpack_managed_archive_7z(&archive_v2, &target_dir, "node.exe", false).expect("Unpack v2 failed");

        assert_eq!(
            fs::read_to_string(target_dir.join("node.exe")).unwrap(),
            "node binary version 2.0 UPDATED",
            "Target runtime must be updated to v2"
        );
        assert!(is_manifest_valid(&target_dir, &archive_v2, "node.exe"));

        // 3. Stub file rejection: truncate critical binary to 0 bytes
        fs::write(target_dir.join("node.exe"), b"").unwrap();
        assert_eq!(fs::metadata(target_dir.join("node.exe")).unwrap().len(), 0);
        assert!(!is_manifest_valid(&target_dir, &archive_v2, "node.exe"), "0-byte stub must invalidate manifest");

        // Unpack heals the truncated binary
        unpack_managed_archive_7z(&archive_v2, &target_dir, "node.exe", false).expect("Re-unpack failed");
        assert!(fs::metadata(target_dir.join("node.exe")).unwrap().len() > 0, "Binary must be rehealed");

        // 4. Corrupted JSON manifest rejection
        fs::write(&manifest_path, b"{ broken json").unwrap();
        assert!(!is_manifest_valid(&target_dir, &archive_v2, "node.exe"), "Corrupted JSON must invalidate manifest");

        // Unpack heals the corrupted manifest
        unpack_managed_archive_7z(&archive_v2, &target_dir, "node.exe", false).expect("Re-unpack failed");
        assert!(is_manifest_valid(&target_dir, &archive_v2, "node.exe"), "Manifest must be regenerated");

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_validate_production_and_scratch_archives_unmodified() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let root = manifest_dir.parent().unwrap();
        let scratch_dir = root.join("scratch");
        let resources_dir = root.join("resources");

        let node_7z = scratch_dir.join("node.test.7z");
        let backend_7z = scratch_dir.join("backend.test.7z");
        let sidecar_7z = resources_dir.join("sidecar.7z");

        // Validate scratch node archive
        if node_7z.exists() {
            let meta_before = fs::metadata(&node_7z).unwrap();
            let res = validate_archive_entries(&node_7z, ArchiveLimits::node());
            assert!(res.is_ok(), "node.test.7z validation failed: {:?}", res.err());
            let meta_after = fs::metadata(&node_7z).unwrap();
            assert_eq!(meta_before.len(), meta_after.len(), "node.test.7z size modified!");
        }

        // Validate scratch backend archive
        if backend_7z.exists() {
            let meta_before = fs::metadata(&backend_7z).unwrap();
            let res = validate_archive_entries(&backend_7z, ArchiveLimits::backend());
            assert!(res.is_ok(), "backend.test.7z validation failed: {:?}", res.err());
            let meta_after = fs::metadata(&backend_7z).unwrap();
            assert_eq!(meta_before.len(), meta_after.len(), "backend.test.7z size modified!");
        }

        // Validate production sidecar archive structure and limits without modifying it
        if sidecar_7z.exists() {
            let meta_before = fs::metadata(&sidecar_7z).unwrap();
            let res = validate_archive_entries(&sidecar_7z, ArchiveLimits::sidecar());
            assert!(res.is_ok(), "resources/sidecar.7z validation failed: {:?}", res.err());
            let meta_after = fs::metadata(&sidecar_7z).unwrap();
            assert_eq!(meta_before.len(), meta_after.len(), "sidecar.7z size modified!");
        }
    }

    #[test]
    fn test_recover_interrupted_rotations_preserves_valid_backup_when_target_is_empty_or_broken() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_recovery_broken_target");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let target_dir = temp_dir.join("runtime");
        let backup_dir = temp_dir.join("runtime.backup");
        let staging_dir = temp_dir.join("runtime.staging");

        // Simulate interrupted promotion where target exists but has missing or broken binary,
        // and backup_dir holds the last valid runtime.
        fs::create_dir_all(&target_dir).unwrap();
        fs::write(target_dir.join("corrupted.tmp"), b"partial broken data").unwrap();

        fs::create_dir_all(&backup_dir).unwrap();
        fs::write(backup_dir.join("node.exe"), b"valid working node binary").unwrap();

        fs::create_dir_all(&staging_dir).unwrap();
        fs::write(staging_dir.join("partial.7z"), b"partial").unwrap();

        recover_interrupted_rotations(&target_dir, "node.exe");

        // The supervisor MUST NOT wipe backup; it must restore backup -> target!
        assert!(target_dir.join("node.exe").exists(), "Valid runtime must be restored to target");
        assert_eq!(
            fs::read_to_string(target_dir.join("node.exe")).unwrap(),
            "valid working node binary",
            "Restored runtime content must match the backup"
        );
        assert!(!backup_dir.exists(), "Backup directory should have been rotated to target");
        assert!(!staging_dir.exists(), "Leftover staging artifacts must be purged");

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    #[cfg(windows)]
    fn test_extraction_lock_case_and_slash_normalization() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_lock_case_norm");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        // Path representation 1: standard backslashes
        let p1 = temp_dir.clone();
        // Path representation 2: forward slashes, upper/lowercase variations
        let p2_str = temp_dir.to_string_lossy().replace('\\', "/").to_uppercase();
        let p2 = PathBuf::from(p2_str);

        let lock1 = ExtractionLock::acquire_with_timeout(&p1, "norm_test", Duration::from_secs(5))
            .expect("First acquire with path 1 should succeed");

        // Concurrent acquire on p2 (different casing and slashes, same folder) from another thread MUST time out
        let handle = thread::spawn(move || {
            ExtractionLock::acquire_with_timeout(&p2, "NORM_TEST", Duration::from_millis(150)).is_err()
        });

        let timed_out = handle.join().unwrap();
        assert!(timed_out, "Lock on normalized path variation must be recognized as held and time out");

        drop(lock1);
        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_validate_entry_name_forbidden_windows_chars_and_clock() {
        // Forbidden Win32 characters: < > " | ? * and control chars
        let forbidden = ["file<1>.txt", "pipe|cmd.js", "wild*card.dll", "test?mark.dat", "quote\"file.json"];
        for name in &forbidden {
            assert!(validate_entry_name(name).is_err(), "{:?} should be rejected", name);
        }

        // Control characters
        assert!(validate_entry_name("bad\x01file.txt").is_err());
        assert!(validate_entry_name("bad\x1Ffile.txt").is_err());

        // CLOCK$ device name
        assert!(validate_entry_name("CLOCK$").is_err());
        assert!(validate_entry_name("clock$").is_err());
        assert!(validate_entry_name("clock$.txt").is_err());
        assert!(validate_entry_name("sub/dir/clock$").is_err());
    }

    #[test]
    fn test_manifest_rejects_archive_name_mismatch() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_manifest_archive_mismatch");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src_dir = temp_dir.join("src");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join("node.exe"), b"mock node").unwrap();

        let archive_node = temp_dir.join("node.7z");
        sevenz_rust::compress_to_path(&src_dir, &archive_node).unwrap();

        let target_dir = temp_dir.join("node");
        unpack_managed_archive_7z(&archive_node, &target_dir, "node.exe", false).expect("Unpack node failed");
        assert!(is_manifest_valid(&target_dir, &archive_node, "node.exe"));

        // If someone passes a different archive path (e.g. backend.7z) against this target directory,
        // it must reject the fast-path due to archive name mismatch
        let archive_backend = temp_dir.join("backend.7z");
        sevenz_rust::compress_to_path(&src_dir, &archive_backend).unwrap();

        assert!(
            !is_manifest_valid(&target_dir, &archive_backend, "node.exe"),
            "Manifest created for node.7z must NOT validate for backend.7z"
        );

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_decompression_in_flight_stream_size_limit_rejection() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_stream_limits");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src_dir = temp_dir.join("src");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(src_dir.join("large_file.dat"), vec![b'X'; 50_000]).unwrap();

        let archive_path = temp_dir.join("payload.7z");
        sevenz_rust::compress_to_path(&src_dir, &archive_path).unwrap();

        let tight_single_limit = ArchiveLimits {
            max_entries: 100,
            max_uncompressed_bytes: 1_000_000,
            max_single_file_bytes: 10_000, // 10 KB limit vs 50 KB file
        };

        // Header check catches declared size
        assert!(validate_archive_entries(&archive_path, tight_single_limit).is_err());

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_extraction_lock_cross_process_mutual_exclusion() {
        if std::env::var("DUNNELENS_TEST_LOCK_CHILD").is_ok() {
            let lock_dir = PathBuf::from(std::env::var("DUNNELENS_CHILD_LOCK_DIR").unwrap());
            let timeout_ms: u64 = std::env::var("DUNNELENS_CHILD_TIMEOUT_MS").unwrap().parse().unwrap();
            let res = ExtractionLock::acquire_with_timeout(&lock_dir, "proc_lock", Duration::from_millis(timeout_ms));
            if res.is_ok() {
                std::process::exit(0);
            } else {
                std::process::exit(42);
            }
        }

        let temp_dir = std::env::temp_dir().join("dunnelens_test_lock_cross_proc");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let lock1 = ExtractionLock::acquire_with_timeout(&temp_dir, "proc_lock", Duration::from_secs(5))
            .expect("Parent should acquire lock");

        let current_exe = std::env::current_exe().expect("current_exe failed");

        // Spawn child process while parent holds lock (short timeout 150ms -> must fail with code 42)
        let status1 = Command::new(&current_exe)
            .args(["--exact", "desktop::tests::test_extraction_lock_cross_process_mutual_exclusion"])
            .env("DUNNELENS_TEST_LOCK_CHILD", "1")
            .env("DUNNELENS_CHILD_LOCK_DIR", temp_dir.to_string_lossy().to_string())
            .env("DUNNELENS_CHILD_TIMEOUT_MS", "150")
            .status()
            .expect("Failed to execute child process");
        assert_eq!(status1.code(), Some(42), "Child process should fail to acquire lock while parent holds it");

        // Drop parent lock; child process with longer timeout must succeed (code 0)
        drop(lock1);

        let status2 = Command::new(&current_exe)
            .args(["--exact", "desktop::tests::test_extraction_lock_cross_process_mutual_exclusion"])
            .env("DUNNELENS_TEST_LOCK_CHILD", "1")
            .env("DUNNELENS_CHILD_LOCK_DIR", temp_dir.to_string_lossy().to_string())
            .env("DUNNELENS_CHILD_TIMEOUT_MS", "3000")
            .status()
            .expect("Failed to execute child process");
        assert_eq!(status2.code(), Some(0), "Child process should acquire lock after parent released it");

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_lock_file_name_normalization() {
        assert_eq!(lock_file_name("NORM_TEST"), lock_file_name("norm_test"));
        assert_eq!(lock_file_name("sidecar"), ".sidecar.lock");
        assert_eq!(lock_file_name("../evil name"), ".___evil_name.lock");
    }

    // --- Launch token ---

    #[test]
    fn test_launch_token_format_and_uniqueness() {
        let a = generate_launch_token().expect("token generation");
        let b = generate_launch_token().expect("token generation");
        assert_eq!(a.as_str().len(), 64);
        assert!(is_valid_launch_token(a.as_str()));
        assert!(a.as_str().bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)));
        assert_ne!(a.as_str(), b.as_str(), "two launches must not share a token");
        assert!(!format!("{:?}", a).contains(a.as_str()), "Debug output must redact the token");
    }

    #[test]
    fn test_is_valid_launch_token_rejects_bad_formats() {
        let good = "0123456789abcdef".repeat(4);
        assert!(is_valid_launch_token(&good));
        assert!(!is_valid_launch_token(""));
        assert!(!is_valid_launch_token(&good[..63]));
        assert!(!is_valid_launch_token(&format!("{}0", good)));
        assert!(!is_valid_launch_token(&good.to_uppercase()));
        let mut quote = good.clone();
        quote.replace_range(0..1, "\"");
        assert!(!is_valid_launch_token(&quote));
        let mut g = good.clone();
        g.replace_range(10..11, "g");
        assert!(!is_valid_launch_token(&g));
    }

    #[test]
    fn test_hex_lower_encoding() {
        assert_eq!(hex_lower(&[0x00, 0x0f, 0xa0, 0xff]), "000fa0ff");
        assert_eq!(hex_lower(&[]), "");
    }

    #[test]
    fn test_build_bootstrap_script_shape() {
        let token = "ab".repeat(32);
        let look = WindowLook { platform: "macos", vibrancy: true };
        let script = build_bootstrap_script(51234, 8765, &token, look).unwrap();
        let payload = format!(
            "{{ nodePort: 51234, sidecarPort: 8765, token: \"{}\", platform: \"macos\", vibrancy: true }}",
            token
        );
        assert!(script.contains(&format!("sessionStorage.setItem('dunnelens_ports', JSON.stringify({}))", payload)));
        assert!(script.contains(&format!("window.__DUNNELENS__ = Object.freeze({})", payload)));
        assert!(script.contains("new CustomEvent('dunnelens:ready'"));
        assert!(build_bootstrap_script(1, 2, "not-a-token", look).is_err());
        assert!(build_bootstrap_script(1, 2, &format!("{}\"", &token[..63]), look).is_err());
        let bad = WindowLook { platform: "mac\"os", vibrancy: false };
        assert!(build_bootstrap_script(1, 2, &token, bad).is_err());
        let plain = build_bootstrap_script(1, 2, &token, WindowLook { platform: "linux", vibrancy: false }).unwrap();
        assert!(plain.contains("platform: \"linux\", vibrancy: false"));
    }

    // --- pids.json verification ---

    fn ident(pid: u32, name: &str, exe: Option<&str>, start: u64) -> ProcessIdentity {
        ProcessIdentity { pid, name: name.into(), exe: exe.map(String::from), start_time: start }
    }

    fn live(name: &str, exe: Option<&str>, start: u64) -> LiveProcessInfo {
        LiveProcessInfo { name: name.into(), exe: exe.map(String::from), start_time: start }
    }

    #[test]
    fn test_parse_pids_file_legacy_and_new_formats() {
        let legacy = parse_pids_file(r#"{"sidecar_pid": 111, "node_pid": 222}"#).unwrap();
        assert_eq!(legacy.sidecar_pid, Some(111));
        assert_eq!(legacy.node_pid, Some(222));
        assert!(legacy.sidecar.is_none() && legacy.node.is_none());

        let new = PidsFile {
            sidecar_pid: Some(111),
            node_pid: Some(222),
            sidecar: Some(ident(111, "python", Some("/venv/bin/python"), 1_700_000_000)),
            node: Some(ident(222, "node", None, 1_700_000_005)),
        };
        let json = serde_json::to_string(&new).unwrap();
        assert!(json.contains("\"sidecar_pid\":111"), "legacy fields must still be written");
        assert_eq!(parse_pids_file(&json).unwrap(), new);

        assert!(parse_pids_file("{ broken").is_none());
        assert_eq!(parse_pids_file("{}").unwrap(), PidsFile::default());
    }

    #[test]
    fn test_legacy_pids_entries_are_never_killed() {
        let legacy = parse_pids_file(r#"{"sidecar_pid": 111, "node_pid": 222}"#).unwrap();
        let targets = verified_stale_pids(&legacy, |_| Some(live("node", Some("/bin/node"), 1)));
        assert!(targets.is_empty(), "unverifiable legacy PIDs must not be killed");
    }

    #[test]
    fn test_verified_stale_pids_decisions() {
        let pids = PidsFile {
            sidecar_pid: Some(111),
            node_pid: Some(222),
            sidecar: Some(ident(111, "python", Some("/venv/bin/python"), 1000)),
            node: Some(ident(222, "node", Some("/rt/node"), 2000)),
        };

        // Both alive and matching -> both killed.
        let all = verified_stale_pids(&pids, |pid| match pid {
            111 => Some(live("python", Some("/venv/bin/python"), 1000)),
            222 => Some(live("node", Some("/rt/node"), 2001)),
            _ => None,
        });
        assert_eq!(all, vec![111, 222]);

        // Dead -> dropped.
        assert!(verified_stale_pids(&pids, |_| None).is_empty());

        // PID reused by an unrelated process (different start time) -> dropped.
        let reused = verified_stale_pids(&pids, |pid| match pid {
            111 => Some(live("python", Some("/venv/bin/python"), 5000)),
            222 => Some(live("node", Some("/rt/node"), 2000)),
            _ => None,
        });
        assert_eq!(reused, vec![222]);

        // Same start time but a different executable -> dropped.
        let other_exe = verified_stale_pids(&pids, |pid| match pid {
            111 => Some(live("python", Some("/usr/bin/python"), 1000)),
            222 => Some(live("explorer", Some("/rt/node"), 2000)),
            _ => None,
        });
        assert!(other_exe.is_empty());
    }

    #[test]
    fn test_process_identity_matches_edge_cases() {
        let rec = ident(42, "node", Some("/rt/node"), 1000);
        assert!(process_identity_matches(&rec, &live("node", Some("/rt/node"), 1000)));
        assert!(process_identity_matches(&rec, &live("node", Some("/rt/node"), 999)));
        assert!(!process_identity_matches(&rec, &live("node", Some("/rt/node"), 1002)));
        // Recorded a path but the live path is unreadable -> cannot verify.
        assert!(!process_identity_matches(&rec, &live("node", None, 1000)));
        // No path recorded: name + start time suffice.
        let no_exe = ident(42, "node", None, 1000);
        assert!(process_identity_matches(&no_exe, &live("node", Some("/anything"), 1000)));
        assert!(!process_identity_matches(&no_exe, &live("bash", None, 1000)));
        // Incomplete records never match.
        assert!(!process_identity_matches(&ident(42, "node", None, 0), &live("node", None, 0)));
        assert!(!process_identity_matches(&ident(42, "", None, 1000), &live("", None, 1000)));
        assert!(!process_identity_matches(&ident(0, "node", None, 1000), &live("node", None, 1000)));
    }

    #[test]
    fn test_verified_stale_pids_never_targets_self() {
        let me = std::process::id();
        let pids = PidsFile {
            sidecar_pid: Some(me),
            node_pid: None,
            sidecar: Some(ident(me, "x", None, 10)),
            node: None,
        };
        assert!(verified_stale_pids(&pids, |_| Some(live("x", None, 10))).is_empty());
    }

    #[test]
    fn test_capture_and_lookup_own_process_identity() {
        let me = std::process::id();
        let recorded = capture_process_identity(me).expect("must capture own process identity");
        assert_eq!(recorded.pid, me);
        let now_live = lookup_live_process(me).expect("own process must be live");
        assert!(process_identity_matches(&recorded, &now_live), "own process must verify as ours");
        let pids = PidsFile { sidecar_pid: Some(me), node_pid: None, sidecar: Some(recorded), node: None };
        let json = serde_json::to_string(&pids).unwrap();
        assert!(parse_pids_file(&json).is_some());
    }

    // --- Manifest per-file hashes ---

    #[test]
    fn test_verify_file_hashes_detects_tampering() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_verify_file_hashes");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(temp_dir.join("dunnelens-sidecar")).unwrap();
        fs::write(temp_dir.join("server.js"), b"console.log('hi')").unwrap();
        fs::write(temp_dir.join("dunnelens-sidecar").join("dunnelens-sidecar.exe"), b"bin").unwrap();

        let checks = vec![
            CriticalFileCheck { relative_path: "server.js".into(), min_size: 1, is_directory: false },
            CriticalFileCheck { relative_path: "dunnelens-sidecar.exe".into(), min_size: 1, is_directory: false },
            CriticalFileCheck { relative_path: "dunnelens-sidecar".into(), min_size: 0, is_directory: true },
        ];
        let hashes = collect_file_hashes(&temp_dir, &checks).unwrap();
        assert_eq!(hashes.len(), 2, "directories are not hashed");
        assert_eq!(hashes[1].relative_path, "dunnelens-sidecar/dunnelens-sidecar.exe");
        assert_eq!(hashes[0].sha256, compute_sha256(b"console.log('hi')"));
        assert!(verify_file_hashes(&temp_dir, &hashes).is_ok());

        // Same-size content change -> SHA mismatch.
        fs::write(temp_dir.join("server.js"), b"console.log('HI')").unwrap();
        assert!(verify_file_hashes(&temp_dir, &hashes).unwrap_err().contains("SHA-256 mismatch"));
        fs::write(temp_dir.join("server.js"), b"console.log('hi')").unwrap();

        // Size change.
        fs::write(temp_dir.join("dunnelens-sidecar").join("dunnelens-sidecar.exe"), b"binary").unwrap();
        assert!(verify_file_hashes(&temp_dir, &hashes).unwrap_err().contains("size mismatch"));

        // Missing file, empty list and traversal paths are rejected.
        fs::remove_file(temp_dir.join("server.js")).unwrap();
        assert!(verify_file_hashes(&temp_dir, &hashes[..1]).is_err());
        assert!(verify_file_hashes(&temp_dir, &[]).is_err());
        let evil = FileHash { relative_path: "../outside".into(), size: 0, sha256: String::new() };
        assert!(verify_file_hashes(&temp_dir, &[evil]).is_err());

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_manifest_records_hashes_and_reextracts_on_tamper() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_manifest_hashes");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src = temp_dir.join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("server.js"), b"require('./app').listen()").unwrap();
        fs::write(src.join("package.json"), b"{\"name\": \"backend\"}").unwrap();
        let archive = temp_dir.join("backend.7z");
        sevenz_rust::compress_to_path(&src, &archive).unwrap();

        let target = temp_dir.join("backend");
        unpack_managed_archive_7z(&archive, &target, "server.js", false).expect("unpack");

        let manifest: ExtractionManifest = serde_json::from_str(
            &fs::read_to_string(target.join(".extraction_manifest.json")).unwrap()
        ).unwrap();
        assert_eq!(manifest.version, MANIFEST_VERSION);
        let paths: Vec<&str> = manifest.file_hashes.iter().map(|h| h.relative_path.as_str()).collect();
        assert!(paths.contains(&"server.js") && paths.contains(&"package.json"));
        assert!(is_manifest_valid(&target, &archive, "server.js"));
        assert!(verify_extracted_runtime(&target, "server.js").is_ok());

        // Same-size tamper of the entry point: size checks pass, hash check must not.
        fs::write(target.join("server.js"), b"require('./evil').listen()").unwrap();
        assert!(!is_manifest_valid(&target, &archive, "server.js"));
        assert!(verify_extracted_runtime(&target, "server.js").is_err(), "no-archive path must also catch it");

        // Unpack re-extracts and heals.
        unpack_managed_archive_7z(&archive, &target, "server.js", false).expect("re-unpack");
        assert_eq!(fs::read(target.join("server.js")).unwrap(), b"require('./app').listen()");
        assert!(is_manifest_valid(&target, &archive, "server.js"));

        let _ = wipe_dir(&temp_dir);
    }

    #[test]
    fn test_v1_manifest_without_hashes_is_rejected() {
        let temp_dir = std::env::temp_dir().join("dunnelens_test_manifest_v1");
        let _ = wipe_dir(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        let src = temp_dir.join("src");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("node.exe"), b"node binary").unwrap();
        let archive = temp_dir.join("node.7z");
        sevenz_rust::compress_to_path(&src, &archive).unwrap();
        let target = temp_dir.join("node");
        unpack_managed_archive_7z(&archive, &target, "node.exe", false).expect("unpack");

        // Downgrade the manifest to the old v1 shape (no file_hashes).
        let manifest_path = target.join(".extraction_manifest.json");
        let mut v: serde_json::Value = serde_json::from_str(&fs::read_to_string(&manifest_path).unwrap()).unwrap();
        v["version"] = serde_json::json!(1);
        v.as_object_mut().unwrap().remove("file_hashes");
        fs::write(&manifest_path, serde_json::to_string(&v).unwrap()).unwrap();
        assert!(!is_manifest_valid(&target, &archive, "node.exe"));
        assert!(verify_extracted_runtime(&target, "node.exe").is_err());

        // v2 shape with the hash list stripped is also rejected.
        v["version"] = serde_json::json!(MANIFEST_VERSION);
        fs::write(&manifest_path, serde_json::to_string(&v).unwrap()).unwrap();
        assert!(verify_extracted_runtime(&target, "node.exe").is_err());

        // Re-extraction upgrades it to v2.
        unpack_managed_archive_7z(&archive, &target, "node.exe", false).expect("re-unpack");
        assert!(verify_extracted_runtime(&target, "node.exe").is_ok());

        let _ = wipe_dir(&temp_dir);
    }
}
