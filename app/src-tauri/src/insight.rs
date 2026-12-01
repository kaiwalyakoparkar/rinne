//! Usage, Library, Search, Plans and agent files (core/src/insight.rs does the work). ~/.claude is only ever read.

use crate::loops::home;
use rinne_core::insight::{self, Entry, Hit, LibFile, OpenAs, UseRow};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

fn e<E: std::fmt::Display>(x: E) -> String {
    format!("{x:#}")
}

fn user_home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "macOS did not say where your home folder is.".into())
}

/// One change to library.json (or one refresh of the cache) at a time.
static ONE: Mutex<()> = Mutex::new(());
/// The last library listing, for search: it asks git about every copy, too slow for each key press.
static FILES: Mutex<Option<(Instant, Vec<LibFile>)>> = Mutex::new(None);
static SEARCH: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
pub struct Usage {
    rows: Vec<UseRow>,
    prices_read: &'static str,
}

/// `starts`: the first moment (ms) of each local day, oldest first.
#[tauri::command(async)]
pub fn usage_read(starts: Vec<i64>) -> Result<Usage, String> {
    let _one = ONE.lock().unwrap_or_else(|p| p.into_inner());
    Ok(Usage { rows: insight::usage(&home(), &user_home()?, &starts), prices_read: insight::PRICES_READ })
}

#[derive(Serialize)]
pub struct Library {
    files: Vec<LibFile>,
    folders: Vec<String>,
}

#[tauri::command(async)]
pub fn library_list() -> Result<Library, String> {
    let _one = ONE.lock().unwrap_or_else(|p| p.into_inner());
    let files = insight::library(&home(), &user_home()?).map_err(e)?;
    *FILES.lock().unwrap_or_else(|p| p.into_inner()) = Some((Instant::now(), files.clone()));
    Ok(Library { files, folders: insight::marks(&home()).map_err(e)?.folders })
}

#[tauri::command(async)]
pub fn library_mark(path: String, favourite: bool, folder: String) -> Result<(), String> {
    let _one = ONE.lock().unwrap_or_else(|p| p.into_inner());
    insight::mark(&home(), Path::new(&path), favourite, &folder).map_err(e)
}

/// from "" = make `to`; to "" = remove `from`; both = rename. The files themselves never move.
#[tauri::command(async)]
pub fn library_folder(from: String, to: String) -> Result<(), String> {
    let _one = ONE.lock().unwrap_or_else(|p| p.into_inner());
    insight::folder(&home(), &from, &to).map_err(e)
}

#[tauri::command(async)]
pub fn library_open(path: String, reveal: bool) -> Result<(), String> {
    let p = insight::library_path(&home(), Path::new(&path)).map_err(e)?;
    let mut c = std::process::Command::new("/usr/bin/open");
    if reveal {
        c.arg("-R");
    } else {
        match insight::open_as(&p.file_name().unwrap_or_default().to_string_lossy()) {
            OpenAs::App => {}
            OpenAs::TextEditor => { c.arg("-t"); }
            OpenAs::No => return Err("Rinne does not open this type of file, because macOS might run it. Use Show in Finder.".into()),
        }
    }
    match c.arg("--").arg(&p).status() {
        Ok(s) if s.success() => Ok(()),
        _ => Err("macOS found no app for this type of file. Use Show in Finder.".into()),
    }
}

#[derive(Serialize)]
pub struct Preview {
    /// "image" | "pdf" | "text" | "none"
    pub(crate) kind: &'static str,
    mime: &'static str,
    /// Text, or base64 for an image or PDF.
    pub(crate) data: String,
    /// Why there is nothing to show, or that only the start is shown.
    pub(crate) note: String,
}

const TEXT_LIMIT: usize = 256 * 1024;
const MEDIA_LIMIT: u64 = 20 * 1024 * 1024;

#[tauri::command(async)]
pub fn library_preview(path: String) -> Result<Preview, String> {
    let p = insight::library_path(&home(), Path::new(&path)).map_err(e)?;
    preview_open(&p, std::fs::File::open(&p).map_err(e)?)
}

