//! Reading state the tablet/phone reader keeps on the device: which chapters of the Lens Reading
//! were opened and read. A bundle's snapshots are read-only (docs/BUNDLE_FORMAT.md), so the
//! companion stores the device's own marks beside them and lays them over the snapshots it
//! serves. The Reader then behaves as on the desktop: chapters show "Opened"/"Read", "Mark as
//! read" sticks, and the book resumes at the last chapter touched.
//!
//! The desktop API is the contract, as for the snapshots:
//! - `POST /api/smart-chapters/:id/progress` with `{ status: "opened" | "read" | "unread" }`
//!   answers `{ success, id, status, read_at, opened_at }` (backend/routes/smartChapterRoutes.js);
//! - `GET /api/books/:id/resume-target` answers `{ smartChapterId, sequence, title, timestamp }`,
//!   or `{ smartChapterId: null }` (backend/routes/bookRoutes.js).
//!
//! Only fields the device has set are laid over a snapshot, so a chapter read on the desktop
//! before the bundle was made stays read until it is marked unread here.
//!
//! Shared with the desktop build (like `bundle_store`) only so its tests run there.
#![cfg_attr(desktop, allow(dead_code))]

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{json, Map, Value};

const FILE: &str = "chapters.json";
const BOOK_LIST: &str = "/api/smart-chapters/book/";
const CHAPTER: &str = "/api/smart-chapters/";

#[derive(Debug, PartialEq, Eq)]
pub enum ProgressError {
    BadId,
    BadStatus,
    NotSaved,
}

impl std::fmt::Display for ProgressError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            ProgressError::BadId => "Missing chapter id.",
            ProgressError::BadStatus => "invalid_status",
            ProgressError::NotSaved => "Could not save reading progress.",
        })
    }
}

pub struct ReadingProgress {
    file: PathBuf,
    /// smart chapter id -> `{ "opened_at"?: string, "read_at"?: string | null }`
    chapters: Mutex<Map<String, Value>>,
}

/// A chapter id as the desktop makes them: ASCII letters, digits, `-` and `_`.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 120 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// A chapter's own value for `key` ("read_at"), from either spelling the API uses.
fn field(chapter: &Value, snake: &str, camel: &str) -> Value {
    match chapter.get(snake).filter(|v| !v.is_null()) {
        Some(v) => v.clone(),
        None => chapter.get(camel).cloned().unwrap_or(Value::Null),
    }
}

/// What the desktop's `toISOString()` writes, so timestamps from both sides compare as text.
pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

