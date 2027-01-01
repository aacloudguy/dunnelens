//! `.dunnelens` bundles on the device (Phase 5.2; format in docs/BUNDLE_FORMAT.md).
//!
//! A bundle is a zip of JSON snapshots of the desktop API's read endpoints plus `manifest.json`.
//! `BundleStore` verifies a bundle exactly as `verifyBundle()` does on the desktop, stores it under
//! a directory named by a hash of the book id, and answers `GET /api/...` with the stored bytes.
//! Zip entry names are never used as file-system paths: only names listed in the manifest and
//! matching `api/NNNNN.json` are read, and they are written under fixed names.
//!
//! Platform-neutral on purpose, so `cargo test` on the desktop covers what the iOS app relies on.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const FORMAT: &str = "dunnelens-bundle";
pub const FORMAT_VERSION: u32 = 1;
/// Limits that keep a hostile or corrupt zip from filling the device.
pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_FILES: usize = 20_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BookRef {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileRef {
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: String,
    pub format_version: u32,
    pub app_version: Option<String>,
    pub created_at: Option<String>,
    pub book: BookRef,
    pub paths: BTreeMap<String, String>,
    pub files: Vec<FileRef>,
}

#[derive(Debug, PartialEq)]
pub enum BundleError {
    /// Not a bundle, or a malformed one. The message is safe to show.
    Invalid(String),
    /// A newer (or older) format than this app reads.
    Version(u32),
    /// A file does not match its hash.
    Hash(String),
    TooLarge,
    Io(String),
}

impl std::fmt::Display for BundleError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BundleError::Invalid(m) => write!(f, "Not a valid DunneLens bundle: {}", m),
            BundleError::Version(v) => write!(f, "This bundle uses format version {}, which this app cannot read. Update DunneLens.", v),
            BundleError::Hash(n) => write!(f, "The bundle is damaged: {} does not match its checksum.", n),
            BundleError::TooLarge => write!(f, "The bundle is too large to open."),
            BundleError::Io(m) => write!(f, "Could not store the bundle: {}", m),
        }
    }
}

fn is_snapshot_name(name: &str) -> bool {
    let b = name.as_bytes();
    name.len() == 14 && name.starts_with("api/") && name.ends_with(".json") && b[4..9].iter().all(|c| c.is_ascii_digit())
}

fn hex_sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

fn read_entry(zip: &mut zip::ZipArchive<Cursor<&[u8]>>, name: &str, total: &mut u64) -> Result<Vec<u8>, BundleError> {
    let mut file = zip.by_name(name).map_err(|_| BundleError::Invalid(format!("{} is missing", name)))?;
    if file.size() > MAX_FILE_BYTES {
        return Err(BundleError::TooLarge);
    }
    let mut buf = Vec::with_capacity(file.size() as usize);
    // Read at most one byte past the limit, so a lying header cannot inflate past it.
    (&mut file).take(MAX_FILE_BYTES + 1).read_to_end(&mut buf).map_err(|e| BundleError::Invalid(e.to_string()))?;
    if buf.len() as u64 > MAX_FILE_BYTES {
        return Err(BundleError::TooLarge);
    }
    *total += buf.len() as u64;
    if *total > MAX_TOTAL_BYTES {
        return Err(BundleError::TooLarge);
    }
    Ok(buf)
}

/// Checks a bundle and returns its manifest and snapshot files (by manifest name).
pub fn verify(bytes: &[u8]) -> Result<(Manifest, HashMap<String, Vec<u8>>), BundleError> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| BundleError::Invalid("not a zip file".into()))?;
    let mut total = 0u64;
    let manifest_bytes = read_entry(&mut zip, "manifest.json", &mut total)?;
    let manifest: Manifest =
        serde_json::from_slice(&manifest_bytes).map_err(|e| BundleError::Invalid(format!("manifest: {}", e)))?;
    if manifest.format != FORMAT {
        return Err(BundleError::Invalid("wrong format".into()));
    }
    if manifest.format_version != FORMAT_VERSION {
        return Err(BundleError::Version(manifest.format_version));
    }
    if manifest.files.len() > MAX_FILES {
        return Err(BundleError::TooLarge);
    }
    if manifest.book.id.is_empty() {
        return Err(BundleError::Invalid("no book id".into()));
    }
    let mut files = HashMap::new();
    for f in &manifest.files {
        if !is_snapshot_name(&f.name) {
            return Err(BundleError::Invalid(format!("unexpected file name {}", f.name)));
        }
        let data = read_entry(&mut zip, &f.name, &mut total)?;
        if hex_sha256(&data) != f.sha256.to_ascii_lowercase() {
            return Err(BundleError::Hash(f.name.clone()));
        }
        files.insert(f.name.clone(), data);
    }
    for (path, name) in &manifest.paths {
        if !path.starts_with("/api/") || !files.contains_key(name) {
            return Err(BundleError::Invalid(format!("path {} has no file", path)));
        }
    }
    Ok((manifest, files))
}

