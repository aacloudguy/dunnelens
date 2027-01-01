# Capabilities

DunneLens grants the webview **only window-chrome** Tauri IPC permissions,
in `main-window.json`, for the `main` window:

| Permission | Why |
| --- | --- |
| `core:window:allow-start-dragging` | `data-tauri-drag-region` in the toolbar and sidebar. The title bar is an overlay (`titleBarStyle: "Overlay"`), so without this the window can't be moved. |
| `core:window:allow-internal-toggle-maximize` | Double-clicking a drag region zooms the window, as a native title bar does. |
| `core:window:allow-set-theme` | The sidebar material (macOS vibrancy, Windows Mica) follows the window's appearance; the frontend sets it to match the app theme (Night on a light OS, and so on). |

Everything else stays off. The frontend talks only to the local Node backend
over HTTP with the per-launch token, and the shell's plugins (single
instance, dialogs) are driven from Rust, not from JavaScript.

The splash window gets one permission, in `splash-window.json`:
`core:window:allow-start-dragging`, so the user can drag it out of the way from
anywhere on it (`data-tauri-drag-region="deep"` on its body; DunneCorp
standard §9). It has no zoom permission, so a double-click does nothing.

Only `.json`, `.json5` and `.toml` files here are read as capabilities. Adding
one, or a permission, grants JavaScript in the webview access to Tauri
commands, so review it like a security change.

This folder must also exist for build speed: `tauri-build` registers
`capabilities/` with Cargo's `rerun-if-changed`, and a missing path is always
stale. Without it every `cargo build` / `tauri dev` reruns the build script
and relinks the binary, and each relinked dev binary is a new ad-hoc code
identity, so macOS asks for Keychain access again.
