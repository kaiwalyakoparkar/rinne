//! Editor link (off by default, per project; core/src/ide.rs has the protocol notes). One WebSocket server per run of
//! Rinne on 127.0.0.1, a random port and a fresh token; one lock file, only while a session of a project with the
//! switch on runs, naming only those sessions' copies. A connected Claude Code is matched to its session by its working
//! folder. openDiff waits for your Accept or Reject in the file panel; Accept saves the file the same way the editor's
//! Save does (your click, noted in Activity). The file panel tells Claude Code which file and lines are selected.

use crate::loops::home;
use rinne_core::{ide as core, project, workspace::Workspace};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::{Message, WebSocket};

const MAX_MESSAGE: usize = 4 * 1024 * 1024;
const MAX_CONNS: usize = 16;
const MAX_PENDING: usize = 20;

/// The session a connected Claude Code works for.
#[derive(Clone, Debug, PartialEq)]
pub struct Sess { pub slug: String, pub name: String, pub copy: PathBuf }

/// A proposed change waiting for you.
#[derive(Clone, Serialize)]
pub struct Diff { id: u64, slug: String, session: String, at: String, rel: String, tab: String, patch: String, new_file: bool }

struct Pending { d: Diff, conn: u64, rpc: Value, base: Option<String>, text: String }

struct Conn { tx: mpsc::Sender<String>, sess: Option<Sess> }

pub struct Ide {
    pub port: u16,
    token: String,
    dir: PathBuf,
    conns: Mutex<HashMap<u64, Conn>>,
    pending: Mutex<Vec<Pending>>,
    /// What the lock file says now: the copies, or None = no lock file.
    lock: Mutex<Option<Vec<String>>>,
    /// Copies of sessions just started: kept in the lock file until their terminal shows as running.
    launched: Mutex<HashMap<String, Instant>>,
    next: AtomicU64,
    /// Which session a Claude Code process is (by pid).
    find: Box<dyn Fn(u32) -> Option<Sess> + Send + Sync>,
    /// Tell the page the waiting changes changed.
    changed: Box<dyn Fn() + Send + Sync>,
}