struct Stored {
    dir: PathBuf,
    manifest: Manifest,
}

/// The bundles imported on this device, under `root` (the app's data directory + "bundles").
pub struct BundleStore {
    root: PathBuf,
    index: Mutex<Option<Vec<Stored>>>,
    /// Imports and removals run one at a time: the same file can arrive twice at once (the
    /// platform's Opened event and the inbox sweep), and both replace the book's folder.
    writes: Mutex<()>,
}

/// Gives each import its own temporary folder.
static INCOMING: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

impl BundleStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into(), index: Mutex::new(None), writes: Mutex::new(()) }
    }

    fn dir_for(&self, book_id: &str) -> PathBuf {
        self.root.join(&hex_sha256(book_id.as_bytes())[..24])
    }

    fn load(&self) -> Vec<Stored> {
        let mut out = Vec::new();
        let Ok(entries) = fs::read_dir(&self.root) else { return out };
        // Imports in this process name their folders `.incoming-<hash>-<pid>-<n>`.
        let ours = format!("-{}-", std::process::id());
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                // `.incoming-*` folders are imports still being written. One from another process
                // was cut off (the app was closed or killed mid-import) and would stay forever.
                if let Some(rest) = name.strip_prefix(".incoming-") {
                    if !rest.contains(&ours) {
                        let _ = fs::remove_dir_all(e.path());
                    }
                }
                continue;
            }
            let dir = e.path();
            let Ok(bytes) = fs::read(dir.join("manifest.json")) else { continue };
            if let Ok(manifest) = serde_json::from_slice::<Manifest>(&bytes) {
                out.push(Stored { dir, manifest });
            }
        }
        out.sort_by(|a, b| a.manifest.book.title.to_lowercase().cmp(&b.manifest.book.title.to_lowercase()));
        out
    }

    fn with_index<T>(&self, f: impl FnOnce(&[Stored]) -> T) -> T {
        let mut guard = self.index.lock().unwrap_or_else(|p| p.into_inner());
        if guard.is_none() {
            *guard = Some(self.load());
        }
        f(guard.as_deref().unwrap_or(&[]))
    }

    fn invalidate(&self) {
        *self.index.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }

    /// Verifies and stores a bundle, replacing an earlier copy of the same book.
    pub fn import(&self, bytes: &[u8]) -> Result<BookRef, BundleError> {
        let (manifest, files) = verify(bytes)?;
        let io = |e: std::io::Error| BundleError::Io(e.to_string());
        let _writing = self.writes.lock().unwrap_or_else(|p| p.into_inner());
        fs::create_dir_all(&self.root).map_err(io)?;
        let final_dir = self.dir_for(&manifest.book.id);
        let n = INCOMING.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let tmp = self.root.join(format!(".incoming-{}-{}-{n}", &hex_sha256(bytes)[..12], std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let written = (|| -> Result<(), BundleError> {
            fs::create_dir_all(tmp.join("api")).map_err(io)?;
            for (name, data) in &files {
                fs::write(tmp.join(name), data).map_err(io)?;
            }
            fs::write(tmp.join("manifest.json"), serde_json::to_vec(&manifest).map_err(|e| BundleError::Io(e.to_string()))?).map_err(io)?;
            let _ = fs::remove_dir_all(&final_dir);
            fs::rename(&tmp, &final_dir).map_err(io)
        })();
        if written.is_err() {
            let _ = fs::remove_dir_all(&tmp);
        }
        self.invalidate();
        written.map(|()| manifest.book)
    }

    /// Imports a bundle file handed to the app ("Open in DunneLens" from Files or AirDrop).
    /// The size is checked before the file is read, so a huge file is never loaded.
    pub fn import_file(&self, path: &Path) -> Result<BookRef, BundleError> {
        let io = |e: std::io::Error| BundleError::Io(e.to_string());
        if fs::metadata(path).map_err(io)?.len() > MAX_TOTAL_BYTES {
            return Err(BundleError::TooLarge);
        }
        self.import(&fs::read(path).map_err(io)?)
    }

    pub fn books(&self) -> Vec<BookRef> {
        self.with_index(|idx| idx.iter().map(|s| s.manifest.book.clone()).collect())
    }

    pub fn remove(&self, book_id: &str) -> bool {
        let _writing = self.writes.lock().unwrap_or_else(|p| p.into_inner());
        let dir = self.dir_for(book_id);
        let existed = dir.join("manifest.json").exists();
        let _ = fs::remove_dir_all(&dir);
        self.invalidate();
        existed
    }

    /// The stored JSON for `GET path` (path plus query, as the web UI requests it), if any.
    /// `/api/books` merges the library entries of every stored bundle.
    pub fn get(&self, path: &str) -> Option<Vec<u8>> {
        if path == "/api/books" {
            return Some(self.merged_books());
        }
        self.with_index(|idx| {
            idx.iter()
                .find_map(|s| s.manifest.paths.get(path).map(|name| s.dir.join(name)))
                .and_then(|p| fs::read(p).ok())
        })
    }

    fn merged_books(&self) -> Vec<u8> {
        let books: Vec<serde_json::Value> = self.with_index(|idx| {
            idx.iter()
                .filter_map(|s| {
                    let name = s.manifest.paths.get("/api/books")?;
                    let doc: serde_json::Value = serde_json::from_slice(&fs::read(s.dir.join(name)).ok()?).ok()?;
                    doc.get("books")?.as_array()?.first().cloned()
                })
                .collect()
        });
        serde_json::to_vec(&serde_json::json!({ "books": books })).unwrap_or_else(|_| b"{\"books\":[]}".to_vec())
    }

    pub fn root(&self) -> &Path {
        &self.root
    }
}

/// The id between `prefix` and `suffix` in a request path (`/api/books/<id>/resume-target`), or
/// None when the path does not have that shape or the id is empty. A path such as
/// `/api/books/resume-target`, whose prefix and suffix overlap, is None, never a panic.
pub fn route_id<'a>(path: &'a str, prefix: &str, suffix: &str) -> Option<&'a str> {
    let id = path.strip_prefix(prefix)?.strip_suffix(suffix)?;
    if id.is_empty() || id.contains('/') {
        None
    } else {
        Some(id)
    }
}

