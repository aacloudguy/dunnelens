//! Where the main window opens (DunneCorp UI standard section 8): about 85% of the screen's work
//! area the first time, then the size, position and state it was left in, moved back onto a screen
//! that still exists. Kept in `<data dir>/window-state.json` on this computer.
//!
//! Frames are in *desktop units*: the space in which this platform lays its screens out. That is
//! logical points on macOS and Linux, and physical pixels on Windows. A saved frame therefore means
//! the same place whichever screen (and scale) the window happens to be on when it is read back.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::Manager;

const FILE: &str = "window-state.json";
/// Share of the work area, on each side, that the first window takes.
const FIRST_SHARE: f64 = 0.85;
/// The part of the window's top edge that must be on a screen for the window to be movable by hand.
const GRIP_WIDTH: f64 = 160.0;
const GRIP_HEIGHT: f64 = 40.0;
/// Moves, resizes and the zoom animation send many events; the frame is read once they stop, so a
/// frame from the middle of an animation is never the one kept.
const SETTLE: Duration = Duration::from_millis(600);

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// `frame` is the ordinary frame: the one the window returns to from maximized or full screen.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
pub struct Saved {
    pub frame: Frame,
    #[serde(default)]
    pub maximized: bool,
    #[serde(default)]
    pub fullscreen: bool,
}

impl Frame {
    fn overlap(&self, o: &Frame) -> f64 {
        let w = (self.x + self.width).min(o.x + o.width) - self.x.max(o.x);
        let h = (self.y + self.height).min(o.y + o.height) - self.y.max(o.y);
        w.max(0.0) * h.max(0.0)
    }

    fn usable(&self) -> bool {
        [self.x, self.y, self.width, self.height].iter().all(|v| v.is_finite() && v.abs() < 100_000.0)
            && self.width >= 100.0
            && self.height >= 100.0
    }
}

/// The first window: `FIRST_SHARE` of the work area, never under the minimum size, centred.
pub fn first_frame(work: &Frame, min: (f64, f64)) -> Frame {
    let width = (work.width * FIRST_SHARE).max(min.0).min(work.width).round();
    let height = (work.height * FIRST_SHARE).max(min.1).min(work.height).round();
    Frame {
        x: (work.x + (work.width - width) / 2.0).round(),
        y: (work.y + (work.height - height) / 2.0).round(),
        width,
        height,
    }
}

/// The saved frame, unchanged while its top edge can still be reached and it is no larger than the
/// screens; otherwise resized and moved to fit inside the screen it overlaps most (the first screen
/// in `works`, the main one, when it overlaps none).
pub fn place(saved: &Frame, works: &[Frame], min: (f64, f64)) -> Option<Frame> {
    let main = works.first()?;
    if !saved.usable() {
        return Some(first_frame(main, min));
    }
    let grip = Frame { height: GRIP_HEIGHT, ..*saved };
    let all_widths: f64 = works.iter().map(|w| w.width).sum();
    let reachable = works.iter().any(|w| {
        // One pixel of tolerance: frames are rounded when they are converted between scales.
        saved.y >= w.y - 1.0 && saved.height <= w.height + 1.0 && grip.overlap(w) >= GRIP_WIDTH * GRIP_HEIGHT * 0.9
    });
    if reachable && saved.width <= all_widths + 1.0 {
        return Some(*saved);
    }
    let mut best = main;
    for w in works {
        if saved.overlap(w) > saved.overlap(best) {
            best = w;
        }
    }
    let width = saved.width.max(min.0).min(best.width);
    let height = saved.height.max(min.1).min(best.height);
    Some(Frame {
        x: saved.x.max(best.x).min(best.x + best.width - width),
        y: saved.y.max(best.y).min(best.y + best.height - height),
        width,
        height,
    })
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE)
}

/// `None` when there is no file, or it cannot be read as a window state: open as the first time.
pub fn read(data_dir: &Path) -> Option<Saved> {
    let saved: Saved = serde_json::from_slice(&fs::read(path(data_dir)).ok()?).ok()?;
    saved.frame.usable().then_some(saved)
}

pub fn write(data_dir: &Path, saved: &Saved) -> std::io::Result<()> {
    let tmp = data_dir.join(format!("{FILE}.tmp"));
    fs::write(&tmp, serde_json::to_vec_pretty(saved)?)?;
    fs::rename(&tmp, path(data_dir))
}

/// What to keep, given the window as it is now. Maximized or full screen keeps the last ordinary
/// frame, so leaving that state later gives back the user's own size.
pub fn next_saved(now: Frame, maximized: bool, fullscreen: bool, last: Option<Saved>) -> Saved {
    let frame = if maximized || fullscreen { last.map_or(now, |l| l.frame) } else { now };
    // Full screen entered from a maximized window leaves back to a maximized one.
    let maximized = if fullscreen { last.is_some_and(|l| l.maximized) } else { maximized };
    Saved { frame, maximized, fullscreen }
}