/// `p` only names the type: what is shown is what `f` holds.
pub(crate) fn preview_open(p: &Path, f: std::fs::File) -> Result<Preview, String> {
    use std::io::Read;
    let ext = p.extension().map(|x| x.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "heic" => "image/heic",
        "tiff" => "image/tiff",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        _ => "",
    };
    let none = |note: &str| Ok(Preview { kind: "none", mime: "", data: String::new(), note: note.into() });
    let size = f.metadata().map_err(e)?.len();
    if !mime.is_empty() {
        if size > MEDIA_LIMIT {
            return none("This file is over 20 MB, too large to preview. Open it instead.");
        }
        let mut b = vec![];
        f.take(MEDIA_LIMIT).read_to_end(&mut b).map_err(e)?;
        let data = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b);
        return Ok(Preview { kind: if ext == "pdf" { "pdf" } else { "image" }, mime, data, note: String::new() });
    }
    let mut buf = vec![];
    f.take(TEXT_LIMIT as u64).read_to_end(&mut buf).map_err(e)?;
    if buf.contains(&0) {
        return none("This type of file has no preview. Open it, or show it in Finder.");
    }
    let note = if size > buf.len() as u64 { "Only the first 256 KB are shown.".into() } else { String::new() };
    Ok(Preview { kind: "text", mime: "text/plain", data: String::from_utf8_lossy(&buf).into_owned(), note })
}

#[tauri::command(async)]
pub fn docs_list() -> Result<Vec<insight::Doc>, String> {
    Ok(insight::docs(&home(), &user_home()?))
}

#[tauri::command(async)]
pub fn doc_read(path: String) -> Result<String, String> {
    insight::doc_read(&home(), &user_home()?, &path).map_err(e)
}

#[tauri::command(async)]
pub fn doc_save(path: String, base: String, text: String) -> Result<(), String> {
    insight::doc_save(&home(), &user_home()?, &path, &base, &text).map_err(e)
}

/// Titles, and unless `titles_only` the full text of every conversation. A newer search stops this one.
#[tauri::command(async)]
pub fn search_all(q: String, titles_only: bool) -> Result<Vec<Hit>, String> {
    let me = SEARCH.fetch_add(1, Ordering::SeqCst) + 1;
    let uh = user_home()?;
    let cached = FILES.lock().unwrap_or_else(|p| p.into_inner()).clone().filter(|(at, _)| at.elapsed() < Duration::from_secs(60)).map(|f| f.1);
    let files = match cached {
        Some(f) => f,
        None => library_list().map(|l| l.files).unwrap_or_default(), // no file hits is better than no search
    };
    Ok(insight::search(&home(), &uh, &q, titles_only, &files, &|| SEARCH.load(Ordering::SeqCst) == me))
}

/// One conversation as ordered entries (tool inputs and results included).
#[tauri::command(async)]
pub fn transcript_read(path: String) -> Result<Vec<Entry>, String> {
    let p = insight::own_transcript(&home(), &user_home()?, Path::new(&path)).map_err(e)?;
    Ok(insight::entries(&String::from_utf8_lossy(&std::fs::read(p).map_err(e)?)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_by_type() {
        let t = std::env::temp_dir().join(format!("rinne-preview-{}", std::process::id()));
        std::fs::create_dir_all(&t).unwrap();
        let go = |n: &str, b: &[u8]| { let p = t.join(n); std::fs::write(&p, b).unwrap(); preview_open(&p, std::fs::File::open(&p).unwrap()).unwrap() };
        assert_eq!((go("a.png", b"x").kind, go("a.pdf", b"x").kind, go("a.md", b"# hi").kind), ("image", "pdf", "text"));
        assert_eq!(go("a.html", b"<script>1</script>").kind, "text", "web pages are shown as text, never run");
        assert_eq!(go("a.bin", &[0, 1, 2]).kind, "none");
        let long = go("long.txt", &vec![b'a'; TEXT_LIMIT + 10]);
        assert!(long.data.len() == TEXT_LIMIT && long.note.contains("256 KB"));
    }
}
