//! Where the reading models live (Settings → Models → Model folder; docs/MODEL_FOLDER.md).
//!
//! The models are about 4.6 GB. By default they sit in `<data dir>/models`, which for the Mac App
//! Store build is the sandbox container on the boot disk. The user can choose another folder; the
//! shell keeps that choice in `<data dir>/model-folder.json` (on macOS with a security-scoped
//! bookmark, which is what lets the sandboxed app open the folder again at the next launch) and
//! passes the folder to both children as `DUNNELENS_MODEL_DIR`.
//!
//! - **At launch** the folder is, in order: `$DUNNELENS_MODEL_DIR` (dev), the saved choice, the
//!   default. A saved folder that is not there (a disk not connected) is never created or filled:
//!   the shell asks first (`ask_when_missing`).
//! - **Choosing a folder** moves the models already downloaded into it (copy, then delete the old
//!   copies), with progress the Settings page polls. The children read the folder when they start,
//!   so a change takes effect after a restart.
//! - Node reaches this over its stdio, like the keychain bridge: one `__DUNNELENS_SHELL__ {json}`
//!   line out, one `{"channel":"shell",…}` line back. The webview gets no new IPC permission.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

pub const SHELL_SENTINEL: &str = "__DUNNELENS_SHELL__";
const SETTING_FILE: &str = "model-folder.json";
/// A model folder has this file (resourceManager.js writes it with the first download).
const MODEL_MARKER: &str = "manifest.lock.json";
/// Where models go inside a chosen folder that already holds other things.
pub const SUBFOLDER: &str = "DunneLens Models";
/// Room to leave on the target disk beyond the models themselves.
const SPARE_BYTES: u64 = 512 * 1024 * 1024;

// ── the saved choice ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    /// The model folder itself.
    pub path: PathBuf,
    /// The folder the user picked (`path`, or its parent when the models went into `SUBFOLDER`).
    #[serde(default)]
    pub chosen: Option<PathBuf>,
    /// macOS: a security-scoped bookmark of `chosen`, hex.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bookmark: Option<String>,
}

fn setting_path(data_dir: &Path) -> PathBuf {
    data_dir.join(SETTING_FILE)
}

pub fn read_saved(data_dir: &Path) -> Option<Saved> {
    let text = fs::read_to_string(setting_path(data_dir)).ok()?;
    let saved: Saved = serde_json::from_str(&text).ok()?;
    saved.path.is_absolute().then_some(saved)
}

pub fn write_saved(data_dir: &Path, saved: &Saved) -> Result<(), String> {
    let tmp = data_dir.join(format!("{SETTING_FILE}.tmp"));
    let body = serde_json::to_vec_pretty(saved).map_err(|e| e.to_string())?;
    fs::write(&tmp, body).map_err(|e| format!("Cannot save the model folder setting: {e}"))?;
    fs::rename(&tmp, setting_path(data_dir)).map_err(|e| format!("Cannot save the model folder setting: {e}"))
}

pub fn clear_saved(data_dir: &Path) -> Result<(), String> {
    match fs::remove_file(setting_path(data_dir)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Cannot reset the model folder setting: {e}")),
    }
}

pub fn default_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("models")
}

// ── launch ───────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// `$DUNNELENS_MODEL_DIR`: the setting cannot change it.
    Env,
    Saved,
    Default,
}

#[derive(Debug, PartialEq)]
pub enum Resolved {
    Ready { dir: PathBuf, source: Source },
    /// The saved folder is not there. Nothing may create or fill it.
    Missing { path: PathBuf },
}

/// The model folder for this launch. `open` gains access to a saved folder (the bookmark on macOS)
/// and says where it is now.
pub fn resolve(data_dir: &Path, env: Option<PathBuf>, open: impl Fn(&Saved) -> Option<PathBuf>) -> Resolved {
    if let Some(dir) = env {
        return Resolved::Ready { dir, source: Source::Env };
    }
    match read_saved(data_dir) {
        Some(saved) => match open(&saved) {
            Some(dir) if dir.is_dir() => {
                if dir != saved.path {
                    remember_moved(data_dir, &saved, &dir);
                }
                Resolved::Ready { dir, source: Source::Saved }
            }
            _ => Resolved::Missing { path: saved.path },
        },
        None => Resolved::Ready { dir: default_dir(data_dir), source: Source::Default },
    }
}

