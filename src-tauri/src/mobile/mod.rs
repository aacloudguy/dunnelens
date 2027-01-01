//! The tablet/phone reader companion: iPad and iPhone (Phase 5.2), Android (Phase 6). There is no
//! Python sidecar and no Node backend on a mobile device: the same web UI reads `.dunnelens` bundles
//! made on the desktop (docs/BUNDLE_FORMAT.md), served from the app's own `dlapi` URL scheme by
//! `crate::bundle_store`.
//!
//! The page learns this from `window.__DUNNELENS__ = { platform, apiBase, readerOnly: true }`,
//! set by an init script before any page script runs. The web UI then hides everything that needs
//! the desktop (importing, the language model, re-synthesis, the queue) and imports bundles from the
//! Files picker by POSTing their bytes to `/api/bundles`.

use std::borrow::Cow;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::Manager;

use crate::bundle_store::{route_id, BundleError, BundleStore};
use crate::reading_progress::{now_iso, ProgressError, ReadingProgress};

/// The scheme the web UI calls instead of the desktop's http://127.0.0.1:<port>.
pub const SCHEME: &str = "dlapi";
/// Largest bundle the app accepts in one upload (matches bundle_store's total limit).
const MAX_UPLOAD: usize = crate::bundle_store::MAX_TOTAL_BYTES as usize;

struct Device {
    store: BundleStore,
    progress_dir: PathBuf,
    inbox: Option<PathBuf>,
    /// Which chapters were opened and read on this device (`reading_progress`).
    reading: ReadingProgress,
    /// "Open in DunneLens" results the page has not heard yet (see `flush_opened`).
    opened_notices: Mutex<Vec<serde_json::Value>>,
    page_ready: AtomicBool,
}

/// Script telling the page how opening a file went (`lib/bundles.ts` listens for it).
fn opened_detail(result: &Result<String, String>) -> serde_json::Value {
    match result {
        Ok(title) => serde_json::json!({ "ok": true, "title": title }),
        Err(message) => serde_json::json!({ "ok": false, "error": message }),
    }
}

fn opened_script(detail: &serde_json::Value) -> String {
    format!("window.dispatchEvent(new CustomEvent('dunnelens:bundle-opened', {{ detail: {detail} }}));")
}

/// Sends queued notices to a page that is already running. At a cold start the page is not
/// ready yet (and its listener mounts after it loads), so it asks for them itself with
/// `GET /api/bundles/opened` (`lib/bundles.ts`).
fn flush_opened(app: &tauri::AppHandle, device: &Device) {
    if !device.page_ready.load(Ordering::SeqCst) {
        return;
    }
    let Some(webview) = app.get_webview_window("main") else { return };
    let notices: Vec<serde_json::Value> = std::mem::take(&mut *device.opened_notices.lock().unwrap_or_else(|p| p.into_inner()));
    for detail in notices {
        let _ = webview.eval(&opened_script(&detail));
    }
}

/// URLs opened before `setup` registered the store (a cold start: iOS hands the app its
/// launch URL first). `setup` drains them.
static EARLY_URLS: Mutex<Vec<tauri::Url>> = Mutex::new(Vec::new());

/// Where a file opened with the app waits to be imported. iOS puts its copy in Documents/Inbox
/// (Info.ios.plist turns off in-place opening). On Android, `MainActivity.kt`
/// (src-tauri/mobile/android/) copies the `content://` stream into `<app data>/inbox`.
#[cfg(target_os = "ios")]
fn inbox_dir(_data: &std::path::Path) -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Documents").join("Inbox"))
}

#[cfg(not(target_os = "ios"))]
fn inbox_dir(data: &std::path::Path) -> Option<PathBuf> {
    Some(data.join("inbox"))
}

/// Imports one opened file, deletes the copy the platform made inside this app's sandbox, and
/// queues a notice for the page. A file that is already gone was imported by the inbox sweep.
/// One file at a time: the Opened event, the start-up sweep and each `GET /api/bundles/opened`
/// can reach the same file together. Without this both read it before either removed it, both
/// imported it, and the page said "Added …" twice.
static OPENING: Mutex<()> = Mutex::new(());