impl Ide {
    pub fn start(dir: PathBuf, find: Box<dyn Fn(u32) -> Option<Sess> + Send + Sync>, changed: Box<dyn Fn() + Send + Sync>) -> std::io::Result<Arc<Ide>> {
        let l = TcpListener::bind(("127.0.0.1", 0))?;
        let ide = Arc::new(Ide { port: l.local_addr()?.port(), token: core::new_token(), dir, conns: Default::default(), pending: Default::default(), lock: Default::default(), launched: Default::default(), next: AtomicU64::new(1), find, changed });
        let me = Arc::clone(&ide);
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                if me.conns.lock().unwrap().len() >= MAX_CONNS || !s.peer_addr().is_ok_and(|a| a.ip().is_loopback()) {
                    continue; // dropped: closed
                }
                let me = Arc::clone(&me);
                std::thread::spawn(move || me.serve(s));
            }
        });
        Ok(ide)
    }

    /// Only Claude Code with our token, asking for the "mcp" subprotocol, and not from a web page.
    fn admit(&self, req: &Request, mut resp: Response) -> Result<Response, ErrorResponse> {
        let h = |k: &str| req.headers().get(k).and_then(|v| v.to_str().ok());
        let deny = |code: u16| { let mut r = ErrorResponse::new(None); *r.status_mut() = tungstenite::http::StatusCode::from_u16(code).unwrap(); r };
        if !h("x-claude-code-ide-authorization").is_some_and(|t| core::same_token(t, &self.token)) {
            return Err(deny(401));
        }
        let own = [format!("http://127.0.0.1:{}", self.port), format!("http://localhost:{}", self.port)];
        if h("origin").is_some_and(|o| !own.iter().any(|x| x == o)) {
            return Err(deny(403));
        }
        if !h("sec-websocket-protocol").is_some_and(|p| p.split(',').any(|x| x.trim() == "mcp")) {
            return Err(deny(400));
        }
        resp.headers_mut().insert("sec-websocket-protocol", "mcp".parse().unwrap());
        Ok(resp)
    }

    fn serve(self: Arc<Self>, s: TcpStream) {
        let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
        let cfg = tungstenite::protocol::WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE)).max_frame_size(Some(MAX_MESSAGE));
        let Ok(mut ws) = tungstenite::accept_hdr_with_config(s, |q: &Request, r: Response| self.admit(q, r), Some(cfg)) else { return };
        let _ = ws.get_mut().set_read_timeout(Some(Duration::from_millis(100)));
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel::<String>();
        self.conns.lock().unwrap().insert(id, Conn { tx, sess: None });
        self.pump(id, &mut ws, &rx);
        self.conns.lock().unwrap().remove(&id);
        let before = self.pending.lock().unwrap().len();
        self.pending.lock().unwrap().retain(|p| p.conn != id);
        if self.pending.lock().unwrap().len() != before {
            (self.changed)();
        }
    }

    fn pump(&self, id: u64, ws: &mut WebSocket<TcpStream>, rx: &mpsc::Receiver<String>) {
        loop {
            match ws.read() {
                Ok(Message::Text(t)) => {
                    let m = serde_json::from_str::<Value>(t.as_str()).ok();
                    note("in", m.as_ref(), t.len());
                    if let Some(out) = m.and_then(|m| self.handle(id, &m)) {
                        let out = out.to_string();
                        note("out", serde_json::from_str(&out).ok().as_ref(), out.len());
                        if ws.send(Message::text(out)).is_err() { return; }
                    }
                }
                Ok(Message::Close(_)) => return,
                Ok(_) => {}
                Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
                Err(_) => return,
            }
            while let Ok(out) = rx.try_recv() {
                note("out", serde_json::from_str(&out).ok().as_ref(), out.len());
                if ws.send(Message::text(out)).is_err() { return; }
            }
            match ws.flush() {
                Ok(()) => {}
                Err(tungstenite::Error::Io(e)) if e.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(_) => return,
            }
        }
    }

    fn sess(&self, conn: u64) -> Option<Sess> {
        self.conns.lock().unwrap().get(&conn).and_then(|c| c.sess.clone())
    }

    /// One message from Claude Code; Some = the reply now (openDiff replies later, on your click).
    fn handle(&self, conn: u64, m: &Value) -> Option<Value> {
        if m["method"] == "ide_connected" {
            let s = m["params"]["pid"].as_u64().and_then(|p| u32::try_from(p).ok()).and_then(|p| (self.find)(p));
            if let Some(c) = self.conns.lock().unwrap().get_mut(&conn) { c.sess = s; }
            return None;
        }
        let (reply, done) = core::answer(m);
        if done {
            return reply;
        }
        let rpc = m.get("id").cloned()?;
        let args = &m["params"]["arguments"];
        let tab = args["tab_name"].as_str().unwrap_or("").to_owned();
        match m["params"]["name"].as_str() {
            Some("openDiff") => match self.open_diff(conn, rpc.clone(), args) {
                Ok(()) => None,
                Err(e) => Some(json!({"jsonrpc": "2.0", "id": rpc, "error": {"code": -32000, "message": e}})),
            },
            Some(name) => {
                // close_tab / closeAllDiffTabs: the question was answered in the terminal; drop it here.
                let all = name == "closeAllDiffTabs";
                let gone: Vec<Pending> = { let mut p = self.pending.lock().unwrap(); let (out, keep) = p.drain(..).partition(|x| x.conn == conn && (all || x.d.tab == tab)); *p = keep; out };
                for p in &gone { self.reply(p, core::text("TAB_CLOSED")); }
                if !gone.is_empty() { (self.changed)(); }
                Some(json!({"jsonrpc": "2.0", "id": rpc, "result": core::text(if all { "CLOSED_ALL_DIFF_TABS" } else { "TAB_CLOSED" })}))
            }
            None => None,
        }
    }

    fn open_diff(&self, conn: u64, rpc: Value, a: &Value) -> Result<(), String> {
        let s = self.sess(conn).ok_or("Rinne does not know which session this is.")?;
        let path = Path::new(a["new_file_path"].as_str().ok_or("No file path.")?);
        let text = a["new_file_contents"].as_str().ok_or("No new contents.")?.to_owned();
        if text.len() as u64 > project::TEXT_LIMIT {
            return Err("Rinne shows changes of up to 1 MB.".into());
        }
        // Only files of this session's own copy, by their real place.
        let (dir, leaf) = (path.parent().ok_or("No folder.")?.canonicalize().map_err(|_| "That folder does not exist.")?, path.file_name().ok_or("No file name.")?);
        let rel = dir.join(leaf).strip_prefix(&s.copy).map_err(|_| "Rinne shows changes only for files in the session's own copy.")?.to_string_lossy().into_owned();
        let root = s.copy.clone();
        let base = match std::fs::symlink_metadata(root.join(&rel)) {
            Ok(_) => Some(project::read_text(&root, &rel).map_err(|e| format!("{e:#}"))?),
            Err(_) => None,
        };
        let patch = patch(base.as_deref().unwrap_or(""), &text, &rel)?;
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let d = Diff { id, slug: s.slug, session: s.name.clone(), at: format!("session:{}", s.name), rel, tab: a["tab_name"].as_str().unwrap_or("").chars().take(200).collect(), patch, new_file: base.is_none() };
        let mut p = self.pending.lock().unwrap();
        if p.len() >= MAX_PENDING {
            return Err("Too many changes are waiting in Rinne already.".into());
        }
        p.push(Pending { d, conn, rpc, base, text });
        drop(p);
        (self.changed)();
        Ok(())
    }

    fn reply(&self, p: &Pending, result: Value) {
        if let Some(c) = self.conns.lock().unwrap().get(&p.conn) {
            let _ = c.tx.send(json!({"jsonrpc": "2.0", "id": p.rpc, "result": result}).to_string());
        }
    }

    pub fn diffs(&self) -> Vec<Diff> {
        self.pending.lock().unwrap().iter().map(|p| p.d.clone()).collect()
    }

    /// Your click. Accept saves through the editor's own save (a file changed since stays as it is and the change keeps
    /// waiting); Reject tells Claude Code no. Returns the session and file for Activity.
    pub fn answer(&self, id: u64, accept: bool, save: impl FnOnce(&Diff, Option<&str>, &str) -> Result<(), String>) -> Result<Diff, String> {
        let p = { let mut v = self.pending.lock().unwrap(); let i = v.iter().position(|p| p.d.id == id).ok_or("That change is not waiting any more.")?; v.remove(i) };
        if accept {
            if let Err(e) = save(&p.d, p.base.as_deref(), &p.text) {
                self.pending.lock().unwrap().push(p);
                return Err(e);
            }
            self.reply(&p, json!({"content": [{"type": "text", "text": "FILE_SAVED"}, {"type": "text", "text": p.text}]}));
        } else {
            self.reply(&p, core::text("DIFF_REJECTED"));
        }
        (self.changed)();
        Ok(p.d)
    }

    /// The file panel's file and selection, to the sessions of that project only.
    /// Only to the session whose own copy holds the file. Claude Code 2.1.334 drops a selection_changed without
    /// selection.start and .end, so a file that is only open goes as an empty selection at its start.
    pub fn selection(&self, path: &Path, sel: Option<[u32; 4]>, text: &str) {
        let at = |l: u32, c: u32| json!({"line": l, "character": c});
        let [a, b, c, d] = sel.unwrap_or([0; 4]);
        let file_url = format!("file://{}", path.to_string_lossy().split('/').map(url_part).collect::<Vec<_>>().join("/"));
        let msg = json!({"jsonrpc": "2.0", "method": "selection_changed", "params": {"selection": {"start": at(a, b), "end": at(c, d), "isEmpty": a == c && b == d}, "text": text.chars().take(100_000).collect::<String>(), "filePath": path, "fileUrl": file_url}}).to_string();
        for c in self.conns.lock().unwrap().values().filter(|c| c.sess.as_ref().is_some_and(|s| path.starts_with(&s.copy))) {
            let _ = c.tx.send(msg.clone());
        }
    }

    /// Keep the lock file to the copies given (plus ones started in the last minute); none = no lock file.
    pub fn sync_lock(&self, running: Vec<String>) {
        let mut copies = running;
        self.launched.lock().unwrap().retain(|c, at| { let keep = at.elapsed() < Duration::from_secs(60); if keep && !copies.contains(c) { copies.push(c.clone()); } keep });
        copies.sort();
        copies.dedup();
        let mut lock = self.lock.lock().unwrap();
        if copies.is_empty() {
            if lock.take().is_some() { core::remove_lock(&self.dir, self.port); }
        } else if lock.as_ref() != Some(&copies) {
            match core::write_lock(&self.dir, self.port, &self.token, &copies) {
                Ok(_) => *lock = Some(copies),
                Err(e) => eprintln!("rinne: editor link: {e:#}"),
            }
        }
    }

    pub fn launching(&self, copy: &str) {
        self.launched.lock().unwrap().insert(copy.to_owned(), Instant::now());
        let current = self.lock.lock().unwrap().clone().unwrap_or_default();
        self.sync_lock(current);
    }

    pub fn quit(&self) {
        if self.lock.lock().unwrap().take().is_some() { core::remove_lock(&self.dir, self.port); }
    }
}