/// The saved folder was renamed or moved on its disk and the bookmark found it at `dir`: save the
/// new place, with a fresh bookmark, so Settings shows it and a later launch does not depend on the
/// old bookmark still resolving. Best effort: the folder is usable this launch either way.
fn remember_moved(data_dir: &Path, saved: &Saved, dir: &Path) {
    let depth = saved
        .chosen
        .as_ref()
        .and_then(|c| saved.path.strip_prefix(c).ok())
        .map_or(0, |rel| rel.components().count());
    let chosen = dir.ancestors().nth(depth).unwrap_or(dir).to_path_buf();
    let bookmark = make_bookmark(&chosen).or_else(|| saved.bookmark.clone());
    let _ = write_saved(data_dir, &Saved { path: dir.to_path_buf(), chosen: Some(chosen), bookmark });
}

// ── choosing a folder ────────────────────────────────────────────────────────

/// The model folder for a folder the user picked: the folder itself when it is empty or already a
/// model folder, otherwise `SUBFOLDER` inside it, so the models never mix with other files.
pub fn target_for(chosen: &Path) -> PathBuf {
    let empty = fs::read_dir(chosen)
        .map(|mut it| it.all(|e| e.map(|e| e.file_name() == ".DS_Store").unwrap_or(false)))
        .unwrap_or(false);
    if empty || chosen.join(MODEL_MARKER).is_file() {
        chosen.to_path_buf()
    } else {
        chosen.join(SUBFOLDER)
    }
}

/// Refuses a move that would copy a folder into itself or delete what it copies.
pub fn check_move(from: &Path, to: &Path) -> Result<(), String> {
    let canon = |p: &Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let (a, b) = (canon(from), canon(to));
    if a == b {
        return Err("The models are already in that folder.".into());
    }
    if b.starts_with(&a) || a.starts_with(&b) {
        return Err("Choose a folder that is neither inside the current model folder nor contains it.".into());
    }
    Ok(())
}

/// One file to move, relative to the model folder.
#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    pub rel: PathBuf,
    pub bytes: u64,
    /// Already in the target with the same size: only the old copy is deleted.
    pub present: bool,
}

/// What a move from `from` to `to` copies. Finder's `.DS_Store` files stay behind.
pub fn plan(from: &Path, to: &Path) -> Result<Vec<Item>, String> {
    let mut out = vec![];
    if !from.is_dir() {
        return Ok(out);
    }
    let mut stack = vec![PathBuf::new()];
    while let Some(rel_dir) = stack.pop() {
        let entries = fs::read_dir(from.join(&rel_dir)).map_err(|e| format!("Cannot read {:?}: {e}", from.join(&rel_dir)))?;
        for entry in entries.flatten() {
            let name = entry.file_name();
            if name == ".DS_Store" {
                continue;
            }
            let rel = rel_dir.join(&name);
            let meta = fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
            if meta.is_dir() {
                stack.push(rel);
            } else if meta.is_file() {
                let present = fs::metadata(to.join(&rel)).map(|m| m.is_file() && m.len() == meta.len()).unwrap_or(false);
                out.push(Item { rel, bytes: meta.len(), present });
            }
        }
    }
    out.sort_by(|a, b| a.rel.cmp(&b.rel));
    Ok(out)
}

/// Bytes free on the disk holding `dir` (unknown elsewhere than Unix).
#[cfg(unix)]
pub fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return None;
    }
    Some(st.f_bavail as u64 * st.f_frsize as u64)
}

#[cfg(not(unix))]
pub fn free_bytes(_dir: &Path) -> Option<u64> {
    None
}

