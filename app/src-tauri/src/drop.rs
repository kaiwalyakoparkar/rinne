//! Files dropped on Rinne's main window. Their paths come only from macOS's drop event (here), never from the page:
//! each drop is kept under a number and the page is told `files-dropped {id, x, y}` (no paths). The page then asks for
//! that number (bot_attach_dropped, session_add_dropped). Because the event is sent after the paths are kept, the page
//! can never ask too early. Each step goes to <RINNE_HOME>/logs/drop.log (names only).
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{DragDropEvent, Emitter};

/// A drop counts once and for this long.
const KEEP: Duration = Duration::from_secs(30);
static NEXT: AtomicU64 = AtomicU64::new(1);
static KEPT: Mutex<Vec<(u64, Instant, Vec<PathBuf>)>> = Mutex::new(Vec::new());
static OVER: AtomicBool = AtomicBool::new(false);

#[derive(Clone, serde::Serialize)]
struct Dropped {
    id: u64,
    x: f64,
    y: f64,
}

pub(crate) fn log(line: &str) {
    if cfg!(test) { return; } // never the real ~/Rinne from a test
    crate::ide::log_line(&crate::loops::home().join("logs/drop.log"), &format!("{} {line}", rinne_core::schedule::now()), 256 * 1024);
}

fn names(paths: &[PathBuf]) -> String {
    let n: Vec<String> = paths.iter().take(20).map(|p| p.file_name().map_or("?".into(), |n| n.to_string_lossy().into_owned())).collect();
    n.join(", ").chars().filter(|c| !c.is_control()).take(300).collect()
}

/// The main window's drag-and-drop events (lib.rs, on_window_event).
pub(crate) fn on_event(w: &tauri::Window, ev: &DragDropEvent) {
    match ev {
        DragDropEvent::Enter { paths, .. } => {
            OVER.store(false, Ordering::Relaxed);
            log(&format!("enter {} file(s): {}", paths.len(), names(paths)));
        }
        DragDropEvent::Over { .. } => {
            if !OVER.swap(true, Ordering::Relaxed) { log("over"); }
        }
        DragDropEvent::Leave => log("leave"),
        DragDropEvent::Drop { paths, position } => {
            log(&format!("drop {} file(s) at {:.0},{:.0}", paths.len(), position.x, position.y));
            let id = keep(paths.clone());
            let _ = w.emit_to("main", "files-dropped", Dropped { id, x: position.x, y: position.y });
        }
        _ => {}
    }
}

fn keep(paths: Vec<PathBuf>) -> u64 {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let mut k = KEPT.lock().unwrap_or_else(|p| p.into_inner());
    k.retain(|(_, at, _)| at.elapsed() <= KEEP);
    k.push((id, Instant::now(), paths));
    log(&format!("stash #{id}"));
    id
}

/// The paths of drop `id`, once; empty when it is unknown, already taken or older than 30 s. `who` names the taker.
pub(crate) fn take(id: u64, who: &str) -> Vec<PathBuf> {
    let mut k = KEPT.lock().unwrap_or_else(|p| p.into_inner());
    let got = k.iter().position(|(i, ..)| *i == id).map(|n| k.remove(n)).filter(|(_, at, _)| at.elapsed() <= KEEP).map(|(.., p)| p);
    drop(k);
    match got {
        Some(p) => { log(&format!("take #{id} for {who}: {}", names(&p))); p }
        None => { log(&format!("none #{id} for {who} (taken, unknown or older than 30 s)")); vec![] }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_drop_is_taken_once_by_its_number_and_not_after_30_s() {
        let a = keep(vec!["/x/a.txt".into()]);
        let b = keep(vec!["/x/b.txt".into()]);
        assert_ne!(a, b);
        assert_eq!(take(b, "t"), vec![PathBuf::from("/x/b.txt")]);
        assert!(take(b, "t").is_empty(), "a drop counts once");
        assert!(take(9_999_999, "t").is_empty());
        KEPT.lock().unwrap().iter_mut().for_each(|e| e.1 = Instant::now() - KEEP - Duration::from_secs(1));
        assert!(take(a, "t").is_empty(), "an old drop is not taken");
        assert_eq!(names(&["/p/one.png".into(), "/p/two".into()]), "one.png, two");
    }
}