/// Managed state: the last frame kept, and whether a settle timer is running.
pub struct WindowFrame {
    data_dir: PathBuf,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    last: Option<Saved>,
    /// Set once the window is on screen. Until then its events are the app's own doing.
    shown: bool,
    last_event: Option<Instant>,
    waiting: bool,
}

/// Physical pixels per desktop unit, for a window or screen with this scale factor.
fn unit(scale: f64) -> f64 {
    if cfg!(windows) || !scale.is_finite() || scale <= 0.0 {
        1.0
    } else {
        scale
    }
}

/// The work areas of the connected screens, the main screen first.
fn work_areas(window: &tauri::WebviewWindow) -> Vec<Frame> {
    let to_frame = |m: &tauri::Monitor| {
        let (a, u) = (m.work_area(), unit(m.scale_factor()));
        Frame {
            x: f64::from(a.position.x) / u,
            y: f64::from(a.position.y) / u,
            width: f64::from(a.size.width) / u,
            height: f64::from(a.size.height) / u,
        }
    };
    let mut works: Vec<Frame> = window.primary_monitor().ok().flatten().iter().map(to_frame).collect();
    for m in window.available_monitors().unwrap_or_default().iter().map(to_frame) {
        if !works.contains(&m) {
            works.push(m);
        }
    }
    works.retain(Frame::usable);
    works
}

fn current(window: &tauri::WebviewWindow) -> Option<Frame> {
    let u = unit(window.scale_factor().ok()?);
    let (p, s) = (window.outer_position().ok()?, window.inner_size().ok()?);
    let frame = Frame {
        x: f64::from(p.x) / u,
        y: f64::from(p.y) / u,
        width: f64::from(s.width) / u,
        height: f64::from(s.height) / u,
    };
    frame.usable().then_some(frame)
}

/// Sizes and places the still hidden main window. `min` is its minimum size in logical units.
pub fn open(window: &tauri::WebviewWindow, data_dir: PathBuf, min: (f64, f64)) {
    let last = read(&data_dir);
    let works = work_areas(window);
    let scale = window.scale_factor().unwrap_or(1.0);
    let min = if cfg!(windows) { (min.0 * scale, min.1 * scale) } else { min };
    let frame = match (&last, works.first()) {
        (Some(s), _) => place(&s.frame, &works, min),
        (None, Some(work)) => Some(first_frame(work, min)),
        (None, None) => None, // no screen reported: the size in tauri.conf.json stands
    };
    if let Some(f) = frame {
        set(window, &f);
    }
    window.manage(WindowFrame { data_dir, inner: Mutex::new(Inner { last, ..Inner::default() }) });
}

fn set(window: &tauri::WebviewWindow, f: &Frame) {
    use tauri::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize};
    if cfg!(windows) {
        let position = PhysicalPosition::new(f.x.round() as i32, f.y.round() as i32);
        let size = PhysicalSize::new(f.width.round() as u32, f.height.round() as u32);
        // Position first: moving to a screen with another scale makes Windows rescale the window.
        let _ = window.set_position(position);
        let _ = window.set_size(size);
    } else {
        // Size first: macOS keeps the bottom left corner while resizing, so the top would move.
        let _ = window.set_size(LogicalSize::new(f.width, f.height));
        let _ = window.set_position(LogicalPosition::new(f.x, f.y));
    }
}

/// Call right after the window is shown: maximizing a hidden window would show it early on Windows.
pub fn shown(window: &tauri::WebviewWindow) {
    let Some(state) = window.try_state::<WindowFrame>() else { return };
    let last = {
        let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.shown = true;
        inner.last
    };
    if let Some(s) = last {
        if s.maximized {
            let _ = window.maximize();
        }
        if s.fullscreen {
            let _ = window.set_fullscreen(true);
        }
    }
}

/// Reads the window and writes the file when something changed. Main thread.
pub fn keep(app: &tauri::AppHandle) {
    let (Some(window), Some(state)) = (app.get_webview_window("main"), app.try_state::<WindowFrame>()) else { return };
    if window.is_minimized().unwrap_or(true) || !window.is_visible().unwrap_or(false) {
        return;
    }
    let Some(now) = current(&window) else { return };
    let (maximized, fullscreen) = (window.is_maximized().unwrap_or(false), window.is_fullscreen().unwrap_or(false));
    let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    if !inner.shown {
        return;
    }
    let next = next_saved(now, maximized, fullscreen, inner.last);
    if inner.last == Some(next) {
        return;
    }
    match write(&state.data_dir, &next) {
        Ok(()) => inner.last = Some(next),
        Err(e) => eprintln!("[Supervisor] Could not save the window's size: {e}"),
    }
}