/// Copies every planned file into `to`, runs `commit` (which records the new folder), then
/// deletes the old copies and the folders they leave empty (never `from` itself). If the copy or
/// `commit` fails, nothing is deleted from `from` and the files this copy created in `to` are
/// removed again, so the folder the app will open at the next launch always holds the models.
/// `copied` counts bytes as they are written.
pub fn run_move(
    from: &Path,
    to: &Path,
    items: &[Item],
    copied: &AtomicU64,
    commit: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|e| format!("Cannot create {to:?}: {e}"))?;
    let mut created: Vec<PathBuf> = vec![];
    let result = (|| -> Result<(), String> {
        let mut buf = vec![0u8; 4 * 1024 * 1024];
        for item in items {
            if item.present {
                copied.fetch_add(item.bytes, Ordering::Relaxed);
                continue;
            }
            let src = from.join(&item.rel);
            let dst = to.join(&item.rel);
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("Cannot create {parent:?}: {e}"))?;
            }
            let part = dst.with_file_name(format!(
                "{}.dlpart",
                dst.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
            ));
            created.push(part.clone());
            let mut input = fs::File::open(&src).map_err(|e| format!("Cannot read {src:?}: {e}"))?;
            let mut output = fs::File::create(&part).map_err(|e| format!("Cannot write {part:?}: {e}"))?;
            loop {
                let n = input.read(&mut buf).map_err(|e| format!("Cannot read {src:?}: {e}"))?;
                if n == 0 {
                    break;
                }
                output.write_all(&buf[..n]).map_err(|e| format!("Cannot write {part:?}: {e}"))?;
                copied.fetch_add(n as u64, Ordering::Relaxed);
            }
            output.sync_all().map_err(|e| format!("Cannot write {part:?}: {e}"))?;
            drop(output);
            fs::rename(&part, &dst).map_err(|e| format!("Cannot write {dst:?}: {e}"))?;
            created.pop();
            created.push(dst);
        }
        Ok(())
    })()
    .and_then(|()| commit());
    if let Err(e) = result {
        for path in created.iter().rev() {
            let _ = fs::remove_file(path);
        }
        return Err(e);
    }
    for item in items {
        let _ = fs::remove_file(from.join(&item.rel));
    }
    prune_empty_dirs(from, from);
    Ok(())
}

/// Removes empty folders under `dir` (and `dir` itself unless it is `keep`).
fn prune_empty_dirs(dir: &Path, keep: &Path) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                prune_empty_dirs(&entry.path(), keep);
            }
        }
    }
    if dir != keep {
        let _ = fs::remove_file(dir.join(".DS_Store"));
        let _ = fs::remove_dir(dir);
    }
}

// ── macOS: security-scoped bookmarks ────────────────────────────────────────

/// A security-scoped bookmark for a folder the user just picked (the open panel has granted
/// access). Outside the sandbox it works too and costs nothing.
#[cfg(target_os = "macos")]
pub fn make_bookmark(dir: &Path) -> Option<String> {
    use objc2_foundation::{NSString, NSURLBookmarkCreationOptions, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&dir.to_string_lossy()));
    let data = url
        .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
            NSURLBookmarkCreationOptions::WithSecurityScope,
            None,
            None,
        )
        .ok()?;
    Some(data.to_vec().iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(not(target_os = "macos"))]
pub fn make_bookmark(_dir: &Path) -> Option<String> {
    None
}

/// Opens a saved folder: on macOS resolves the bookmark and starts access to it for the rest of
/// this process (the children inherit the sandbox when they start); elsewhere, the path.
pub fn open_saved(saved: &Saved) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    if let Some(hex) = &saved.bookmark {
        use objc2::runtime::Bool;
        use objc2_foundation::{NSData, NSURLBookmarkResolutionOptions, NSURL};
        let bytes: Option<Vec<u8>> =
            (0..hex.len()).step_by(2).map(|i| hex.get(i..i + 2).and_then(|b| u8::from_str_radix(b, 16).ok())).collect();
        if let Some(bytes) = bytes {
            let data = NSData::with_bytes(&bytes);
            let mut stale = Bool::NO;
            // SAFETY: `stale` is a valid pointer for the call.
            let url = unsafe {
                NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
                    &data,
                    NSURLBookmarkResolutionOptions::WithSecurityScope,
                    None,
                    &mut stale,
                )
            };
            if let Ok(url) = url {
                // SAFETY: plain Objective-C calls on a valid NSURL. Access is never stopped: the
                // folder is in use until the app quits.
                unsafe {
                    url.startAccessingSecurityScopedResource();
                }
                if let (Some(chosen), Some(now)) = (&saved.chosen, url.path()) {
                    // The folder may have been renamed or moved on its disk: follow it.
                    let now = PathBuf::from(now.to_string());
                    let rel = saved.path.strip_prefix(chosen).map(Path::to_path_buf).unwrap_or_default();
                    return Some(now.join(rel));
                }
            }
        }
    }
    Some(saved.path.clone())
}

