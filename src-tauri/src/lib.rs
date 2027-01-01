//! DunneLens shell. The desktop app (`desktop`) supervises the Python sidecar and the Node backend;
//! the iPad/iPhone reader companion (`mobile`, Phase 5.2) has neither and serves `.dunnelens`
//! bundles to the same web UI. `bundle_store` and `reading_progress` are shared so they are tested on
//! the desktop.

pub mod bundle_store;
pub mod reading_progress;

#[cfg(desktop)]
mod desktop;
#[cfg(desktop)]
mod model_folder;
#[cfg(desktop)]
mod window_frame;

#[cfg(mobile)]
mod mobile;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    desktop::run();
    #[cfg(mobile)]
    mobile::run();
}