fn open_one(device: &Device, path: &std::path::Path) {
    let _one_at_a_time = OPENING.lock().unwrap_or_else(|p| p.into_inner());
    if !path.exists() {
        return;
    }
    let result = device.store.import_file(path).map(|book| book.title).map_err(|e| e.to_string());
    if result.is_err() && !path.exists() {
        // The Opened event and the inbox sweep both picked up this file; the other one
        // imported it and removed the copy, so there is nothing to report here.
        return;
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let in_inbox = device.inbox.as_deref().is_some_and(|i| path.starts_with(i));
    if in_inbox || home.as_deref().is_some_and(|h| path.starts_with(h)) {
        let _ = fs::remove_file(path);
    }
    device.opened_notices.lock().unwrap_or_else(|p| p.into_inner()).push(opened_detail(&result));
}

/// "Open in DunneLens" from Files, AirDrop or a Share sheet (`RunEvent::Opened`).
fn open_files(app: &tauri::AppHandle, urls: Vec<tauri::Url>) {
    let Some(device) = app.try_state::<Device>() else {
        EARLY_URLS.lock().unwrap_or_else(|p| p.into_inner()).extend(urls);
        return;
    };
    for url in urls {
        if let Ok(path) = url.to_file_path() {
            open_one(&device, &path);
        }
    }
    flush_opened(app, &device);
}

/// Imports every finished `.dunnelens` file in the inbox (Android's `.part` files are still
/// being copied).
fn sweep_inbox(device: &Device) {
    if let Some(entries) = device.inbox.as_ref().and_then(|d| fs::read_dir(d).ok()) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("dunnelens")) {
                open_one(device, &path);
            }
        }
    }
}

/// At start-up: import whatever is waiting in the inbox (covers a launch URL that was never
/// delivered), then any URLs that arrived before the store existed.
fn open_pending(app: &tauri::AppHandle) {
    let Some(device) = app.try_state::<Device>() else { return };
    sweep_inbox(&device);
    let early: Vec<tauri::Url> = std::mem::take(&mut *EARLY_URLS.lock().unwrap_or_else(|p| p.into_inner()));
    open_files(app, early);
}

/// The platform name the web UI keys on (`lib/shell.ts`).
#[cfg(target_os = "android")]
const PLATFORM: &str = "android";
#[cfg(not(target_os = "android"))]
const PLATFORM: &str = "ios";

/// Where the page reaches the custom scheme. WKWebView on iOS serves it as `<scheme>://localhost`;
/// the Android WebView cannot load unknown schemes, so wry serves it as `http://<scheme>.localhost`.
fn api_base() -> String {
    if cfg!(target_os = "android") {
        format!("http://{}.localhost", SCHEME)
    } else {
        format!("{}://localhost", SCHEME)
    }
}

fn bootstrap_script() -> String {
    format!(
        "window.__DUNNELENS__ = Object.freeze({{ platform: '{}', vibrancy: false, readerOnly: true, apiBase: '{}' }});",
        PLATFORM,
        api_base()
    )
}

fn json(status: StatusCode, body: impl Into<Cow<'static, [u8]>>) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        // Only this app's own webview can reach a custom scheme; the page origin differs from it.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Content-Type, Authorization")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, POST, DELETE, OPTIONS")
        .header(header::CACHE_CONTROL, "no-store")
        .body(body.into())
        .unwrap_or_else(|_| Response::new(Cow::Borrowed(b"{}" as &[u8])))
}

fn error(status: StatusCode, message: &str) -> Response<Cow<'static, [u8]>> {
    json(status, serde_json::to_vec(&serde_json::json!({ "error": message })).unwrap_or_default())
}

/// Answers for the endpoints the shell asks about at start-up, so the reader skips the desktop
/// setup: no models to download, nothing queued, no language model to configure.
fn reader_only_answer(path: &str) -> Option<serde_json::Value> {
    match path {
        "/api/health" => Some(serde_json::json!({ "status": "ok", "readerOnly": true })),
        "/api/resources/status" => Some(serde_json::json!({ "allInstalled": true, "models": [], "isOffline": false, "readerOnly": true })),
        "/api/config/client" => Some(serde_json::json!({ "readerOnly": true })),
        "/api/settings" => Some(serde_json::json!({ "readerOnly": true })),
        "/api/import/queue" => Some(serde_json::json!({ "tasks": [], "queue": [], "pendingCount": 0 })),
        _ => None,
    }
}