// ── this run ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobStatus {
    /// idle, moving, done or failed.
    pub state: &'static str,
    pub target: Option<PathBuf>,
    pub copied: u64,
    pub total: u64,
    pub error: Option<String>,
}

struct Run {
    data_dir: PathBuf,
    dir: PathBuf,
    source: Source,
    job: JobStatus,
    copied: Arc<AtomicU64>,
}

static RUN: Mutex<Option<Run>> = Mutex::new(None);

/// Records the folder this launch uses (called by the supervisor before the children start).
pub fn set_active(data_dir: &Path, dir: &Path, source: Source) {
    *RUN.lock().unwrap_or_else(|p| p.into_inner()) = Some(Run {
        data_dir: data_dir.to_path_buf(),
        dir: dir.to_path_buf(),
        source,
        job: JobStatus { state: "idle", ..Default::default() },
        copied: Arc::new(AtomicU64::new(0)),
    });
}

fn status_json() -> serde_json::Value {
    let guard = RUN.lock().unwrap_or_else(|p| p.into_inner());
    let Some(run) = guard.as_ref() else {
        return serde_json::json!({ "ok": false, "code": "NOT_READY", "error": "The model folder is not set up yet." });
    };
    let mut job = run.job.clone();
    if job.state == "moving" {
        job.copied = run.copied.load(Ordering::Relaxed);
    }
    serde_json::json!({
        "ok": true,
        "dir": run.dir,
        "source": run.source,
        "defaultDir": default_dir(&run.data_dir),
        "job": job,
    })
}

/// Starts moving the models into `target`. `saved` is what to remember once the move is done
/// (None: the default folder, so the setting is cleared).
fn start_move(target: PathBuf, saved: Option<Saved>) -> Result<(), String> {
    let (from, data_dir, copied) = {
        let mut guard = RUN.lock().unwrap_or_else(|p| p.into_inner());
        let run = guard.as_mut().ok_or("The model folder is not set up yet.")?;
        if run.source == Source::Env {
            return Err("The model folder is set by DUNNELENS_MODEL_DIR, which this setting cannot change.".into());
        }
        if matches!(run.job.state, "moving" | "done") {
            return Err("A model folder change is already under way. Restart DunneLens to finish it.".into());
        }
        check_move(&run.dir, &target)?;
        (run.dir.clone(), run.data_dir.clone(), Arc::clone(&run.copied))
    };
    let items = plan(&from, &target)?;
    let total: u64 = items.iter().map(|i| i.bytes).sum();
    let needed: u64 = items.iter().filter(|i| !i.present).map(|i| i.bytes).sum();
    let probe = target.ancestors().find(|p| p.exists()).unwrap_or(&target);
    if let Some(free) = free_bytes(probe) {
        if free < needed + SPARE_BYTES {
            return Err(format!(
                "That disk has {:.1} GB free; the models need {:.1} GB.",
                free as f64 / 1e9,
                (needed + SPARE_BYTES) as f64 / 1e9
            ));
        }
    }
    copied.store(0, Ordering::Relaxed);
    {
        let mut guard = RUN.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(run) = guard.as_mut() {
            run.job = JobStatus { state: "moving", target: Some(target.clone()), copied: 0, total, error: None };
        }
    }
    std::thread::spawn(move || {
        let result = run_move(&from, &target, &items, &copied, || match &saved {
            Some(s) => write_saved(&data_dir, s),
            None => clear_saved(&data_dir),
        });
        let mut guard = RUN.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(run) = guard.as_mut() {
            run.job.copied = copied.load(Ordering::Relaxed);
            match result {
                Ok(()) => run.job.state = "done",
                Err(e) => {
                    eprintln!("[ModelFolder] move failed: {e}");
                    run.job.state = "failed";
                    run.job.error = Some(e);
                }
            }
        }
    });
    Ok(())
}

// ── the Node bridge ──────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct Request {
    id: u64,
    op: String,
}