/// A unified diff of old and new, by git, from files in a private temp folder that is removed after.
pub(crate) fn patch(old: &str, new: &str, rel: &str) -> Result<String, String> {
    use std::os::unix::fs::DirBuilderExt;
    static N: AtomicU64 = AtomicU64::new(0);
    let t = std::env::temp_dir().join(format!("rinne-diff-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    std::fs::DirBuilder::new().mode(0o700).create(&t).map_err(|e| e.to_string())?;
    let r = (|| {
        std::fs::write(t.join("a"), old).and_then(|_| std::fs::write(t.join("b"), new)).map_err(|e| e.to_string())?;
        let o = std::process::Command::new("git").current_dir(&t).args(["-c", "core.hooksPath=/dev/null", "diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--", "a", "b"]).output().map_err(|e| e.to_string())?;
        if o.status.code() == Some(0) || o.status.code() == Some(1) { Ok(String::from_utf8_lossy(&o.stdout).into_owned()) } else { Err(format!("Could not compare the change to {rel}.")) }
    })();
    let _ = std::fs::remove_dir_all(&t);
    r
}

/// A path part for a file:// URL: anything but plain letters percent-encoded.
fn url_part(p: &str) -> String {
    p.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// Debug log of the editor link: direction, method (or reply id) and size only, never file text. Owner-only, kept
/// under 1 MB by moving the old one to ide.log.1. Off until the link starts in the app (never in tests).
static LOG: Mutex<Option<PathBuf>> = Mutex::new(None);

fn note(dir: &str, m: Option<&Value>, size: usize) {
    let Some(p) = LOG.lock().unwrap().clone() else { return };
    let what = m.map_or("(not JSON)".to_string(), |m| match (m["method"].as_str(), m.get("id")) {
        (Some(x), _) if x == "tools/call" => format!("tools/call {}", m["params"]["name"].as_str().unwrap_or("?")),
        (Some(x), _) => x.to_string(),
        (None, Some(id)) => format!("reply to {id}{}", if m.get("error").is_some() { " (error)" } else { "" }),
        _ => "?".into(),
    });
    log_line(&p, &format!("{} {dir} {what} {size} bytes", now_s()), 1024 * 1024);
}

fn now_s() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// One line to an owner-only log, which moves to .log.1 past `max` bytes.
pub(crate) fn log_line(p: &Path, line: &str, max: u64) {
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    if let Some(d) = p.parent() { let _ = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(d); }
    if std::fs::metadata(p).is_ok_and(|m| m.len() > max) {
        let _ = std::fs::rename(p, p.with_extension("log.1"));
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(p) {
        let _ = writeln!(f, "{line}");
    }
}

// ---------------------------------------------------------------------------------------------------- the app

static IDE: Mutex<Option<Arc<Ide>>> = Mutex::new(None);
static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

fn lock_dir() -> PathBuf {
    core::lock_dir(std::env::var_os("CLAUDE_CONFIG_DIR").as_deref(), &dirs::home_dir().unwrap_or_default())
}

fn running() -> Option<Arc<Ide>> {
    IDE.lock().unwrap().clone()
}

/// The project's sessions that may use the link: switch on, Claude Code, not a bot's.
fn linked(ws: &Workspace) -> Vec<rinne_core::workspace::SessionRec> {
    if !project::state(ws).is_ok_and(|s| s.ide) { return vec![] }
    ws.active().unwrap_or_default().into_iter().filter(|s| s.kind != "shell" && !rinne_core::insight::is_bot(&home(), &ws.slug, &s.name)).collect()
}

/// A Claude Code process, by its working folder: a running session of a project with the switch on.
fn find(pid: u32) -> Option<Sess> {
    let cwd = core::pid_cwd(pid)?.canonicalize().ok()?;
    Workspace::list(&home()).into_iter().find_map(|ws| linked(&ws).into_iter().find_map(|s| {
        let copy = ws.session(&s.name).copy.canonicalize().ok()?;
        (cwd.starts_with(&copy)).then(|| Sess { slug: ws.slug.clone(), name: s.name, copy })
    }))
}

/// At start: our stale lock files go; then keep the lock file to the sessions that run.
pub fn init(app: tauri::AppHandle) {
    let _ = APP.set(app.clone());
    for p in core::sweep(&lock_dir()) {
        eprintln!("rinne: removed a stale editor-link file of an earlier Rinne: {}", p.display());
    }
    tauri::async_runtime::spawn(async move {
        use tauri::Manager;
        loop {
            tokio::time::sleep(Duration::from_secs(3)).await;
            let Some(ide) = running() else { continue };
            let terms = crate::sessions::terminals(&app.state::<crate::AppState>()).await.unwrap_or_default();
            let copies = tauri::async_runtime::spawn_blocking(move || Workspace::list(&home()).into_iter().flat_map(|ws| linked(&ws).into_iter()
                .filter(|s| terms.get(&crate::sessions::terminal_name(&ws.slug, &s.name)).is_some_and(|t| t.0 == "live"))
                .filter_map(|s| Some(ws.session(&s.name).copy.canonicalize().ok()?.to_string_lossy().into_owned())).collect::<Vec<_>>()).collect::<Vec<_>>()).await.unwrap_or_default();
            ide.sync_lock(copies);
        }
    });
}

/// A session of a project with the switch on is starting in `copy`: the port for CLAUDE_CODE_SSE_PORT. Starts the
/// server the first time, and writes the lock file with this copy in it now.
pub fn launching(copy: &Path) -> Result<u16, String> {
    *LOG.lock().unwrap() = Some(home().join("logs").join("ide.log"));
    let ide = {
        let mut g = IDE.lock().unwrap();
        match g.as_ref() {
            Some(i) => Arc::clone(i),
            None => {
                let changed = Box::new(|| { if let Some(a) = APP.get() { use tauri::Emitter; let _ = a.emit("ide", ()); } });
                let i = Ide::start(lock_dir(), Box::new(find), changed).map_err(|e| format!("The editor link could not start: {e}"))?;
                *g = Some(Arc::clone(&i));
                i
            }
        }
    };
    ide.launching(&copy.canonicalize().map_err(|e| e.to_string())?.to_string_lossy());
    Ok(ide.port)
}

pub fn quit() {
    if let Some(i) = running() { i.quit(); }
}

/// Is the editor link on for this project's session `name`?
pub fn wanted(ws: &Workspace, name: &str) -> bool {
    linked(ws).iter().any(|s| s.name == name)
}

#[tauri::command]
pub fn ide_diffs() -> Vec<Diff> {
    running().map(|i| i.diffs()).unwrap_or_default()
}

#[tauri::command(async)]
pub fn ide_answer(id: u64, accept: bool) -> Result<(), String> {
    let ide = running().ok_or("That change is not waiting any more.")?;
    let d = ide.answer(id, accept, |d, base, text| {
        let ws = Workspace::open(&home(), &d.slug).map_err(|e| format!("{e:#}"))?;
        let root = project::root(&ws, &d.at).map_err(|e| format!("{e:#}"))?;
        project::save(&root, &d.rel, base, text, false).map_err(|e| format!("{e:#}"))
    })?;
    if accept {
        crate::activity::session(&d.slug, &d.session, "You", "accepted a change", &format!("{} (editor link)", d.rel));
    }
    Ok(())
}

/// The file panel's open file and selection (lines and characters from 0), for that project's linked sessions.
#[tauri::command(async)]
pub fn ide_selection(slug: String, at: String, rel: String, sel: Option<[u32; 4]>, text: String) -> Result<(), String> {
    let Some(ide) = running() else { return Ok(()) };
    let ws = Workspace::open(&home(), &slug).map_err(|e| format!("{e:#}"))?;
    if !project::state(&ws).is_ok_and(|s| s.ide) { return Ok(()) }
    let (path, _) = project::open(&project::root(&ws, &at).map_err(|e| format!("{e:#}"))?, &rel).map_err(|e| format!("{e:#}"))?;
    ide.selection(&path, sel, &text);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tungstenite::client::IntoClientRequest;

    fn connect(port: u16, token: Option<&str>, proto: Option<&str>, origin: Option<&str>) -> Result<WebSocket<TcpStream>, String> {
        let mut req = format!("ws://127.0.0.1:{port}").into_client_request().unwrap();
        let h = req.headers_mut();
        if let Some(t) = token { h.insert("x-claude-code-ide-authorization", t.parse().unwrap()); }
        if let Some(p) = proto { h.insert("sec-websocket-protocol", p.parse().unwrap()); }
        if let Some(o) = origin { h.insert("origin", o.parse().unwrap()); }
        let s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        tungstenite::client::client(req, s).map(|(w, _)| w).map_err(|e| e.to_string())
    }

    fn call(ws: &mut WebSocket<TcpStream>, v: Value) -> Value {
        ws.send(Message::text(v.to_string())).unwrap();
        loop { if let Message::Text(t) = ws.read().unwrap() { return serde_json::from_str(t.as_str()).unwrap(); } }
    }

    #[test]
    fn the_debug_log_is_owner_only_and_rotates_at_1_mb() {
        let d = std::env::temp_dir().join(format!("rinne-ide-log-{}", std::process::id()));
        let p = d.join("logs/ide.log");
        log_line(&p, "one", 1024 * 1024);
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        std::fs::write(&p, vec![b'x'; 1024 * 1024 + 1]).unwrap();
        log_line(&p, "two", 1024 * 1024);
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "two\n");
        assert!(d.join("logs/ide.log.1").exists());
        assert_eq!(url_part("a b%"), "a%20b%25");
    }

    #[test]
    fn claude_code_connects_only_with_the_token_and_changes_wait_for_a_click() {
        let dir = std::env::temp_dir().join(format!("rinne-ide-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        struct T(PathBuf);
        impl T { fn path(&self) -> &Path { &self.0 } }
        let t = T(dir);
        let copy = t.path().canonicalize().unwrap().join("copy");
        std::fs::create_dir_all(copy.join("src")).unwrap();
        std::fs::write(copy.join("src/a.rs"), "one\n").unwrap();
        let c2 = copy.clone();
        let (tx, rx) = mpsc::channel::<()>();
        let tx = Mutex::new(tx);
        let ide = Ide::start(t.path().join("config/ide"), Box::new(move |pid| (pid == 42).then(|| Sess { slug: "lantern".into(), name: "fix".into(), copy: c2.clone() })), Box::new(move || { let _ = tx.lock().unwrap().send(()); })).unwrap();
        let tok = ide.token.clone();

        // The lock file: only while sessions run, only their copies.
        ide.sync_lock(vec![]);
        assert!(!t.path().join(format!("config/ide/{}.lock", ide.port)).exists());
        ide.sync_lock(vec![copy.to_string_lossy().into_owned()]);
        let lock: Value = serde_json::from_slice(&std::fs::read(t.path().join(format!("config/ide/{}.lock", ide.port))).unwrap()).unwrap();
        assert_eq!((lock["workspaceFolders"].clone(), lock["authToken"].as_str()), (json!([copy]), Some(tok.as_str())));

        for (tk, p, o) in [(None, Some("mcp"), None), (Some("wrong"), Some("mcp"), None), (Some(tok.as_str()), None, None), (Some(tok.as_str()), Some("mcp"), Some("https://example.com"))] {
            assert!(connect(ide.port, tk, p, o).is_err(), "{tk:?} {p:?} {o:?}");
        }
        let mut ws = connect(ide.port, Some(&tok), Some("mcp"), None).unwrap();
        assert_eq!(call(&mut ws, json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}))["id"], 1);
        let diff = |id: u64, file: &str| json!({"jsonrpc": "2.0", "id": id, "method": "tools/call", "params": {"name": "openDiff", "arguments": {"old_file_path": file, "new_file_path": file, "new_file_contents": "two\n", "tab_name": format!("tab{id}")}}});
        let a = copy.join("src/a.rs").to_string_lossy().into_owned();
        assert!(call(&mut ws, diff(2, &a))["error"].is_object(), "no session known yet");
        ws.send(Message::text(json!({"jsonrpc": "2.0", "method": "ide_connected", "params": {"pid": 42}}).to_string())).unwrap();
        assert!(call(&mut ws, diff(3, "/etc/hosts"))["error"]["message"].as_str().unwrap().contains("own copy"));
        assert!(call(&mut ws, diff(4, &format!("{}/../outside.txt", copy.display())))["error"].is_object());

        ws.send(Message::text(diff(5, &a).to_string())).unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let d = ide.diffs();
        assert_eq!((d.len(), d[0].rel.as_str(), d[0].at.as_str()), (1, "src/a.rs", "session:fix"));
        assert!(d[0].patch.contains("-one") && d[0].patch.contains("+two"), "{}", d[0].patch);
        // A failed save keeps it waiting; Reject answers no; nothing is written by Claude Code's call itself.
        assert!(ide.answer(d[0].id, true, |_, _, _| Err("changed on disk".into())).is_err());
        assert_eq!(ide.diffs().len(), 1);
        assert_eq!(std::fs::read_to_string(copy.join("src/a.rs")).unwrap(), "one\n");
        ide.answer(d[0].id, false, |_, _, _| unreachable!()).unwrap();
        let r = loop { if let Message::Text(t) = ws.read().unwrap() { break serde_json::from_str::<Value>(t.as_str()).unwrap(); } };
        assert_eq!((r["id"].clone(), r["result"]["content"][0]["text"].clone()), (json!(5), json!("DIFF_REJECTED")));

        // Accept saves through the given save, then says FILE_SAVED with the text.
        while rx.try_recv().is_ok() {}
        ws.send(Message::text(diff(6, &copy.join("src/new.rs").to_string_lossy()).to_string())).unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let d = ide.diffs();
        assert!(d[0].new_file);
        let saved = Mutex::new(None);
        ide.answer(d[0].id, true, |d, base, text| { *saved.lock().unwrap() = Some((d.rel.clone(), base.map(str::to_owned), text.to_owned())); Ok(()) }).unwrap();
        assert_eq!(saved.into_inner().unwrap(), Some(("src/new.rs".into(), None, "two\n".into())));
        let _ = rx.recv_timeout(Duration::from_secs(1));
        let r = loop { if let Message::Text(t) = ws.read().unwrap() { break serde_json::from_str::<Value>(t.as_str()).unwrap(); } };
        assert_eq!(r["result"]["content"], json!([{"type": "text", "text": "FILE_SAVED"}, {"type": "text", "text": "two\n"}]));

        // close_tab drops a waiting one; selections go to this project's sessions only.
        while rx.try_recv().is_ok() {}
        ws.send(Message::text(diff(7, &a).to_string())).unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let r8 = call(&mut ws, json!({"jsonrpc": "2.0", "id": 8, "method": "tools/call", "params": {"name": "close_tab", "arguments": {"tab_name": "tab7"}}}));
        let r7 = loop { if let Message::Text(t) = ws.read().unwrap() { break serde_json::from_str::<Value>(t.as_str()).unwrap(); } };
        let mut both = [r8["id"].as_u64(), r7["id"].as_u64()];
        both.sort();
        assert_eq!(both, [Some(7), Some(8)]);
        assert!([&r7, &r8].iter().all(|r| r["result"]["content"][0]["text"] == "TAB_CLOSED"));
        assert!(ide.diffs().is_empty());
        ide.selection(Path::new("/x/a.rs"), None, ""); // not in its copy: not sent
        ide.selection(&copy.join("src/a.rs"), Some([0, 0, 0, 3]), "one");
        let r = loop { if let Message::Text(t) = ws.read().unwrap() { break serde_json::from_str::<Value>(t.as_str()).unwrap(); } };
        assert_eq!((r["method"].as_str(), r["params"]["text"].as_str(), r["params"]["selection"]["end"]["character"].as_u64()), (Some("selection_changed"), Some("one"), Some(3)));

        ide.quit();
        assert!(!t.path().join(format!("config/ide/{}.lock", ide.port)).exists());
    }
}