fn handle(device: &Device, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let uri = request.uri();
    let path = uri.path_and_query().map(|pq| pq.as_str()).unwrap_or("/");
    let bare = uri.path();

    if request.method() == Method::OPTIONS {
        return json(StatusCode::NO_CONTENT, Vec::new());
    }

    match (request.method(), bare) {
        (&Method::POST, "/api/bundles") => {
            let body = request.body();
            if body.len() > MAX_UPLOAD {
                return error(StatusCode::PAYLOAD_TOO_LARGE, &BundleError::TooLarge.to_string());
            }
            match device.store.import(body) {
                Ok(book) => json(StatusCode::CREATED, serde_json::to_vec(&serde_json::json!({ "book": book })).unwrap_or_default()),
                Err(e) => error(StatusCode::BAD_REQUEST, &e.to_string()),
            }
        }
        // The page asks at start-up and whenever it comes back into view, which is also when
        // Android has just copied an opened file into the inbox.
        (&Method::GET, "/api/bundles/opened") => {
            sweep_inbox(device);
            let notices: Vec<serde_json::Value> =
                std::mem::take(&mut *device.opened_notices.lock().unwrap_or_else(|p| p.into_inner()));
            json(StatusCode::OK, serde_json::to_vec(&serde_json::json!({ "notices": notices })).unwrap_or_default())
        }
        (&Method::GET, "/api/bundles") => {
            json(StatusCode::OK, serde_json::to_vec(&serde_json::json!({ "books": device.store.books() })).unwrap_or_default())
        }
        (&Method::DELETE, p) if route_id(p, "/api/bundles/", "").is_some() => {
            let id = route_id(p, "/api/bundles/", "").unwrap_or_default();
            if device.store.remove(id) {
                json(StatusCode::OK, b"{\"removed\":true}".to_vec())
            } else {
                error(StatusCode::NOT_FOUND, "No such book on this device.")
            }
        }
        // Reading progress is the one thing the companion writes; it stays on the device.
        (&Method::POST, p) if route_id(p, "/api/smart-chapters/", "/progress").is_some() => {
            let id = route_id(p, "/api/smart-chapters/", "/progress").unwrap_or_default();
            let snapshot = device
                .store
                .get(&format!("/api/smart-chapters/{}", id))
                .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
                .and_then(|v| v.get("smartChapter").cloned());
            match device.reading.record(id, request.body(), snapshot.as_ref(), &now_iso()) {
                Ok(v) => json(StatusCode::OK, serde_json::to_vec(&v).unwrap_or_default()),
                Err(e @ ProgressError::NotSaved) => error(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
                Err(e) => error(StatusCode::BAD_REQUEST, &e.to_string()),
            }
        }
        (&Method::GET, p) if route_id(p, "/api/books/", "/resume-target").is_some() => {
            let id = route_id(p, "/api/books/", "/resume-target").unwrap_or_default();
            let list_path = format!("/api/smart-chapters/book/{}", id);
            let list = device.store.get(&list_path).map(|b| device.reading.overlay_response(&list_path, b));
            json(StatusCode::OK, serde_json::to_vec(&ReadingProgress::resume_target(list.as_deref())).unwrap_or_default())
        }
        (&Method::POST, p) if route_id(p, "/api/books/", "/lifecycle/read-progress").is_some() => {
            let id = route_id(p, "/api/books/", "/lifecycle/read-progress").unwrap_or_default();
            let name: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(120).collect();
            if name.is_empty() {
                return error(StatusCode::BAD_REQUEST, "Missing book id.");
            }
            let _ = fs::create_dir_all(&device.progress_dir);
            match fs::write(device.progress_dir.join(format!("{}.json", name)), request.body()) {
                Ok(()) => json(StatusCode::OK, b"{\"recorded\":true}".to_vec()),
                Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "Could not save reading progress."),
            }
        }
        (&Method::GET, _) => {
            if let Some(v) = reader_only_answer(bare) {
                return json(StatusCode::OK, serde_json::to_vec(&v).unwrap_or_default());
            }
            match device.store.get(path) {
                Some(bytes) => json(StatusCode::OK, device.reading.overlay_response(bare, bytes)),
                None => match crate::bundle_store::optional_snapshot(bare) {
                    Some(v) => json(StatusCode::OK, serde_json::to_vec(&v).unwrap_or_default()),
                    None => error(StatusCode::NOT_FOUND, "This part of the book is not in the bundle on this device."),
                },
            }
        }
        _ => error(StatusCode::METHOD_NOT_ALLOWED, "The reader on this device cannot do that; use DunneLens on your computer."),
    }
}