fn reply(id: u64, mut body: serde_json::Value) -> String {
    body["id"] = id.into();
    body["channel"] = "shell".into();
    body.to_string()
}

fn fail(id: u64, code: &str, message: &str) -> String {
    reply(id, serde_json::json!({ "ok": false, "code": code, "error": message }))
}

/// Handles one request from Node (the text after `SHELL_SENTINEL`). Runs on a worker thread: a
/// folder picker blocks until the user answers.
pub fn handle_request(app: &tauri::AppHandle, payload: &str) -> String {
    let Ok(req) = serde_json::from_str::<Request>(payload.trim()) else {
        return fail(0, "BAD_REQUEST", "malformed shell request");
    };
    match req.op.as_str() {
        "model-folder" => reply(req.id, status_json()),
        "choose-model-folder" => {
            use tauri_plugin_dialog::DialogExt;
            let Some(picked) = app
                .dialog()
                .file()
                .set_title("Choose a folder for the reading models")
                .set_can_create_directories(true)
                .blocking_pick_folder()
            else {
                return fail(req.id, "CANCELLED", "No folder was chosen.");
            };
            let Ok(chosen) = picked.into_path() else {
                return fail(req.id, "BAD_REQUEST", "That folder cannot be used.");
            };
            let target = target_for(&chosen);
            let saved = Saved { path: target.clone(), bookmark: make_bookmark(&chosen), chosen: Some(chosen) };
            match start_move(target, Some(saved)) {
                Ok(()) => reply(req.id, status_json()),
                Err(e) => fail(req.id, "REFUSED", &e),
            }
        }
        "default-model-folder" => {
            let target = {
                let guard = RUN.lock().unwrap_or_else(|p| p.into_inner());
                match guard.as_ref() {
                    Some(run) => default_dir(&run.data_dir),
                    None => return fail(req.id, "NOT_READY", "The model folder is not set up yet."),
                }
            };
            match start_move(target, None) {
                Ok(()) => reply(req.id, status_json()),
                Err(e) => fail(req.id, "REFUSED", &e),
            }
        }
        "restart" => {
            let moving = RUN.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|r| r.job.state == "moving");
            if moving {
                return fail(req.id, "BUSY", "The models are still being moved.");
            }
            let app = app.clone();
            std::thread::spawn(move || {
                // Let the reply reach Node first.
                std::thread::sleep(std::time::Duration::from_millis(300));
                app.request_restart();
            });
            reply(req.id, serde_json::json!({ "ok": true }))
        }
        _ => fail(req.id, "BAD_REQUEST", "unknown shell op"),
    }
}

// ── a saved folder that is not there ─────────────────────────────────────────

/// What the user decided about a missing saved folder.
pub enum MissingChoice {
    Use(PathBuf, Source),
}