/// The window moved or changed size: keep the result once it has been still for `SETTLE`.
pub fn changed(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<WindowFrame>() else { return };
    {
        let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !inner.shown {
            return;
        }
        inner.last_event = Some(Instant::now());
        if inner.waiting {
            return;
        }
        inner.waiting = true;
    }
    let app = app.clone();
    thread::spawn(move || loop {
        thread::sleep(SETTLE);
        let Some(state) = app.try_state::<WindowFrame>() else { return };
        {
            let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            if inner.last_event.is_some_and(|t| t.elapsed() < SETTLE) {
                continue;
            }
            inner.waiting = false;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || keep(&handle));
        return;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: (f64, f64) = (900.0, 600.0);
    const LAPTOP: Frame = Frame { x: 0.0, y: 25.0, width: 1440.0, height: 800.0 };
    const DESK: Frame = Frame { x: 1440.0, y: 0.0, width: 2560.0, height: 1440.0 };

    fn f(x: f64, y: f64, width: f64, height: f64) -> Frame {
        Frame { x, y, width, height }
    }

    #[test]
    fn the_first_window_takes_85_percent_and_is_centred() {
        assert_eq!(first_frame(&DESK, MIN), f(1632.0, 108.0, 2176.0, 1224.0));
        assert_eq!(first_frame(&LAPTOP, MIN), f(108.0, 85.0, 1224.0, 680.0));
    }

    #[test]
    fn the_first_window_keeps_its_minimum_but_never_exceeds_the_screen() {
        assert_eq!(first_frame(&f(0.0, 0.0, 1000.0, 650.0), MIN), f(50.0, 25.0, 900.0, 600.0));
        assert_eq!(first_frame(&f(0.0, 0.0, 800.0, 560.0), MIN), f(0.0, 0.0, 800.0, 560.0));
    }

    #[test]
    fn a_window_that_can_be_reached_stays_where_it_was() {
        for saved in [
            f(100.0, 60.0, 1200.0, 700.0),
            f(1200.0, 300.0, 1000.0, 700.0),  // hangs over the right edge
            f(-700.0, 200.0, 1000.0, 700.0),  // and over the left one
            f(1000.0, 100.0, 1600.0, 700.0),  // across both screens
        ] {
            assert_eq!(place(&saved, &[LAPTOP, DESK], MIN), Some(saved));
        }
    }

    #[test]
    fn a_window_from_a_missing_screen_comes_back_and_fits() {
        assert_eq!(place(&f(2000.0, 200.0, 2000.0, 1100.0), &[LAPTOP], MIN), Some(f(0.0, 25.0, 1440.0, 800.0)));
        assert_eq!(place(&f(2000.0, 200.0, 1000.0, 700.0), &[LAPTOP], MIN), Some(f(440.0, 125.0, 1000.0, 700.0)));
        // Above the only screen: the title bar could not be grabbed.
        assert_eq!(place(&f(100.0, -300.0, 1000.0, 700.0), &[LAPTOP], MIN), Some(f(100.0, 25.0, 1000.0, 700.0)));
        // Same place, smaller screen than before.
        assert_eq!(place(&f(0.0, 25.0, 2000.0, 1300.0), &[LAPTOP], MIN), Some(f(0.0, 25.0, 1440.0, 800.0)));
        // Only a sliver left on screen.
        assert_eq!(place(&f(1400.0, 100.0, 1000.0, 700.0), &[LAPTOP], MIN), Some(f(440.0, 100.0, 1000.0, 700.0)));
    }

    #[test]
    fn no_screen_and_nonsense_are_handled() {
        assert_eq!(place(&f(0.0, 0.0, 1000.0, 700.0), &[], MIN), None);
        assert_eq!(place(&f(f64::NAN, 0.0, 1000.0, 700.0), &[LAPTOP], MIN), Some(first_frame(&LAPTOP, MIN)));
    }

    #[test]
    fn maximized_and_full_screen_keep_the_ordinary_frame() {
        let (own, big) = (f(100.0, 60.0, 1000.0, 700.0), f(0.0, 25.0, 1440.0, 800.0));
        let normal = next_saved(own, false, false, None);
        assert_eq!(normal, Saved { frame: own, maximized: false, fullscreen: false });
        let max = next_saved(big, true, false, Some(normal));
        assert_eq!(max, Saved { frame: own, maximized: true, fullscreen: false });
        let full = next_saved(big, false, true, Some(max));
        assert_eq!(full, Saved { frame: own, maximized: true, fullscreen: true });
        assert_eq!(next_saved(own, false, false, Some(full)), normal);
    }

    #[test]
    fn the_file_round_trips_and_a_bad_one_is_ignored() {
        let dir = std::env::temp_dir().join(format!("dunnelens-window-frame-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(read(&dir), None);
        let saved = Saved { frame: f(10.0, 40.0, 1000.0, 700.0), maximized: true, fullscreen: false };
        write(&dir, &saved).unwrap();
        assert_eq!(read(&dir), Some(saved));
        for bad in ["", "{", "{\"frame\":{\"x\":0,\"y\":0,\"width\":5,\"height\":5}}", "[1]"] {
            fs::write(path(&dir), bad).unwrap();
            assert_eq!(read(&dir), None, "{bad:?}");
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