/// What `dlapi_request` hands back to the page (`api/client.ts`, `viaShellBridge`).
#[derive(serde::Serialize)]
struct BridgeResponse {
    status: u16,
    body: String,
}

/// Requests that carry a body, on Android. The Android WebView never passes a request body to the
/// app (wry builds every custom-scheme request with an empty one), so a POST to `dlapi` would
/// arrive empty: bundles would fail as "not a zip file" and reading progress would save nothing.
/// The page sends those requests here instead, the body base64-encoded, and they go through the
/// same `handle` as everything else. Only `/api/` paths, and only from this app's own page.
#[tauri::command]
async fn dlapi_request(app: tauri::AppHandle, method: String, path: String, body: String) -> Result<BridgeResponse, String> {
    use base64::Engine as _;
    if !path.starts_with("/api/") || path.contains("..") {
        return Err("Not an API path.".into());
    }
    let method = Method::from_bytes(method.as_bytes()).map_err(|_| "Unknown method.".to_string())?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(body.as_bytes()).map_err(|_| "The request body was not readable.".to_string())?;
    if bytes.len() > MAX_UPLOAD {
        return Err(BundleError::TooLarge.to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let request = Request::builder()
            .method(method)
            .uri(format!("{}://localhost{}", SCHEME, path))
            .body(bytes)
            .map_err(|_| "Bad request.".to_string())?;
        let response = match app.try_state::<Device>() {
            Some(device) => handle(&device, request),
            None => error(StatusCode::SERVICE_UNAVAILABLE, "Still starting."),
        };
        Ok(BridgeResponse { status: response.status().as_u16(), body: String::from_utf8_lossy(response.body()).into_owned() })
    })
    .await
    .map_err(|_| "The request did not finish.".to_string())?
}

pub fn run() {
    let boot = tauri::plugin::Builder::<tauri::Wry>::new("dunnelens-reader").js_init_script(bootstrap_script()).build();
    let app = tauri::Builder::default()
        .plugin(boot)
        .invoke_handler(tauri::generate_handler![dlapi_request])
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            app.manage(Device {
                store: BundleStore::new(data.join("bundles")),
                progress_dir: data.join("progress"),
                inbox: inbox_dir(&data),
                reading: ReadingProgress::open(data.join("progress")),
                opened_notices: Mutex::new(Vec::new()),
                page_ready: AtomicBool::new(false),
            });
            open_pending(app.handle());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            let app = webview.app_handle();
            if let Some(device) = app.try_state::<Device>() {
                // Notices queued while the page loads are fetched by the page itself.
                let ready = payload.event() == tauri::webview::PageLoadEvent::Finished;
                device.page_ready.store(ready, Ordering::SeqCst);
            }
        })
        .register_asynchronous_uri_scheme_protocol(SCHEME, |ctx, request, responder| {
            #[cfg(debug_assertions)]
            eprintln!("[dlapi] {} {}", request.method(), request.uri());
            let app = ctx.app_handle().clone();
            std::thread::spawn(move || {
                let response = match app.try_state::<Device>() {
                    Some(device) => handle(&device, request),
                    None => error(StatusCode::SERVICE_UNAVAILABLE, "Still starting."),
                };
                responder.respond(response);
            });
        })
        .build(tauri::generate_context!())
        .expect("error while building the DunneLens reader");
    app.run(|app, event| {
        if let tauri::RunEvent::Opened { urls } = event {
            open_files(app, urls);
        }
    });
}