/// Asks until the folder is back, another is chosen, or the default is accepted. Runs on the
/// supervisor thread, before the children start, so nothing downloads in the meantime.
pub fn ask_when_missing(app: &tauri::AppHandle, data_dir: &Path, missing: &Path) -> MissingChoice {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
    const CHOOSE: &str = "Choose Folder…";
    const DEFAULT: &str = "Use Default Folder";
    const RETRY: &str = "Try Again";
    loop {
        let message = format!(
            "DunneLens keeps its reading models in “{}”, which is not available.\n\n\
             If it is on a disk that is not connected, connect the disk and choose Try Again. \
             Use Default Folder keeps the models on this Mac's own disk; they then have to be downloaded again (about 4.6 GB).",
            missing.display()
        );
        let answer = app
            .dialog()
            .message(message)
            .title("Model folder not found")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::YesNoCancelCustom(CHOOSE.into(), DEFAULT.into(), RETRY.into()))
            .blocking_show_with_result();
        let label = match answer {
            MessageDialogResult::Custom(s) => s,
            MessageDialogResult::Yes => CHOOSE.into(),
            MessageDialogResult::No => DEFAULT.into(),
            _ => RETRY.into(),
        };
        match label.as_str() {
            CHOOSE => {
                let picked = app
                    .dialog()
                    .file()
                    .set_title("Choose a folder for the reading models")
                    .set_can_create_directories(true)
                    .blocking_pick_folder()
                    .and_then(|p| p.into_path().ok());
                if let Some(chosen) = picked {
                    let target = target_for(&chosen);
                    let saved = Saved { path: target.clone(), bookmark: make_bookmark(&chosen), chosen: Some(chosen) };
                    if write_saved(data_dir, &saved).is_ok() {
                        return MissingChoice::Use(target, Source::Saved);
                    }
                }
            }
            DEFAULT => {
                let _ = clear_saved(data_dir);
                return MissingChoice::Use(default_dir(data_dir), Source::Default);
            }
            _ => {
                if let Resolved::Ready { dir, source } = resolve(data_dir, None, open_saved) {
                    return MissingChoice::Use(dir, source);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dl-model-folder-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn write(path: &Path, bytes: &[u8]) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn launch_precedence_env_then_saved_then_default() {
        let data = temp("precedence");
        let open = |s: &Saved| Some(s.path.clone());
        assert_eq!(resolve(&data, None, open), Resolved::Ready { dir: data.join("models"), source: Source::Default });

        let chosen = data.join("elsewhere");
        fs::create_dir_all(&chosen).unwrap();
        write_saved(&data, &Saved { path: chosen.clone(), chosen: Some(chosen.clone()), bookmark: None }).unwrap();
        assert_eq!(resolve(&data, None, open), Resolved::Ready { dir: chosen.clone(), source: Source::Saved });

        let env = PathBuf::from("/env/models");
        assert_eq!(resolve(&data, Some(env.clone()), open), Resolved::Ready { dir: env, source: Source::Env });

        clear_saved(&data).unwrap();
        clear_saved(&data).unwrap(); // twice is fine
        assert!(read_saved(&data).is_none());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_renamed_folder_is_followed_and_saved_again() {
        let data = temp("renamed");
        let picked = data.join("Archive");
        let models = picked.join(SUBFOLDER);
        write_saved(&data, &Saved { path: models.clone(), chosen: Some(picked.clone()), bookmark: Some("00".into()) }).unwrap();
        // The bookmark finds the picked folder under its new name.
        let renamed = data.join("Archive 2");
        fs::create_dir_all(renamed.join(SUBFOLDER)).unwrap();
        let open = |s: &Saved| Some(renamed.join(s.path.strip_prefix(s.chosen.as_ref().unwrap()).unwrap()));
        assert_eq!(resolve(&data, None, open), Resolved::Ready { dir: renamed.join(SUBFOLDER), source: Source::Saved });
        let saved = read_saved(&data).unwrap();
        assert_eq!(saved.path, renamed.join(SUBFOLDER));
        assert_eq!(saved.chosen, Some(renamed.clone()));
        assert!(saved.bookmark.is_some());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_missing_saved_folder_is_reported_and_never_created() {
        let data = temp("missing");
        // Must be absolute on this platform: a relative saved path is ignored, not "missing".
        let gone = PathBuf::from(if cfg!(windows) { r"Q:\dl-no-such-disk\DunneLens Models" } else { "/Volumes/dl-no-such-disk/DunneLens Models" });
        write_saved(&data, &Saved { path: gone.clone(), chosen: None, bookmark: None }).unwrap();
        assert_eq!(resolve(&data, None, open_saved), Resolved::Missing { path: gone.clone() });
        assert!(!gone.exists());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_damaged_or_relative_setting_means_the_default() {
        let data = temp("damaged");
        fs::write(data.join(SETTING_FILE), "{not json").unwrap();
        assert!(read_saved(&data).is_none());
        fs::write(data.join(SETTING_FILE), r#"{"path":"relative/models"}"#).unwrap();
        assert!(read_saved(&data).is_none());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn target_uses_an_empty_or_model_folder_else_a_subfolder() {
        let root = temp("target");
        let empty = root.join("empty");
        fs::create_dir_all(&empty).unwrap();
        write(&empty.join(".DS_Store"), b"x");
        assert_eq!(target_for(&empty), empty);

        let models = root.join("models");
        write(&models.join(MODEL_MARKER), b"{}");
        write(&models.join("kokoro/a.bin"), b"x");
        assert_eq!(target_for(&models), models);

        let busy = root.join("Documents");
        write(&busy.join("notes.txt"), b"x");
        assert_eq!(target_for(&busy), busy.join(SUBFOLDER));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_the_same_or_a_nested_folder() {
        let root = temp("nested");
        let a = root.join("a");
        fs::create_dir_all(a.join("b")).unwrap();
        assert!(check_move(&a, &a).is_err());
        assert!(check_move(&a, &a.join("b")).is_err());
        assert!(check_move(&a.join("b"), &a).is_err());
        assert!(check_move(&a, &root.join("c")).is_ok());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn moves_the_models_and_leaves_nothing_behind() {
        let root = temp("move");
        let from = root.join("from");
        let to = root.join("to");
        write(&from.join(MODEL_MARKER), b"{\"m\":1}");
        write(&from.join("sentence_transformers/bge/model.bin"), &vec![7u8; 9 * 1024 * 1024]);
        write(&from.join("kokoro/voice.pt"), b"voice");
        write(&from.join(".DS_Store"), b"finder");
        // Already in the target with the same size: not copied again.
        write(&to.join("kokoro/voice.pt"), b"voice");

        let items = plan(&from, &to).unwrap();
        assert_eq!(items.len(), 3, "{items:?}");
        assert!(items.iter().any(|i| i.rel == Path::new("kokoro/voice.pt") && i.present));
        let copied = AtomicU64::new(0);
        run_move(&from, &to, &items, &copied, || {
            // The new folder is recorded while the old copies still exist.
            assert!(from.join("kokoro/voice.pt").is_file(), "commit runs before anything is deleted");
            Ok(())
        })
        .unwrap();

        assert_eq!(copied.load(Ordering::Relaxed), items.iter().map(|i| i.bytes).sum::<u64>());
        assert_eq!(fs::read(to.join("sentence_transformers/bge/model.bin")).unwrap().len(), 9 * 1024 * 1024);
        assert_eq!(fs::read_to_string(to.join(MODEL_MARKER)).unwrap(), "{\"m\":1}");
        assert!(from.is_dir(), "the old folder itself stays");
        let left: Vec<_> = fs::read_dir(&from).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(left, vec![std::ffi::OsString::from(".DS_Store")], "only Finder's file is left");
        assert!(!to.join("kokoro/voice.pt.dlpart").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_copy_keeps_the_old_models_and_removes_the_new_copies() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp("fail");
        let from = root.join("from");
        let to = root.join("to");
        write(&from.join("a.bin"), b"first");
        write(&from.join("b.bin"), b"second");
        let items = plan(&from, &to).unwrap();
        fs::create_dir_all(&to).unwrap();
        // b.bin cannot be read: the copy fails after a.bin.
        fs::set_permissions(from.join("b.bin"), fs::Permissions::from_mode(0o000)).unwrap();
        let err = run_move(&from, &to, &items, &AtomicU64::new(0), || Ok(())).unwrap_err();
        fs::set_permissions(from.join("b.bin"), fs::Permissions::from_mode(0o644)).unwrap();
        assert!(err.contains("b.bin"), "{err}");
        assert!(from.join("a.bin").is_file() && from.join("b.bin").is_file(), "nothing deleted from the old folder");
        assert!(!to.join("a.bin").exists(), "the partial copy is removed");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_failed_save_of_the_new_folder_keeps_the_old_models() {
        let root = temp("commitfail");
        let from = root.join("from");
        let to = root.join("to");
        write(&from.join("a.bin"), b"first");
        write(&from.join("b.bin"), b"second");
        write(&to.join("b.bin"), b"second"); // already there: not the move's to remove
        let items = plan(&from, &to).unwrap();
        let err = run_move(&from, &to, &items, &AtomicU64::new(0), || Err("Cannot save the setting".into())).unwrap_err();
        assert!(err.contains("Cannot save"), "{err}");
        assert!(from.join("a.bin").is_file() && from.join("b.bin").is_file(), "nothing deleted from the old folder");
        assert!(!to.join("a.bin").exists(), "the new copy is removed");
        assert!(to.join("b.bin").is_file(), "a file that was already there stays");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn replies_carry_the_shell_channel() {
        let r: serde_json::Value = serde_json::from_str(&fail(7, "BAD_REQUEST", "x")).unwrap();
        assert_eq!((r["id"].as_u64(), r["channel"].as_str(), r["ok"].as_bool()), (Some(7), Some("shell"), Some(false)));
    }
}