impl ReadingProgress {
    pub fn open(dir: PathBuf) -> Self {
        let file = dir.join(FILE);
        let chapters = fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        ReadingProgress { file, chapters: Mutex::new(chapters) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Map<String, Value>> {
        self.chapters.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Records a mark, as `smartChapterRepository.markOpened/markRead/markUnread` do on the desktop.
    /// `snapshot` is the chapter as the bundle has it, if it does.
    pub fn record(&self, id: &str, body: &[u8], snapshot: Option<&Value>, now: &str) -> Result<Value, ProgressError> {
        if !valid_id(id) {
            return Err(ProgressError::BadId);
        }
        let status = serde_json::from_slice::<Value>(body)
            .ok()
            .and_then(|v| v.get("status").and_then(Value::as_str).map(str::to_owned))
            .filter(|s| matches!(s.as_str(), "opened" | "read" | "unread"))
            .ok_or(ProgressError::BadStatus)?;
        let base = snapshot.cloned().unwrap_or(Value::Null);
        let mut chapters = self.lock();
        let mut chapter = base.clone();
        overlay_one(&mut chapter, chapters.get(id));
        let entry = chapters.entry(id.to_owned()).or_insert_with(|| json!({}));
        match status.as_str() {
            // COALESCE(opened_at, now): the first opening counts.
            "opened" => {
                if field(&chapter, "opened_at", "openedAt").is_null() {
                    entry["opened_at"] = json!(now);
                }
            }
            "read" => entry["read_at"] = json!(now),
            _ => entry["read_at"] = Value::Null, // "unread"
        }
        let saved = Value::Object(chapters.clone());
        overlay_one(&mut chapter, chapters.get(id));
        drop(chapters);
        self.save(&saved)?;
        Ok(json!({
            "success": true,
            "id": id,
            "status": base.get("status").cloned().unwrap_or(json!("generated")),
            "read_at": field(&chapter, "read_at", "readAt"),
            "opened_at": field(&chapter, "opened_at", "openedAt"),
        }))
    }

    /// Writes the whole map through a temporary file, so a crash never leaves half a file.
    fn save(&self, all: &Value) -> Result<(), ProgressError> {
        let dir = self.file.parent().ok_or(ProgressError::NotSaved)?;
        fs::create_dir_all(dir).map_err(|_| ProgressError::NotSaved)?;
        let tmp = self.file.with_extension("json.tmp");
        let bytes = serde_json::to_vec(all).map_err(|_| ProgressError::NotSaved)?;
        fs::write(&tmp, bytes).map_err(|_| ProgressError::NotSaved)?;
        fs::rename(&tmp, &self.file).map_err(|_| ProgressError::NotSaved)
    }

    /// Lays the device's marks over a snapshot the reader is about to serve. Other paths pass through.
    pub fn overlay_response(&self, bare_path: &str, bytes: Vec<u8>) -> Vec<u8> {
        let list = bare_path.strip_prefix(BOOK_LIST).is_some_and(|id| !id.is_empty() && !id.contains('/'));
        let single = !list && bare_path.strip_prefix(CHAPTER).is_some_and(|id| !id.is_empty() && !id.contains('/'));
        if !list && !single {
            return bytes;
        }
        let Ok(mut doc) = serde_json::from_slice::<Value>(&bytes) else { return bytes };
        let chapters = self.lock();
        if chapters.is_empty() {
            return bytes;
        }
        if list {
            if let Some(items) = doc.get_mut("chapters").and_then(Value::as_array_mut) {
                for ch in items {
                    let id = ch.get("id").and_then(Value::as_str).map(str::to_owned);
                    if let Some(id) = id {
                        overlay_one(ch, chapters.get(&id));
                    }
                }
            }
        } else if let Some(ch) = doc.get_mut("smartChapter") {
            let id = ch.get("id").and_then(Value::as_str).map(str::to_owned);
            if let Some(id) = id {
                overlay_one(ch, chapters.get(&id));
            }
        }
        serde_json::to_vec(&doc).unwrap_or(bytes)
    }

    /// `GET /api/books/:id/resume-target`, from the book's chapter list (already overlaid):
    /// the generated chapter read or opened most recently.
    pub fn resume_target(list: Option<&[u8]>) -> Value {
        let doc = list.and_then(|b| serde_json::from_slice::<Value>(b).ok()).unwrap_or(Value::Null);
        let best = doc
            .get("chapters")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|ch| ch.get("status").and_then(Value::as_str) == Some("generated"))
            .filter_map(|ch| {
                let read = field(ch, "read_at", "readAt");
                let touched = if read.is_null() { field(ch, "opened_at", "openedAt") } else { read };
                touched.as_str().map(|t| (t.to_owned(), ch))
            })
            .max_by(|a, b| a.0.cmp(&b.0));
        match best {
            Some((timestamp, ch)) => json!({
                "smartChapterId": ch.get("id").cloned().unwrap_or(Value::Null),
                "sequence": ch.get("sequence").cloned().unwrap_or(Value::Null),
                "title": ch.get("title").cloned().unwrap_or(Value::Null),
                "timestamp": timestamp,
            }),
            None => json!({ "smartChapterId": null }),
        }
    }
}

/// Sets each field the device has marked, in both spellings the API uses.
fn overlay_one(chapter: &mut Value, marks: Option<&Value>) {
    let (Some(obj), Some(marks)) = (chapter.as_object_mut(), marks.and_then(Value::as_object)) else { return };
    for (snake, camel) in [("opened_at", "openedAt"), ("read_at", "readAt")] {
        if let Some(v) = marks.get(snake) {
            obj.insert(snake.to_owned(), v.clone());
            obj.insert(camel.to_owned(), v.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dl-progress-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn list() -> Vec<u8> {
        serde_json::to_vec(&json!({ "chapters": [
            { "id": "sc-1", "sequence": 1, "title": "One", "status": "generated", "read_at": "2026-11-01T10:00:00.000Z", "readAt": "2026-11-01T10:00:00.000Z" },
            { "id": "sc-2", "sequence": 2, "title": "Two", "status": "generated" },
            { "id": "sc-3", "sequence": 3, "title": "Three", "status": "failed" },
        ]}))
        .unwrap()
    }

    #[test]
    fn marks_are_laid_over_snapshots_and_survive_a_restart() {
        let dir = temp_dir("restart");
        let p = ReadingProgress::open(dir.clone());
        let r = p.record("sc-2", br#"{"status":"opened"}"#, Some(&json!({ "id": "sc-2", "status": "generated" })), "2026-12-01T09:00:00.000Z").unwrap();
        assert_eq!(r["opened_at"], "2026-12-01T09:00:00.000Z");
        assert_eq!(r["read_at"], Value::Null);
        assert_eq!(r["status"], "generated");

        let p = ReadingProgress::open(dir.clone()); // as after the app restarts
        let out: Value = serde_json::from_slice(&p.overlay_response("/api/smart-chapters/book/b1", list())).unwrap();
        assert_eq!(out["chapters"][1]["openedAt"], "2026-12-01T09:00:00.000Z");
        assert_eq!(out["chapters"][1]["opened_at"], "2026-12-01T09:00:00.000Z");
        // Untouched on the device: the desktop's read mark stays.
        assert_eq!(out["chapters"][0]["readAt"], "2026-11-01T10:00:00.000Z");

        let one = serde_json::to_vec(&json!({ "smartChapter": { "id": "sc-2", "content": "x" } })).unwrap();
        let out: Value = serde_json::from_slice(&p.overlay_response("/api/smart-chapters/sc-2", one)).unwrap();
        assert_eq!(out["smartChapter"]["openedAt"], "2026-12-01T09:00:00.000Z");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn opened_keeps_the_first_opening_and_unread_clears_a_desktop_read() {
        let dir = temp_dir("unread");
        let p = ReadingProgress::open(dir.clone());
        let snap = json!({ "id": "sc-1", "status": "generated", "opened_at": "2026-11-01T09:00:00.000Z", "read_at": "2026-11-01T10:00:00.000Z" });
        let r = p.record("sc-1", br#"{"status":"opened"}"#, Some(&snap), "2026-12-01T09:00:00.000Z").unwrap();
        assert_eq!(r["opened_at"], "2026-11-01T09:00:00.000Z");
        let r = p.record("sc-1", br#"{"status":"unread"}"#, Some(&snap), "2026-12-01T09:05:00.000Z").unwrap();
        assert_eq!(r["read_at"], Value::Null);
        let out: Value = serde_json::from_slice(&p.overlay_response("/api/smart-chapters/book/b1", list())).unwrap();
        assert_eq!(out["chapters"][0]["readAt"], Value::Null);
        assert_eq!(out["chapters"][0]["read_at"], Value::Null);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn resume_target_is_the_latest_touched_generated_chapter() {
        let dir = temp_dir("resume");
        let p = ReadingProgress::open(dir.clone());
        assert_eq!(ReadingProgress::resume_target(Some(&list()))["smartChapterId"], "sc-1");
        p.record("sc-2", br#"{"status":"read"}"#, None, "2026-12-01T09:00:00.000Z").unwrap();
        p.record("sc-3", br#"{"status":"read"}"#, None, "2026-12-02T09:00:00.000Z").unwrap(); // not generated
        let overlaid = p.overlay_response("/api/smart-chapters/book/b1", list());
        let t = ReadingProgress::resume_target(Some(&overlaid));
        assert_eq!(t["smartChapterId"], "sc-2");
        assert_eq!(t["sequence"], 2);
        assert_eq!(t["timestamp"], "2026-12-01T09:00:00.000Z");
        assert_eq!(ReadingProgress::resume_target(None), json!({ "smartChapterId": null }));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bad_requests_and_other_paths_change_nothing() {
        let dir = temp_dir("bad");
        let p = ReadingProgress::open(dir.clone());
        assert_eq!(p.record("../x", br#"{"status":"read"}"#, None, "t"), Err(ProgressError::BadId));
        assert_eq!(p.record("sc-1", br#"{"status":"done"}"#, None, "t"), Err(ProgressError::BadStatus));
        assert_eq!(p.record("sc-1", b"not json", None, "t"), Err(ProgressError::BadStatus));
        assert!(!dir.join(FILE).exists());
        p.record("sc-1", br#"{"status":"read"}"#, None, "t").unwrap();
        let prov = b"{\"smartChapter\":{\"id\":\"sc-1\"}}".to_vec();
        assert_eq!(p.overlay_response("/api/smart-chapters/sc-1/provenance", prov.clone()), prov);
        assert_eq!(p.overlay_response("/api/books/b1", prov.clone()), prov);
        let _ = fs::remove_dir_all(&dir);
    }
}