/// The answer for a path that a bundle may lack because it was made before the desktop sent it:
/// `/api/books/<id>/annotations` (highlights and notes, chunk 4b) is none,
/// `/api/books/<id>/glossary` (the book's abbreviations) is not available,
/// `/api/books/<id>/names` (the book's names) is not available,
/// `/api/books/<id>/references` (the works it cites) is not available,
/// `/api/smart-chapters/<id>/key-items` (key terms and figures) is not available,
/// `/api/smart-chapters/<id>/distilled` (the distilled version) is none, and
/// `/api/smart-chapters/<id>/source-coverage` (Compare's unlinked passages) is not available, so
/// the page can say to send the book again. Every other missing path stays "not in the bundle".
pub fn optional_snapshot(path: &str) -> Option<serde_json::Value> {
    if route_id(path, "/api/books/", "/annotations").is_some() {
        return Some(serde_json::json!({ "annotations": [] }));
    }
    if route_id(path, "/api/books/", "/glossary").is_some()
        || route_id(path, "/api/books/", "/names").is_some()
        || route_id(path, "/api/books/", "/references").is_some()
    {
        return Some(serde_json::json!({ "available": false, "entries": [] }));
    }
    if route_id(path, "/api/smart-chapters/", "/key-items").is_some() {
        return Some(serde_json::json!({ "available": false, "terms": [], "figures": [] }));
    }
    if let Some(id) = route_id(path, "/api/smart-chapters/", "/distilled") {
        return Some(serde_json::json!({
            "available": false, "smart_chapter_id": id, "state": "none", "running": false, "error": null, "distilled": null
        }));
    }
    if route_id(path, "/api/smart-chapters/", "/source-coverage").is_some() {
        return Some(serde_json::json!({ "available": false, "checked": false, "passages": [] }));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn route_id_never_panics_and_needs_an_id() {
        assert_eq!(route_id("/api/books/b1/resume-target", "/api/books/", "/resume-target"), Some("b1"));
        assert_eq!(route_id("/api/bundles/b1", "/api/bundles/", ""), Some("b1"));
        // Prefix and suffix overlap: slicing by lengths used to panic here.
        assert_eq!(route_id("/api/books/resume-target", "/api/books/", "/resume-target"), None);
        assert_eq!(route_id("/api/smart-chapters/progress", "/api/smart-chapters/", "/progress"), None);
        assert_eq!(route_id("/api/books//resume-target", "/api/books/", "/resume-target"), None);
        assert_eq!(route_id("/api/bundles/", "/api/bundles/", ""), None);
        assert_eq!(route_id("/api/books/a/b/resume-target", "/api/books/", "/resume-target"), None);
        assert_eq!(route_id("/api/books/b1", "/api/books/", "/resume-target"), None);
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dl-bundle-{}-{}-{}", tag, std::process::id(), hex_sha256(tag.as_bytes()).get(..6).unwrap_or("x")));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// Builds a bundle the way bundleService.js does.
    fn make_bundle(book_id: &str, title: &str, docs: &[(&str, &str)], tamper: Option<&str>, version: u32) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        let mut zip = zip::ZipWriter::new(&mut buf);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let mut files = Vec::new();
        let mut paths = BTreeMap::new();
        for (i, (path, body)) in docs.iter().enumerate() {
            let name = format!("api/{:05}.json", i + 1);
            let stored = if tamper == Some(path) { "{\"tampered\":true}" } else { body };
            zip.start_file(&name, opts).unwrap();
            zip.write_all(stored.as_bytes()).unwrap();
            files.push(FileRef { name: name.clone(), bytes: body.len() as u64, sha256: hex_sha256(body.as_bytes()) });
            paths.insert(path.to_string(), name);
        }
        let manifest = Manifest {
            format: FORMAT.into(),
            format_version: version,
            app_version: Some("1.2.0".into()),
            created_at: None,
            book: BookRef { id: book_id.into(), title: title.into(), author: None },
            paths,
            files,
        };
        zip.start_file("manifest.json", opts).unwrap();
        zip.write_all(&serde_json::to_vec(&manifest).unwrap()).unwrap();
        zip.finish().unwrap();
        buf.into_inner()
    }

    fn sample(book_id: &str, title: &str) -> Vec<u8> {
        let book = format!("{{\"book\":{{\"id\":\"{}\",\"title\":\"{}\"}}}}", book_id, title);
        let list = format!("{{\"books\":[{{\"id\":\"{}\",\"title\":\"{}\"}}]}}", book_id, title);
        let books_path = format!("/api/books/{}", book_id);
        make_bundle(book_id, title, &[(books_path.as_str(), book.as_str()), ("/api/books", list.as_str())], None, 1)
    }

    #[test]
    fn verify_accepts_a_good_bundle() {
        let (m, files) = verify(&sample("b1", "One")).unwrap();
        assert_eq!(m.book.id, "b1");
        assert_eq!(files.len(), 2);
    }

    #[test]
    fn verify_rejects_tampering_versions_and_junk() {
        let bad = make_bundle("b1", "One", &[("/api/books/b1", "{}")], Some("/api/books/b1"), 1);
        assert!(matches!(verify(&bad), Err(BundleError::Hash(_))));
        let v2 = make_bundle("b1", "One", &[("/api/books/b1", "{}")], None, 2);
        assert_eq!(verify(&v2).unwrap_err(), BundleError::Version(2));
        assert!(matches!(verify(b"not a zip"), Err(BundleError::Invalid(_))));
    }

    #[test]
    fn verify_rejects_entry_names_that_could_escape() {
        for name in ["../../etc/passwd", "api/../x.json", "/api/00001.json", "api/0001.json", "api/00001.json/x"] {
            assert!(!is_snapshot_name(name), "{} accepted", name);
        }
        assert!(is_snapshot_name("api/00001.json"));
    }

    #[test]
    fn store_imports_serves_merges_replaces_and_removes() {
        let root = temp_dir("store");
        let store = BundleStore::new(root.join("bundles"));
        assert_eq!(store.get("/api/books").unwrap(), b"{\"books\":[]}".to_vec());
        store.import(&sample("b1", "Bravo")).unwrap();
        store.import(&sample("b2", "Alpha")).unwrap();
        let titles: Vec<String> = store.books().into_iter().map(|b| b.title).collect();
        assert_eq!(titles, vec!["Alpha", "Bravo"]);
        let merged: serde_json::Value = serde_json::from_slice(&store.get("/api/books").unwrap()).unwrap();
        assert_eq!(merged["books"].as_array().unwrap().len(), 2);
        assert!(String::from_utf8(store.get("/api/books/b1").unwrap()).unwrap().contains("Bravo"));
        assert!(store.get("/api/books/nope").is_none());
        // Re-importing replaces, not duplicates.
        store.import(&sample("b1", "Bravo 2")).unwrap();
        assert_eq!(store.books().len(), 2);
        assert!(String::from_utf8(store.get("/api/books/b1").unwrap()).unwrap().contains("Bravo 2"));
        assert!(store.remove("b1"));
        assert_eq!(store.books().len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    /// A bundle written by the desktop (adm-zip, backend/services/export/bundleService.js) must
    /// open here (the zip crate): tests/fixtures/sample.dunnelens is made by
    /// tools/fixtures/make-sample-bundle.js.
    #[test]
    fn the_same_bundle_imported_at_once_is_stored_once_and_whole() {
        let root = temp_dir("race");
        let store = std::sync::Arc::new(BundleStore::new(root.join("bundles")));
        let bytes = std::sync::Arc::new(sample("b1", "Bravo"));
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let (store, bytes) = (store.clone(), bytes.clone());
                std::thread::spawn(move || store.import(&bytes))
            })
            .collect();
        for t in threads {
            t.join().unwrap().expect("every import succeeds");
        }
        assert_eq!(store.books().len(), 1);
        assert!(String::from_utf8(store.get("/api/books/b1").unwrap()).unwrap().contains("Bravo"));
        let left: Vec<_> = fs::read_dir(store.root()).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(left.len(), 1, "no temporary folders left: {left:?}");
        // A folder left by an import that was cut off is not a book.
        let stray = store.root().join(".incoming-cut-off");
        fs::create_dir_all(&stray).unwrap();
        fs::copy(store.dir_for("b1").join("manifest.json"), stray.join("manifest.json")).unwrap();
        store.invalidate();
        assert_eq!(store.books().len(), 1);
        assert!(!stray.exists(), "a cut-off import's folder is swept");
        // One still being written by this process is left alone.
        let live = store.root().join(format!(".incoming-abc-{}-9", std::process::id()));
        fs::create_dir_all(&live).unwrap();
        store.invalidate();
        assert_eq!(store.books().len(), 1);
        assert!(live.exists(), "an import in progress is not swept");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn imports_an_opened_file_and_rejects_bad_ones() {
        let dir = temp_dir("open-file");
        let store = BundleStore::new(dir.join("bundles"));
        let good = dir.join("Les Misérables Tome I.dunnelens");
        fs::write(&good, sample("book-open", "Les Misérables Tome I")).unwrap();
        assert_eq!(store.import_file(&good).unwrap().title, "Les Misérables Tome I");
        assert_eq!(store.books().len(), 1);

        let junk = dir.join("junk.dunnelens");
        fs::write(&junk, b"not a zip").unwrap();
        assert!(matches!(store.import_file(&junk), Err(BundleError::Invalid(_))));
        assert!(matches!(store.import_file(&dir.join("missing.dunnelens")), Err(BundleError::Io(_))));
        assert_eq!(store.books().len(), 1, "a failed open leaves the library as it was");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_a_bundle_made_by_the_desktop() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/sample.dunnelens");
        let bytes = fs::read(&path).expect("sample.dunnelens fixture missing");
        let (m, files) = verify(&bytes).unwrap();
        assert_eq!(m.format, FORMAT);
        assert!(m.paths.contains_key("/api/books"));
        assert_eq!(files.len(), m.files.len());
        let root = temp_dir("fixture");
        let store = BundleStore::new(&root);
        let book = store.import(&bytes).unwrap();
        let doc: serde_json::Value = serde_json::from_slice(&store.get(&format!("/api/books/{}", book.id)).unwrap()).unwrap();
        assert_eq!(doc["book"]["id"], serde_json::Value::String(book.id.clone()));
        // Highlights and notes travel in the bundle (chunk 4b).
        let ann: serde_json::Value = serde_json::from_slice(&store.get(&format!("/api/books/{}/annotations", book.id)).unwrap()).unwrap();
        assert_eq!(ann["annotations"][0]["note"], "Where the Thames starts.");
        // So does what Compare marks as not linked.
        let cov: serde_json::Value = serde_json::from_slice(&store.get("/api/smart-chapters/sc-1/source-coverage").unwrap()).unwrap();
        assert_eq!(cov["available"], true);
        assert_eq!(cov["passages"][1]["linked"], false);
        // The links between sentences, which Compare follows. The route has a query.
        let prov: serde_json::Value = serde_json::from_slice(&store.get("/api/smart-chapters/sc-1/provenance?expand=chunks").unwrap()).unwrap();
        assert_eq!(prov["paragraphs"][0]["anchors"][0]["block_id"], "b-1");
        // And the key terms under the chapter.
        let distilled: serde_json::Value = serde_json::from_slice(&store.get("/api/smart-chapters/sc-1/distilled").unwrap()).unwrap();
        assert_eq!(distilled["distilled"]["items"][0]["text"], "Rivers start small.");
        let key: serde_json::Value = serde_json::from_slice(&store.get("/api/smart-chapters/sc-1/key-items").unwrap()).unwrap();
        assert_eq!(key["terms"][0]["quote"], "A **tributary** joins a larger river.");
        assert!(store.get("/api/chunks/chunk-2").is_some());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn an_older_bundle_has_no_annotations() {
        assert_eq!(optional_snapshot("/api/books/b1/annotations"), Some(serde_json::json!({ "annotations": [] })));
        assert_eq!(optional_snapshot("/api/books//annotations"), None);
        assert_eq!(optional_snapshot("/api/books/a/b/annotations"), None);
        assert_eq!(optional_snapshot("/api/books/b1"), None);
        assert_eq!(optional_snapshot("/api/smart-chapters/b1/annotations"), None);
    }

    #[test]
    fn an_older_bundle_says_source_coverage_is_not_available() {
        let answer = optional_snapshot("/api/smart-chapters/sc-1/source-coverage").unwrap();
        assert_eq!(answer["available"], false);
        assert_eq!(answer["passages"], serde_json::json!([]));
        assert_eq!(optional_snapshot("/api/smart-chapters//source-coverage"), None);
        assert_eq!(optional_snapshot("/api/smart-chapters/a/b/source-coverage"), None);
        assert_eq!(optional_snapshot("/api/books/b1/source-coverage"), None);
        assert_eq!(optional_snapshot("/api/books/b1/glossary").unwrap()["available"], false);
        assert_eq!(optional_snapshot("/api/books/b1/names").unwrap()["entries"], serde_json::json!([]));
        assert_eq!(optional_snapshot("/api/books/b1/references").unwrap()["entries"], serde_json::json!([]));
        assert_eq!(optional_snapshot("/api/smart-chapters/sc-1/key-items").unwrap()["available"], false);
        assert_eq!(optional_snapshot("/api/books/b1/key-items"), None);
        let distilled = optional_snapshot("/api/smart-chapters/sc-1/distilled").unwrap();
        assert_eq!((&distilled["state"], &distilled["running"]), (&serde_json::json!("none"), &serde_json::json!(false)));
        assert_eq!(optional_snapshot("/api/books/b1/distilled"), None);
    }
}
