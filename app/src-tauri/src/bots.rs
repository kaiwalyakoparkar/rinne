//! Bot commands (M5). Starting a bot = starting a session named `bot-<slug>` in the bot's repo, with its job as the
//! first prompt, its memory in the system prompt, and its choices as Claude Code flags and permission rules (spec §5).
//! A chat is one Claude Code conversation in the bot's own copy; one of them runs at a time.

use crate::botscreen::{self, Answer};
use crate::loops::{home, which};
use crate::sessions::{at_prompt, checked, model_args, send_text, start_claude, terminal_name, terminals, StartOpts};
use crate::AppState;
use rinne_core::botchat::{self, Asking, Chat, Item};
use rinne_core::bots::{self, Bot, ChatStore, Queued, Roster};
use rinne_core::draft::project_dir;
use rinne_core::workspace::{check_terminal, Workspace};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tauri::State;

#[derive(Serialize)]
pub struct BotInfo {
    #[serde(flatten)]
    bot: Bot,
    memory: String,
    workspace: Option<String>,
    terminal: Option<String>,
    /// hc state of its terminal: live | finished | lost; None = never started / stopped
    state: Option<String>,
    activity: Option<String>,
    /// The bot's own copy of its repo (shown on Claude Code's folder-trust card).
    copy: Option<String>,
    folder: String,
    muted: bool,
    hidden: bool,
    /// You stopped it; otherwise Rinne keeps it running.
    stopped: bool,
    unread: bool,
    /// Newest reply: its first words and its time.
    last: String,
    last_at: String,
    /// Claude asks something (or shows a plan) and the bot waits for you.
    asking: bool,
    /// An allowed folder Claude Code asks about before it starts.
    folder_ask: Option<String>,
    queued: usize,
}

pub(crate) fn e<E: std::fmt::Display>(x: E) -> String {
    format!("{x:#}")
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn slugs() -> Vec<String> {
    bots::list(&home()).into_iter().map(|b| b.slug).collect()
}

/// The bot's current session: its newest active one.
fn current_session(ws: &Workspace, slug: &str) -> Option<String> {
    let others = slugs();
    ws.registry().ok()?.sessions.iter().rev().find(|s| s.status == "active" && bots::owns(&ws.slug, slug, &others, &s.name)).map(|s| s.name.clone())
}

/// A fresh name after the last copy was merged or discarded.
fn next_session(ws: &Workspace, slug: &str) -> Result<String, String> {
    let base = bots::session_base(&ws.slug, slug);
    let mut taken: Vec<String> = ws.registry().map_err(e)?.sessions.into_iter().map(|s| s.name).collect();
    taken.extend(bots::reserved(&ws.slug, slug, &slugs()));
    Ok(std::iter::once(base.clone()).chain((2..).map(|n| format!("{base}-{n}"))).find(|n| !taken.contains(n)).expect("a free name"))
}

/// Before a project is removed. Bots' sessions are not in the project's session list, so the user cannot merge or
/// discard them there: a bot that still works in this repo is named instead, and the copy of one that has moved to
/// another repo (or was deleted) is ended here, as Delete bot would have.
pub(crate) async fn let_project_go(st: &AppState, ws: &Workspace) -> Result<(), String> {
    for s in ws.active().map_err(e)? {
        let Some(b) = bots::list(&home()).into_iter().find(|b| bots::owns(&ws.slug, &b.slug, &slugs(), &s.name)) else { continue };
        if workspace_of(&b, std::slice::from_ref(ws)).is_some() {
            return Err(format!("{} (a bot) works in this project. Delete {} on the Bots page, or give it another repo there, first.", b.name, b.name));
        }
        crate::sessions::discard(st, &ws.slug, &s.name, "You", "Its bot works in another repo now; the project was removed.").await?;
    }
    Ok(())
}

fn workspace_of(b: &Bot, all: &[Workspace]) -> Option<Workspace> {
    let real = Path::new(&b.repo).canonicalize().ok();
    all.iter().find(|w| w.repo.to_string_lossy() == b.repo || real.as_deref() == Some(w.repo.as_path())).cloned()
}

/// The bot's workspace and current session there.
fn place(slug: &str) -> Result<(Workspace, String), String> {
    let b = bots::read(&home(), slug).map_err(e)?;
    let ws = workspace_of(&b, &Workspace::list(&home())).ok_or("This bot is not running. Start it first.")?;
    let name = current_session(&ws, slug).ok_or("This bot is not running. Start it first.")?;
    Ok((ws, name))
}

/// (terminal, its copy)
fn term_of(slug: &str) -> Result<(String, PathBuf), String> {
    let (ws, name) = place(slug)?;
    Ok((terminal_name(&ws.slug, &name), ws.session(&name).copy))
}

pub(crate) fn bot_terminal(slug: &str) -> Result<String, String> {
    term_of(slug).map(|t| t.0)
}

async fn bot_term(slug: &str, st: &AppState) -> Result<(String, rinne_engine::hc_client::HcClient), String> {
    Ok((bot_terminal(slug)?, st.client().await?))
}

fn user_home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or("no home folder".into())
}

// ---- transcripts ----

/// (session id, written ms, size, path) of every chat held in `copy`.
fn transcripts(copy: &Path) -> Vec<(String, u64, u64, PathBuf)> {
    let Ok(h) = user_home() else { return vec![] };
    std::fs::read_dir(project_dir(&h, copy)).into_iter().flatten().flatten().filter_map(|f| {
        let p = f.path();
        let id = p.file_name()?.to_str()?.strip_suffix(".jsonl")?.to_owned();
        let m = f.metadata().ok()?;
        let t = m.modified().ok()?.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_millis() as u64;
        (m.is_file() && bots::valid_uuid(&id)).then_some((id, t, m.len(), p))
    }).collect()
}

fn current_chat(copy: &Path, store: &ChatStore) -> Option<(String, u64, u64, PathBuf)> {
    let t = transcripts(copy);
    let files: Vec<(String, u64)> = t.iter().map(|x| (x.0.clone(), x.1)).collect();
    botchat::current_of(&files, &store.current, store.current_ms).map(|i| t[i].clone())
}

type Parsed = HashMap<PathBuf, (u64, u64, Arc<Chat>)>;

/// Parsed transcript, again only when the file changed (the page polls).
fn parsed(p: &Path, copy: &Path) -> Arc<Chat> {
    static CACHE: Mutex<Option<Parsed>> = Mutex::new(None);
    let stamp = |m: std::fs::Metadata| (m.len(), m.modified().ok().and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok()).map(|d| d.as_nanos() as u64).unwrap_or(0));
    let (len, t) = std::fs::metadata(p).map(stamp).unwrap_or((0, 0));
    if let Some((l, m, c)) = CACHE.lock().unwrap().get_or_insert_default().get(p) {
        if (*l, *m) == (len, t) {
            return c.clone();
        }
    }
    let c = Arc::new(botchat::parse(&String::from_utf8_lossy(&std::fs::read(p).unwrap_or_default()), copy));
    let mut g = CACHE.lock().unwrap();
    let map = g.get_or_insert_default();
    if map.len() > 80 {
        map.clear();
    }
    map.insert(p.to_path_buf(), (len, t, c.clone()));
    c
}

pub(crate) fn chat_of(slug: &str) -> Option<Arc<Chat>> {
    let (_, copy) = term_of(slug).ok()?;
    let (_, _, _, p) = current_chat(&copy, &ChatStore::load(&home(), slug))?;
    Some(parsed(&p, &copy))
}

/// A bot's chats, looked up once for many runs: (its copy, its chats, the running chat's id, whether it is in a turn).
pub(crate) struct Chats(PathBuf, Vec<(String, u64, u64, PathBuf)>, Option<String>, bool);

pub(crate) fn chats(slug: &str, terms: &HashMap<String, (String, Option<String>)>) -> Option<Chats> {
    let (term, copy) = term_of(slug).ok()?;
    let working = terms.get(&term).and_then(|t| t.1.as_deref()) == Some("working");
    let cur = current_chat(&copy, &ChatStore::load(&home(), slug)).map(|t| t.0);
    Some(Chats(copy.clone(), transcripts(&copy), cur, working))
}

/// How a schedule's run (schedule `id`, logged at `at_ms`) ended in these chats.
pub(crate) fn run_end(c: &Chats, id: &str, at_ms: i64) -> Option<botchat::RunEnd> {
    let now = now_ms() as i64;
    c.1.iter()
        .filter(|t| t.1 as i64 >= at_ms - 120_000) // a chat not written since the run cannot hold it
        .filter_map(|t| botchat::run_end(&parsed(&t.3, &c.0), id, at_ms, c.3 && c.2.as_ref() == Some(&t.0), now))
        .min_by_key(|x| x.0)
        .map(|x| x.1)
}

/// Claude's open question, checked to be the one the UI means.
fn open_question(slug: &str, id: &str) -> Result<Asking, String> {
    chat_of(slug).and_then(|c| c.asking.clone()).filter(|a| a.id == id).ok_or("That question was already answered.".into())
}

// ---- roster ----

#[tauri::command]
pub async fn bot_list(st: State<'_, AppState>) -> Result<Vec<BotInfo>, String> {
    let terms = terminals(&st).await.unwrap_or_default();
    // Only a bot with allowed folders that is live and not in a turn can show that question: read just those screens.
    let mut asks: HashMap<String, String> = HashMap::new();
    for b in bots::list(&home()).into_iter().filter(|b| !b.add_dirs.is_empty()) {
        let Ok(term) = bot_terminal(&b.slug) else { continue };
        if terms.get(&term).is_some_and(|t| t.0 == "live" && !matches!(t.1.as_deref(), Some("working" | "done"))) {
            if let Ok(hc) = st.client().await {
                if let Some((f, _)) = botscreen::read(&hc, &term).await.ok().and_then(|s| botchat::folder_ask(&s)) {
                    asks.insert(b.slug, f);
                }
            }
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let ws = Workspace::list(&home());
        let roster = Roster::load(&home());
        bots::list(&home()).into_iter().map(|b| {
            let w = workspace_of(&b, &ws);
            let sess = w.as_ref().and_then(|w| current_session(w, &b.slug).map(|n| (w, n)));
            let term = sess.as_ref().map(|(w, n)| terminal_name(&w.slug, n));
            let copy = sess.as_ref().map(|(w, n)| w.session(n).copy);
            let t = term.as_ref().and_then(|t| terms.get(t));
            let store = ChatStore::load(&home(), &b.slug);
            let chat = copy.as_ref().and_then(|c| current_chat(c, &store).map(|x| parsed(&x.3, c)));
            let en = roster.bots.get(&b.slug).cloned().unwrap_or_default();
            let working = t.is_some_and(|t| t.1.as_deref() == Some("working"));
            let last = chat.as_ref().and_then(|c| botchat::last_news(c, working));
            let last_at = last.map(|i| i.at.clone()).unwrap_or_default();
            let live = t.is_some_and(|t| t.0 == "live");
            BotInfo {
                memory: std::fs::read_to_string(bots::dir(&home(), &b.slug).join("memory.md")).unwrap_or_default(),
                workspace: w.as_ref().map(|w| w.slug.clone()),
                state: t.map(|t| t.0.clone()),
                activity: t.and_then(|t| t.1.clone()),
                terminal: term,
                copy: copy.map(|c| c.to_string_lossy().into_owned()),
                unread: en.unread || last_at > en.seen,
                folder: en.folder,
                muted: en.muted,
                hidden: en.hidden,
                stopped: en.stopped,
                last: last.map(|i| i.text.split_whitespace().take(16).collect::<Vec<_>>().join(" ")).unwrap_or_default(),
                last_at,
                asking: live && chat.as_ref().is_some_and(|c| c.asking.is_some()),
                folder_ask: asks.get(&b.slug).cloned(),
                queued: store.queue.len(),
                bot: b,
            }
        }).collect()
    }).await.map_err(e)
}

#[derive(Deserialize)]
pub struct RosterPatch {
    folder: Option<String>,
    muted: Option<bool>,
    hidden: Option<bool>,
    unread: Option<bool>,
    /// Time of the newest reply you have seen.
    seen: Option<String>,
}

static ROSTER: Mutex<()> = Mutex::new(());

fn roster_update<T>(f: impl FnOnce(&mut Roster) -> Result<T, String>) -> Result<T, String> {
    let _g = ROSTER.lock().unwrap_or_else(|p| p.into_inner());
    let mut r = Roster::load(&home());
    let out = f(&mut r)?;
    r.save(&home()).map_err(e)?;
    Ok(out)
}

#[tauri::command(async)]
pub fn bot_roster_set(slug: String, patch: RosterPatch) -> Result<(), String> {
    bots::read(&home(), &slug).map_err(e)?;
    roster_update(|r| {
        if let Some(f) = patch.folder.as_ref().filter(|f| !f.is_empty() && !r.folders.contains(f)) {
            return Err(format!("No folder named {f}."));
        }
        let en = r.bots.entry(slug).or_default();
        if let Some(v) = patch.folder { en.folder = v; }
        if let Some(v) = patch.muted { en.muted = v; }
        if let Some(v) = patch.hidden { en.hidden = v; }
        if let Some(v) = patch.unread { en.unread = v; }
        if let Some(v) = patch.seen.filter(|v| v.len() < 40 && *v > en.seen) { en.seen = v; }
        Ok(())
    })
}

#[tauri::command(async)]
pub fn bot_folders() -> Vec<String> {
    Roster::load(&home()).folders
}

/// old "" = create; new "" = remove (its bots move out); both = rename.
#[tauri::command(async)]
pub fn bot_folder(old: String, new: String) -> Result<Vec<String>, String> {
    roster_update(|r| { r.folder(&old, &new).map_err(e)?; Ok(r.folders.clone()) })
}

#[tauri::command(async)]
pub fn bot_duplicate(slug: String) -> Result<String, String> {
    bots::duplicate(&home(), &slug).map_err(e)
}

/// create = true for New bot (refuses an existing name). Returns the slug.
#[tauri::command(async)]
pub fn bot_save(bot: Bot, memory: Option<String>, create: bool) -> Result<String, String> {
    let mut bot = bot;
    let repo = rinne_core::workspace::clean_path(&bot.repo);
    if !repo.join(".git").exists() {
        return Err(format!("Repo: {} is not a git repository. Pick the folder that has your project's .git in it.", repo.display()));
    }
    bot.repo = repo.to_string_lossy().into_owned();
    check_settings(&mut bot)?;
    bots::save(&home(), &bot, memory.as_deref(), create).map_err(e)
}

/// Model, effort, permission mode and allowed folders: the same check sessions go through.
fn start_flags(b: &Bot, model: &str) -> Result<Vec<String>, String> {
    Ok(checked(&StartOpts { model: model.into(), effort: b.effort.clone(), mode: b.mode.clone(), add_dirs: b.add_dirs.clone(), ..Default::default() })?.1)
}

/// Everything that later becomes a Claude Code flag, against allow-lists; folders are made real paths.
fn check_settings(b: &mut Bot) -> Result<(), String> {
    model_args(&b.backup_model, "")?;
    let flags = start_flags(b, &b.model)?;
    b.add_dirs = flags.windows(2).filter(|w| w[0] == "--add-dir").map(|w| w[1].clone()).collect();
    if !["", "interrupt"].contains(&b.when_busy.as_str()) || !["", "needs", "none"].contains(&b.notify.as_str()) {
        return Err("Unknown setting.".into());
    }
    if !b.face.is_empty() && !b.face.parse::<u8>().is_ok_and(|n| n < 12) {
        return Err("Unknown face.".into());
    }
    if let Some(s) = b.skills_off.iter().find(|s| !bots::valid_skill(s)) {
        return Err(format!("Unknown skill {s:?}."));
    }
    let h = user_home()?;
    for d in b.deny_dirs.iter_mut() {
        *d = bots::check_dir(d, &h).map_err(e)?;
    }
    Ok(())
}

/// Claude Code flags for this bot. Every value is checked here again: bot.md sits on disk and these reach a shell line
/// (claude_argv quotes each one as well).
fn bot_args(b: &Bot, model_now: &str, system: &str) -> Result<Vec<String>, String> {
    let mut b = b.clone();
    check_settings(&mut b)?;
    let mut a = vec!["--append-system-prompt".to_string(), system.to_owned()];
    a.extend(start_flags(&b, if model_now.is_empty() { &b.model } else { model_now })?);
    let mut deny: Vec<String> = vec![];
    if !b.tools.iter().any(|t| t == "shell") {
        deny.push("Bash".into());
    }
    if !b.tools.iter().any(|t| t == "web") {
        deny.extend(["WebFetch".into(), "WebSearch".into()]);
    }
    for d in &b.deny_dirs {
        deny.extend([format!("Read(/{d}/**)"), format!("Edit(/{d}/**)")]); // "//abs" = absolute path
    }
    deny.extend(b.skills_off.iter().map(|s| format!("Skill({s})")));
    if !deny.is_empty() {
        a.push("--disallowedTools".into());
        a.extend(deny);
    }
    Ok(a)
}

fn system_prompt(b: &Bot, memory_path: &Path, memory: &str) -> String {
    let mut s = format!(
        "You are {}, a bot in Rinne. Role: {}. You work in your own copy of {}. Keep short notes for your next run in {}, one per line starting with \"- \" \
         (you may edit that file; nothing else outside your copy). Anything that leaves your copy waits for the user's approval.\n\nYour job:\n{}\n",
        b.name, b.role, b.repo, memory_path.display(), b.job
    );
    if b.plan_first {
        s += "\nBefore you change anything, show a short plan and wait for the user to say go.\n";
    }
    s + &bots::Defaults::rules_note(&home()) + &bots::taught_note(&home(), &b.slug) + &format!("\nYour notes so far:\n{memory}")
}

// ---- start, stop ----

enum How {
    /// Carry on the current chat, or open a new one. The job reaches Claude through the system prompt, never as a message.
    Continue,
    New,
    /// A new chat that starts with this message.
    NewWith(String),
    Resume(String),
}

/// One per bot: one start at a time, so Rinne's own restart never comes between you and a chat you just opened.
fn start_lock(slug: &str) -> Arc<tokio::sync::Mutex<()>> {
    static STARTS: Mutex<Option<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = Mutex::new(None);
    Arc::clone(STARTS.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_default().entry(slug.into()).or_default())
}

fn stopped(slug: &str) -> bool {
    Roster::load(&home()).bots.get(slug).is_some_and(|r| r.stopped)
}

fn set_stopped(slug: &str, on: bool) -> Result<(), String> {
    if stopped(slug) == on {
        return Ok(());
    }
    roster_update(|r| { r.bots.entry(slug.into()).or_default().stopped = on; Ok(()) })
}

/// You pressed Start (or New chat, opened a chat…): starts it (again) now, and a bot you stopped runs again from here on.
/// Only these, your own commands, undo Stop.
async fn start(st: &AppState, slug: &str, how: How) -> Result<String, String> {
    let _g = start_lock(slug).lock_owned().await;
    set_stopped(slug, false)?;
    start_now(st, slug, how).await
}

fn stopped_error(slug: &str) -> String {
    let name = bots::read(&home(), slug).map(|b| b.name).unwrap_or_else(|_| slug.into());
    format!("You stopped {name}. Start it on the Bots page and it carries on.")
}

/// What Rinne starts by itself (a schedule, a flow, a waiting message): never a bot you stopped. Stop is looked at
/// under the lock: bot_stop sets it before it takes the lock, so a start can never come right after a Stop.
async fn start_auto(st: &AppState, slug: &str, how: How) -> Result<String, String> {
    let _g = start_lock(slug).lock_owned().await;
    if stopped(slug) {
        return Err(stopped_error(slug));
    }
    start_now(st, slug, how).await
}

async fn start_now(st: &AppState, slug: &str, how: How) -> Result<String, String> {
    let b = bots::read(&home(), slug).map_err(e)?;
    let ws = Workspace::open_or_create(&home(), Path::new(&b.repo)).map_err(e)?;
    // Same own copy as last run; a fresh one once the last was merged or discarded.
    let (name, s) = match current_session(&ws, slug) {
        Some(n) => (n.clone(), ws.session(&n)),
        None => {
            let n = next_session(&ws, slug)?;
            check_terminal(&ws.slug, &n).map_err(e)?; // before a copy is made for nothing
            let s = ws.new_session(&n, &b.job).map_err(e)?;
            (n, s)
        }
    };
    check_terminal(&ws.slug, &name).map_err(e)?;
    let term = terminal_name(&ws.slug, &name);
    let store = ChatStore::load(&home(), slug);
    let have = transcripts(&s.copy);
    let (id, resume, prompt) = match how {
        How::New => (bots::uuid(), false, None),
        How::NewWith(text) => (bots::uuid(), false, Some(text)),
        How::Resume(id) => {
            if !have.iter().any(|t| t.0 == id) {
                return Err("That chat belongs to an earlier copy of the repo, so it can be read but not continued.".into());
            }
            (id, true, None)
        }
        How::Continue => match current_chat(&s.copy, &store) {
            Some(t) => (t.0, true, None),
            None => (bots::uuid(), false, None),
        },
    };
    let bdir = bots::dir(&home(), slug);
    let memory = bdir.join("memory.md");
    let model_now = if resume { store.model_now.clone() } else { String::new() };
    let mut extra = bot_args(&b, &model_now, &system_prompt(&b, &memory, &std::fs::read_to_string(&memory).unwrap_or_default()))?;
    extra.extend([if resume { "--resume" } else { "--session-id" }.to_string(), id.clone()]);
    if let Ok(hc) = st.client().await {
        let _ = hc.kill(&term).await; // a finished or lost run of this bot, or the chat before this one
    }
    ChatStore::update(&home(), slug, |c| { c.current = id; c.current_ms = now_ms(); c.model_now = model_now; }).map_err(e)?;
    let env = HashMap::from([
        ("RINNE_HOME".to_string(), home().to_string_lossy().into_owned()),
        ("RINNE_WORKSPACE".to_string(), ws.slug.clone()),
        ("RINNE_SESSION".to_string(), name.clone()),
        ("RINNE_SESSION_DIR".to_string(), s.copy.to_string_lossy().into_owned()),
        ("RINNE_GATE_SOCK".to_string(), home().join("gate.sock").to_string_lossy().into_owned()),
        ("RINNE_WRITE_ALSO".to_string(), bdir.to_string_lossy().into_owned()),
        ("RINNE_BOT".to_string(), slug.to_owned()), // its tables (sessions MCP server, gate hook)
    ]);
    let labels = HashMap::from([("app".to_string(), "rinne".to_string()), ("workspace".to_string(), ws.slug.clone()), ("session".to_string(), name.clone()), ("bot".to_string(), slug.to_owned())]);
    start_claude(st, &term, &s.dir, &s.copy, env, labels, &extra, prompt.as_deref()).await?;
    Ok(term)
}

#[tauri::command]
pub async fn bot_start(slug: String, st: State<'_, AppState>) -> Result<String, String> {
    start(&st, &slug, How::Continue).await
}

/// Running, unless you stopped it: that stays your call. true = it was not running and was started now.
pub(crate) async fn ensure_started(st: &AppState, slug: &str) -> Result<bool, String> {
    let _g = start_lock(slug).lock_owned().await;
    if stopped(slug) {
        return Err(stopped_error(slug)); // under the lock, as in start_auto
    }
    if term_status(st, slug).await?.0 == "live" {
        return Ok(false);
    }
    start_now(st, slug, How::Continue).await.map(|_| true)
}

/// Every 10 s: a bot that is not running and that you did not stop is started again, at most once a minute each (a
/// bot that cannot start, say its repo moved, is not tried over and over). Also starts every bot when Rinne opens.
pub fn keep_running(app: tauri::AppHandle) {
    use tauri::Manager;
    tauri::async_runtime::spawn(async move {
        let mut tried: HashMap<String, std::time::Instant> = HashMap::new();
        loop {
            let st = app.state::<AppState>();
            if let Ok(terms) = terminals(&st).await {
                let down: Vec<String> = tauri::async_runtime::spawn_blocking(move || {
                    let roster = Roster::load(&home());
                    slugs().into_iter().filter(|s| !roster.bots.get(s).is_some_and(|r| r.stopped))
                        .filter(|s| !bot_terminal(s).ok().and_then(|t| terms.get(&t)).is_some_and(|t| t.0 == "live")).collect()
                }).await.unwrap_or_default();
                tried.retain(|_, at| at.elapsed() < Duration::from_secs(60));
                for slug in down {
                    if tried.contains_key(&slug) {
                        continue;
                    }
                    // Found running after all (you just started it) = not a try; a start or a failure is.
                    if ensure_started(&st, &slug).await.unwrap_or(true) {
                        tried.insert(slug, std::time::Instant::now());
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
    });
}

/// A fresh conversation; the earlier one stays in the list.
#[tauri::command]
pub async fn bot_new_chat(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    start(&st, &slug, How::New).await.map(|_| ())
}

/// Carry on an earlier chat.
#[tauri::command]
pub async fn bot_chat_open(slug: String, id: String, st: State<'_, AppState>) -> Result<(), String> {
    start(&st, &slug, How::Resume(id)).await.map(|_| ())
}

/// After a usage limit, on the user's click: the same chat on the backup model.
#[tauri::command]
pub async fn bot_use_backup(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    let b = bots::read(&home(), &slug).map_err(e)?;
    if b.backup_model.is_empty() {
        return Err("Pick a backup model in the bot's settings first.".into());
    }
    ChatStore::update(&home(), &slug, |c| c.model_now = b.backup_model.clone()).map_err(e)?;
    start(&st, &slug, How::Continue).await.map(|_| ())
}

#[tauri::command]
pub async fn bot_stop(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    set_stopped(&slug, true)?; // first, so Rinne does not start it again
    let _g = start_lock(&slug).lock_owned().await; // after a start that is under way
    let Ok((term, _)) = term_of(&slug) else { return Ok(()) };
    let hc = st.client().await?;
    match hc.kill(&term).await {
        Ok(()) => Ok(()),
        Err(x) => Err(st.fail(x).await),
    }
}

/// Stop what it is doing now: press the stop key in the bot's session; it waits until you resume or write to it.
#[tauri::command]
pub async fn bot_pause(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    let (term, hc) = bot_term(&slug, &st).await?;
    hc.call("terminal.interrupt", json!({"terminal": term})).await.map(|_| ()).map_err(e)
}

#[tauri::command]
pub async fn bot_resume(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    send_checked(&st, &slug, "Continue where you stopped.").await
}

/// Ends the bot and removes its copy and branch; its folder (bot.md, memories, attachments) goes to the Trash. The UI
/// confirms first.
#[tauri::command]
pub async fn bot_delete(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    let b = bots::read(&home(), &slug).map_err(e)?;
    set_stopped(&slug, true)?; // Rinne must not start it again while its copy goes
    if let Some(ws) = workspace_of(&b, &Workspace::list(&home())) {
        if let Some(name) = current_session(&ws, &slug) {
            if let Ok(hc) = st.client().await {
                let _ = hc.kill(&terminal_name(&ws.slug, &name)).await;
            }
            ws.discard(&name).map_err(e)?;
        }
    }
    trash(&bots::dir(&home(), &slug))?;
    crate::activity::bot_deleted(&b.name);
    roster_update(|r| { r.bots.remove(&slug); Ok(()) })
}

/// Move to the macOS Trash (Finder can put it back).
pub(crate) fn trash(p: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{NSFileManager, NSString, NSURL};
        let url = NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy()));
        NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&url, None)
            .map_err(|x| format!("Could not move {} to the Trash: {}", p.display(), x.localizedDescription()))
    }
    #[cfg(not(target_os = "macos"))]
    Err(format!("Could not move {} to the Trash.", p.display()))
}

// ---- chat ----

/// (hc state, status, turn) of the bot's terminal; ("", null, 0) when there is none.
pub(crate) async fn term_status(st: &AppState, slug: &str) -> Result<(String, Value, u64), String> {
    let Ok((term, _)) = term_of(slug) else { return Ok((String::new(), Value::Null, 0)) };
    let hc = st.client().await?;
    let v = match hc.call("terminal.list", json!({"all": true})).await { Ok(v) => v, Err(x) => return Err(st.fail(x).await) };
    Ok(v["terminals"].as_array().into_iter().flatten().find(|t| t["name"] == term.as_str())
        .map(|t| (t["state"].as_str().unwrap_or("").to_owned(), t["status"].clone(), t["turn"].as_u64().unwrap_or(0))).unwrap_or_default())
}

pub(crate) fn word(status: &Value) -> &str {
    status["state"].as_str().or(status.as_str()).unwrap_or("")
}

/// Which schedule sent a bot its last message ("" = you or a channel), and at which turn that was.
static LAST: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
static SENT: Mutex<Option<HashMap<String, (u64, std::time::Instant)>>> = Mutex::new(None);
/// One per bot. Held while a message that waited, or a schedule's, goes out, and by a flow until it read the answer:
/// nothing that Rinne sends by itself comes in between.
static TURNS: Mutex<Option<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = Mutex::new(None);
/// Waiting messages a flow of this run of Rinne looks after.
static TICKETS: Mutex<Vec<String>> = Mutex::new(vec![]);

fn turn_of(slug: &str) -> Arc<tokio::sync::Mutex<()>> {
    Arc::clone(TURNS.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_default().entry(slug.into()).or_default())
}

fn set_last(slug: &str, schedule: &str) {
    LAST.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_default().insert(slug.into(), schedule.into());
}

pub(crate) fn last_sent(slug: &str) -> Option<String> {
    LAST.lock().unwrap_or_else(|p| p.into_inner()).as_ref()?.get(slug).cloned()
}

/// At its prompt with nothing open, so a message goes straight in.
pub(crate) async fn ready(st: &AppState, slug: &str) -> Result<bool, String> {
    let (state, status, turn) = term_status(st, slug).await?;
    // hc may still say "done" for the turn before our last message: wait for the turn to change.
    if SENT.lock().unwrap_or_else(|p| p.into_inner()).as_ref().and_then(|m| m.get(slug)).is_some_and(|(t, when)| *t == turn && when.elapsed() < Duration::from_secs(20)) {
        return Ok(false);
    }
    if chat_of(slug).is_some_and(|c| c.asking.is_some()) {
        return Ok(false);
    }
    // Continued or new chats have had no turn yet: idle for a while is their prompt (send_checked looks at the screen).
    let fresh = state == "live" && turn == 0 && word(&status) == "idle" && now_ms().saturating_sub(ChatStore::load(&home(), slug).current_ms) > 8000;
    Ok(fresh || at_prompt(&json!(state), &status, &json!(turn)))
}

/// Type a message, unless the folder-trust question is up (hc may call that screen idle before its first turn).
pub(crate) async fn send_checked(st: &AppState, slug: &str, text: &str) -> Result<(), String> {
    let (term, hc) = bot_term(slug, st).await?;
    let screen = botscreen::read(&hc, &term).await?;
    if screen.contains("Yes, I trust this folder") || botchat::folder_ask(&screen).is_some() {
        return Err("Claude Code asks whether to trust its folder. Answer that first; your message was not sent.".into());
    }
    if botchat::menu_up(&screen) {
        return Err("Claude Code shows a choice on the bot's screen. Open its session and answer that first; your message was not sent.".into());
    }
    let turn = term_status(st, slug).await?.2;
    send_text(st, &term, text).await?;
    SENT.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_default().insert(slug.into(), (turn, std::time::Instant::now()));
    set_last(slug, "");
    Ok(())
}

/// The bot's chat (B1–B7): its current Claude Code transcript as messages and progress lines.
#[tauri::command(async)]
pub fn bot_thread(slug: String) -> Result<Vec<rinne_core::draft::Item>, String> {
    bots::read(&home(), &slug).map_err(e)?;
    let Ok((_, copy)) = term_of(&slug) else { return Ok(vec![]) };
    let Some(t) = current_chat(&copy, &ChatStore::load(&home(), &slug)) else { return Ok(vec![]) };
    Ok(rinne_core::draft::thread(&String::from_utf8_lossy(&std::fs::read(t.3).map_err(e)?), &copy))
}

#[derive(Serialize)]
pub struct ChatView {
    stamp: String,
    id: String,
    /// The running chat (others are read-only until continued).
    current: bool,
    title: String,
    items: Vec<Item>,
    model: String,
    used: u64,
    window: u64,
    asking: Option<Asking>,
    limit: Option<String>,
    /// The backup model in use, if you switched to it.
    model_now: String,
    reactions: std::collections::BTreeMap<String, Vec<String>>,
    pins: Vec<String>,
    hidden: Vec<String>,
    queue: Vec<Queued>,
}

struct ChatFile {
    id: String,
    at_ms: u64,
    size: u64,
    path: PathBuf,
    copy: PathBuf,
    /// In the copy the bot works in now, so it can be continued.
    here: bool,
}

/// Every chat of this bot, newest first.
fn chat_files(slug: &str) -> Result<Vec<ChatFile>, String> {
    let b = bots::read(&home(), slug).map_err(e)?;
    let mut out = vec![];
    if let Some(ws) = workspace_of(&b, &Workspace::list(&home())) {
        let (cur, others) = (current_session(&ws, slug), slugs());
        for s in ws.registry().map_err(e)?.sessions.iter().filter(|s| bots::owns(&ws.slug, slug, &others, &s.name)) {
            let copy = ws.session(&s.name).copy;
            out.extend(transcripts(&copy).into_iter().map(|(id, at_ms, size, path)| ChatFile { id, at_ms, size, path, copy: copy.clone(), here: cur.as_deref() == Some(&s.name) }));
        }
    }
    // Past Claude Code conversations you imported: read only.
    for (id, path) in bots::imported(&home(), slug) {
        let Ok(m) = std::fs::metadata(&path) else { continue };
        let at_ms = m.modified().ok().and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        if !out.iter().any(|f| f.id == id) {
            out.push(ChatFile { id, at_ms, size: m.len(), path, copy: PathBuf::from(&b.repo), here: false });
        }
    }
    out.sort_by_key(|f| std::cmp::Reverse(f.at_ms));
    Ok(out)
}

/// A chat to make a Harness job from (`chat` = its id, None = the running one): the bot, the transcript, the copy.
pub(crate) fn chat_file(slug: &str, chat: Option<&str>) -> Result<(Bot, PathBuf, PathBuf), String> {
    let b = bots::read(&home(), slug).map_err(e)?;
    let (path, copy) = match chat {
        Some(id) => chat_files(slug)?.into_iter().find(|f| f.id == id).map(|f| (f.path, f.copy)).ok_or("That chat is gone.")?,
        None => term_of(slug).ok().and_then(|(_, copy)| current_chat(&copy, &ChatStore::load(&home(), slug)).map(|t| (t.3, copy))).ok_or("This bot has no chat yet.")?,
    };
    Ok((b, path, copy))
}

/// The first words you wrote; not the bot's job, which older chats open with (the chat page hides that turn too).
fn title_of(c: &Chat, job: &str) -> String {
    c.items.iter().find(|i| i.kind == "user" && (job.trim().is_empty() || i.text.trim() != job.trim())).map(|i| i.text.split_whitespace().take(9).collect::<Vec<_>>().join(" ")).unwrap_or_else(|| "New chat".into())
}

/// None when nothing changed since `stamp`, so polling stays cheap.
#[tauri::command(async)]
pub fn bot_chat(slug: String, chat: Option<String>, stamp: Option<String>) -> Result<Option<ChatView>, String> {
    let job = bots::read(&home(), &slug).map_err(e)?.job;
    let store = ChatStore::load(&home(), &slug);
    let now = term_of(&slug).ok().and_then(|(_, c)| current_chat(&c, &store).map(|t| (t.0, t.3, c.clone())));
    let cur_id = now.as_ref().map(|n| n.0.clone()).unwrap_or_else(|| store.current.clone());
    let file = match chat.as_ref().filter(|c| **c != cur_id) {
        Some(id) => {
            let f = chat_files(&slug)?.into_iter().find(|f| f.id == *id).ok_or("That chat is gone.")?;
            Some((f.id, f.path, f.copy))
        }
        None => now,
    };
    let meta = |p: &Path| std::fs::metadata(p).ok().map(|m| format!("{}-{:?}", m.len(), m.modified().ok())).unwrap_or_default();
    let new = format!("{slug}|{:?}|{}|{}|{cur_id}", file.as_ref().map(|f| &f.0), file.as_ref().map(|f| meta(&f.1)).unwrap_or_default(), meta(&ChatStore::path(&home(), &slug)));
    if stamp.as_deref() == Some(&new) {
        return Ok(None);
    }
    let id = file.as_ref().map(|f| f.0.clone()).unwrap_or_else(|| cur_id.clone());
    let c = file.map(|f| (*parsed(&f.1, &f.2)).clone()).unwrap_or_default();
    Ok(Some(ChatView {
        stamp: new,
        current: id == cur_id,
        title: store.chats.get(&id).map(|n| n.name.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| title_of(&c, &job)),
        id,
        items: c.items,
        model: c.model,
        used: c.used,
        window: c.window,
        asking: c.asking,
        limit: c.limit,
        model_now: store.model_now,
        reactions: store.reactions,
        pins: store.pins,
        hidden: store.hidden,
        queue: store.queue,
    }))
}

#[derive(Serialize)]
pub struct ChatRow {
    id: String,
    title: String,
    archived: bool,
    at_ms: u64,
    size: u64,
    current: bool,
    resumable: bool,
    /// Where the search words are: (message id, the words around them).
    hits: Vec<(String, String)>,
}

#[tauri::command(async)]
pub fn bot_chats(slug: String, q: String) -> Result<Vec<ChatRow>, String> {
    let q = q.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let job = bots::read(&home(), &slug).map(|b| b.job).unwrap_or_default();
    let files = chat_files(&slug)?;
    let store = ChatStore::load(&home(), &slug);
    let cur = term_of(&slug).ok().and_then(|(_, c)| current_chat(&c, &store)).map(|t| t.0).unwrap_or_else(|| store.current.clone());
    Ok(files.into_iter().filter_map(|f| {
        let c = parsed(&f.path, &f.copy);
        if c.items.is_empty() {
            return None;
        }
        let n = store.chats.get(&f.id).cloned().unwrap_or_default();
        let title = if n.name.is_empty() { title_of(&c, &job) } else { n.name };
        let hits: Vec<(String, String)> = if q.is_empty() { vec![] } else {
            c.items.iter().filter(|i| i.kind != "step").filter_map(|i| around(&i.text, &q).map(|w| (i.id.clone(), w))).take(5).collect()
        };
        if !q.is_empty() && hits.is_empty() && !title.to_lowercase().contains(&q) {
            return None;
        }
        Some(ChatRow { current: f.id == cur, id: f.id, title, archived: n.archived, at_ms: f.at_ms, size: f.size, resumable: f.here, hits })
    }).collect())
}

/// About 80 characters around the first match (any case; by characters, so it never cuts one in half).
fn around(text: &str, q: &str) -> Option<String> {
    let t: Vec<char> = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().collect();
    let low: Vec<char> = t.iter().map(|c| c.to_lowercase().next().unwrap_or(*c)).collect();
    let q: Vec<char> = q.chars().collect();
    let at = low.windows(q.len().max(1)).position(|w| w == q.as_slice())?;
    let (a, b) = (at.saturating_sub(30), (at + q.len() + 50).min(t.len()));
    Some(format!("{}{}{}", if a > 0 { "…" } else { "" }, t[a..b].iter().collect::<String>(), if b < t.len() { "…" } else { "" }))
}

#[tauri::command(async)]
pub fn bot_chat_name(slug: String, id: String, name: String, archived: bool) -> Result<(), String> {
    if !bots::valid_uuid(&id) {
        return Err("No such chat.".into());
    }
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(80).collect();
    ChatStore::update(&home(), &slug, |c| { c.chats.insert(id, bots::ChatName { name, archived }); }).map_err(e)
}

const EMOJI: &[&str] = &["👍", "❤️", "🎉", "😄", "👀", "🤔", "👎", "🙏", "🔥", "✅", "❌", "⚠️", "💡", "🚀", "😕", "😂", "💯", "⏳"];

/// Your own marks on a message: react | pin | hide. Each call toggles; nothing is sent to the bot.
#[tauri::command(async)]
pub fn bot_mark(slug: String, kind: String, id: String, value: Option<String>) -> Result<(), String> {
    if id.is_empty() || id.len() > 80 {
        return Err("No such message.".into());
    }
    let toggle = |v: &mut Vec<String>, x: String| match v.iter().position(|y| *y == x) { Some(i) => { v.remove(i); } None => v.push(x) };
    let emoji = value.filter(|v| EMOJI.contains(&v.as_str()));
    if kind == "react" && emoji.is_none() {
        return Err("Unknown reaction.".into());
    }
    ChatStore::update(&home(), &slug, |c| match kind.as_str() {
        "react" => {
            let v = c.reactions.entry(id.clone()).or_default();
            toggle(v, emoji.unwrap_or_default());
            if v.is_empty() { c.reactions.remove(&id); }
            Ok(())
        }
        "pin" => { toggle(&mut c.pins, id); Ok(()) }
        "hide" => { toggle(&mut c.hidden, id); Ok(()) }
        k => Err(format!("Unknown mark {k}.")),
    }).map_err(e)?
}

/// Straight into the bot's session (refused while a question is on its screen).
#[tauri::command]
pub async fn bot_say(slug: String, text: String, st: State<'_, AppState>) -> Result<(), String> {
    send_checked(&st, &slug, &text).await
}

async fn interrupt_and_send(st: &AppState, slug: &str, text: &str) -> Result<(), String> {
    let (term, hc) = bot_term(slug, st).await?;
    hc.call("terminal.interrupt", json!({"terminal": term})).await.map_err(e)?;
    let end = std::time::Instant::now() + Duration::from_secs(10);
    while word(&term_status(st, slug).await?.1) == "working" {
        if std::time::Instant::now() > end {
            return Err("The bot did not stop in time; your message was not sent.".into());
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    send_checked(st, slug, text).await
}

/// Your last message from each bot's chat box, and when it went (None = still going out).
static POSTED: Mutex<Option<HashMap<String, (String, Option<std::time::Instant>)>>> = Mutex::new(None);

/// A second press of Enter: the same words as your message that still waits, is going out, or went in the last 5 s.
fn repeated(text: &str, queue: &[Queued], last: Option<&(String, Option<std::time::Instant>)>) -> Option<&'static str> {
    if queue.iter().any(|q| q.schedule.is_empty() && q.text == text) {
        return Some("The same message is already waiting to be sent; it was not added again.");
    }
    last.filter(|(t, at)| t == text && at.is_none_or(|a| a.elapsed() < Duration::from_secs(5)))
        .map(|_| "You sent the same message a moment ago; it was not sent again.")
}

/// Composer: send now when the bot is free; while it works, queue or interrupt, as its setting says. The same message
/// twice in a row is refused (`repeated`).
#[tauri::command]
pub async fn bot_post(slug: String, text: String, st: State<'_, AppState>) -> Result<String, String> {
    let text = text.trim().to_owned();
    if text.is_empty() {
        return Err("Write a message first.".into());
    }
    let queue = ChatStore::load(&home(), &slug).queue;
    {
        let mut g = POSTED.lock().unwrap_or_else(|p| p.into_inner());
        let m = g.get_or_insert_default();
        if let Some(why) = repeated(&text, &queue, m.get(&slug)) {
            return Err(why.into());
        }
        m.insert(slug.clone(), (text.clone(), None));
    }
    let r = post(&st, &slug, &text).await;
    let mut g = POSTED.lock().unwrap_or_else(|p| p.into_inner());
    let m = g.get_or_insert_default();
    match r {
        Ok(_) => { m.insert(slug, (text, Some(std::time::Instant::now()))); }
        Err(_) if m.get(&slug).is_some_and(|x| x.0 == text) => { m.remove(&slug); } // not sent: trying again is fine
        Err(_) => {}
    }
    r
}

async fn post(st: &AppState, slug: &str, text: &str) -> Result<String, String> {
    let b = bots::read(&home(), slug).map_err(e)?;
    let (state, status, turn) = term_status(st, slug).await?;
    if state != "live" {
        return Err(format!("Start {} to message it.", b.name));
    }
    if chat_of(slug).is_some_and(|c| c.asking.is_some()) {
        return Err("Answer or skip its question first; your message was not sent.".into());
    }
    // A flow waits for this bot's answer: your message waits too, so the flow reads its own answer.
    let held = turn_of(slug).try_lock_owned().is_err();
    if word(&status) == "working" && b.when_busy == "interrupt" && !held {
        interrupt_and_send(st, slug, text).await?;
        return Ok("sent".into());
    }
    // Claude Code may still be starting (just created, or Rinne just started it again): what is typed then is lost, so
    // it waits until the chat sat at its prompt for a moment (see ready).
    let store = ChatStore::load(&home(), slug);
    let starting = turn == 0 && now_ms().saturating_sub(store.current_ms) < 8000;
    if held || starting || word(&status) == "working" || !store.queue.is_empty() {
        ChatStore::update(&home(), slug, |c| c.queue.push(Queued { id: bots::uuid(), text: text.into(), ..Queued::default() })).map_err(e)?;
        return Ok("queued".into());
    }
    send_checked(st, slug, text).await?;
    Ok("sent".into())
}

/// Edit a waiting message; no text = remove it.
#[tauri::command(async)]
pub fn bot_queue_set(slug: String, id: String, text: Option<String>, app: tauri::AppHandle) -> Result<(), String> {
    let gone = ChatStore::update(&home(), &slug, |c| {
        let i = c.queue.iter().position(|q| q.id == id).ok_or("That message was sent meanwhile.")?;
        Ok::<_, String>(match text.filter(|t| !t.trim().is_empty()) { Some(t) => { c.queue[i].text = t; None } None => Some(c.queue.remove(i)) })
    }).map_err(e)??;
    if let Some(q) = gone.filter(|q| !q.schedule.is_empty()) {
        crate::schedule::later(&app, &q.schedule, &q.trigger, "skipped", "You removed it from the bot's waiting messages.");
    }
    Ok(())
}

/// Send one message that waited: into the chat, or as the start of a chat of its own.
async fn send_item(app: &tauri::AppHandle, slug: &str, q: &Queued) -> Result<(), String> {
    use tauri::Manager;
    let st = app.state::<AppState>();
    if q.separate {
        start_auto(&st, slug, How::NewWith(q.text.clone())).await?;
    } else {
        send_checked(&st, slug, &q.text).await?;
    }
    if !q.schedule.is_empty() {
        set_last(slug, &q.schedule);
        crate::schedule::later(app, &q.schedule, &q.trigger, "started", "It waited for the bot and was sent now.");
    }
    Ok(())
}

/// A flow's prompt that went in. While it is held, no schedule, flow or waiting message reaches the same bot.
pub(crate) struct Sent {
    pub terminal: Option<String>,
    pub copy: Option<String>,
    /// The chat it went into, and how long its transcript was right before.
    pub mark: (Option<PathBuf>, u64),
    _turn: tokio::sync::OwnedMutexGuard<()>,
}

/// The transcript of the chat the bot runs now (it may not be written yet).
fn chat_path(slug: &str) -> Option<PathBuf> {
    let (_, copy) = term_of(slug).ok()?;
    let store = ChatStore::load(&home(), slug);
    current_chat(&copy, &store).map(|t| t.3).or_else(|| bots::valid_uuid(&store.current).then(|| user_home().ok().map(|h| project_dir(&h, &copy).join(format!("{}.jsonl", store.current))))?)
}

/// Returns once the bot runs another chat than `path` (you pressed New chat, or opened an older one).
pub(crate) async fn left_chat(slug: &str, path: &Path) {
    let mut other = 0;
    while other < 2 {
        tokio::time::sleep(Duration::from_secs(5)).await;
        other = if chat_path(slug).is_some_and(|p| p != path) { other + 1 } else { 0 };
    }
}

/// A flow's place among the bot's waiting messages; gone when the flow stops waiting, however that ends.
struct Ticket {
    slug: String,
    id: String,
}

impl Ticket {
    fn new(slug: &str, q: Queued) -> Result<Ticket, String> {
        let t = Ticket { slug: slug.into(), id: q.id.clone() };
        TICKETS.lock().unwrap_or_else(|p| p.into_inner()).push(q.id.clone());
        ChatStore::update(&home(), slug, |c| c.queue.push(q)).map_err(e)?;
        Ok(t)
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        let _ = ChatStore::update(&home(), &self.slug, |c| c.queue.retain(|q| q.id != self.id));
        TICKETS.lock().unwrap_or_else(|p| p.into_inner()).retain(|t| *t != self.id);
    }
}

fn of_flow(q: &Queued) -> bool {
    q.schedule.starts_with("flow ")
}

/// A flow's prompt: waits with the bot's other messages until it is its turn, then goes in. Hold the result until the
/// answer is read. Dropping this future (the flow was stopped) takes the prompt back out.
pub(crate) async fn deliver(app: &tauri::AppHandle, slug: &str, owner: &str, prompt: &str, separate: bool) -> Result<Sent, String> {
    use tauri::Manager;
    bots::read(&home(), slug).map_err(|_| format!("The bot {slug} no longer exists. Pick another one."))?;
    let id = bots::uuid();
    let ticket = Ticket::new(slug, Queued { id: id.clone(), text: prompt.into(), schedule: owner.into(), trigger: "flow".into(), separate })?;
    let until = std::time::Instant::now() + Duration::from_secs(6 * 3600);
    let (mut started, mut was_live, mut misses) = (None::<std::time::Instant>, false, 0);
    loop {
        let st = app.state::<AppState>();
        let pos = ChatStore::load(&home(), slug).queue.iter().position(|q| q.id == id).ok_or("You removed the prompt from the bot's waiting messages.")?;
        let live = match term_status(&st, slug).await {
            Ok(s) => { misses = 0; s.0 == "live" }
            Err(x) if misses >= 30 => return Err(x),
            Err(_) => { misses += 1; tokio::time::sleep(Duration::from_secs(2)).await; continue }
        };
        match wait_step(live, was_live, started.map(|t| t.elapsed()), separate && pos == 0) {
            Wait::Gone => return Err("The bot stopped before the prompt could be sent. Open it to see why.".into()),
            Wait::Start => {
                ensure_started(&st, slug).await?;
                started = Some(std::time::Instant::now());
            }
            Wait::Look if pos == 0 => {
                if let Ok(turn) = turn_of(slug).try_lock_owned() {
                    if !live || ready(&st, slug).await.unwrap_or(false) {
                        // Its place is given up only when it is in; a screen that asks something first keeps it waiting.
                        let mark = if separate {
                            start_auto(&st, slug, How::NewWith(prompt.into())).await?;
                            Some((chat_path(slug), 0))
                        } else {
                            let p = chat_path(slug);
                            let len = p.as_ref().and_then(|p| std::fs::metadata(p).ok()).map_or(0, |m| m.len());
                            send_checked(&st, slug, prompt).await.is_ok().then_some((p, len))
                        };
                        if let Some(mark) = mark {
                            set_last(slug, owner);
                            drop(ticket);
                            let here = term_of(slug).ok();
                            return Ok(Sent { terminal: here.as_ref().map(|h| h.0.clone()), copy: here.map(|h| h.1.to_string_lossy().into_owned()), mark, _turn: turn });
                        }
                    }
                }
            }
            Wait::Look => {}
        }
        was_live |= live;
        if std::time::Instant::now() > until {
            return Err("The bot was not free for 6 hours, so the prompt was not sent.".into());
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

#[derive(Debug, PartialEq)]
enum Wait {
    Look,
    Start,
    Gone,
}

/// What a waiting flow does about a bot that is or is not running. It starts it once; a bot you stopped stays stopped.
/// `own`: the prompt starts its own chat now, so nothing else needs to run first.
fn wait_step(live: bool, was_live: bool, started: Option<Duration>, own: bool) -> Wait {
    match (live, started) {
        (true, _) => Wait::Look,
        _ if was_live => Wait::Gone,
        (false, Some(t)) if t > Duration::from_secs(20) => Wait::Gone,
        (false, Some(_)) => Wait::Look,
        (false, None) if own => Wait::Look,
        (false, None) => Wait::Start,
    }
}

pub(crate) enum Delivered {
    Sent,
    /// Kept in the bot's waiting messages (chat.json), also when Rinne quits; why it waits.
    Waits(&'static str),
}

/// A schedule's prompt for a bot: sent now when the bot is free, else it waits with the bot's other messages.
pub(crate) async fn send_or_queue(app: &tauri::AppHandle, slug: &str, q: Queued) -> Result<Delivered, String> {
    use tauri::Manager;
    let st = app.state::<AppState>();
    let turn = turn_of(slug).try_lock_owned(); // held: a flow waits for this bot's answer
    let live = term_status(&st, slug).await?.0 == "live";
    let waiting = turn.is_err() || !ChatStore::load(&home(), slug).queue.is_empty();
    let id = q.schedule.clone();
    if stopped(slug) {
        ChatStore::update(&home(), slug, |c| c.queue.push(q)).map_err(e)?;
        return Ok(Delivered::Waits("You stopped the bot: the prompt goes in when you start it."));
    }
    if q.separate && !waiting && (!live || ready(&st, slug).await?) {
        start_auto(&st, slug, How::NewWith(q.text)).await?;
        set_last(slug, &id);
        return Ok(Delivered::Sent);
    }
    if live && !waiting && ready(&st, slug).await? {
        send_checked(&st, slug, &q.text).await?;
        set_last(slug, &id);
        return Ok(Delivered::Sent);
    }
    let qid = q.id.clone();
    ChatStore::update(&home(), slug, |c| c.queue.push(q)).map_err(e)?;
    if live {
        return Ok(Delivered::Waits("The bot is busy or waits for you: the prompt is sent when it is free."));
    }
    if let Err(x) = start_auto(&st, slug, How::Continue).await {
        ChatStore::update(&home(), slug, |c| c.queue.retain(|q| q.id != qid)).map_err(e)?;
        return Err(x);
    }
    Ok(Delivered::Waits("The bot was not running: it is starting, and the prompt is sent when it is ready."))
}

/// Send a waiting message now: stops what the bot is doing.
#[tauri::command]
pub async fn bot_queue_now(slug: String, id: String, app: tauri::AppHandle, st: State<'_, AppState>) -> Result<(), String> {
    let Ok(_turn) = turn_of(&slug).try_lock_owned() else {
        return Err("A flow waits for this bot's answer. Let it finish, or stop the flow first.".into());
    };
    if ChatStore::load(&home(), &slug).queue.iter().any(|q| q.id == id && of_flow(q)) {
        return Err("A flow sends this one when the bot is free. Interrupt the bot, and it goes as soon as its turn comes.".into());
    }
    let working = word(&term_status(&st, &slug).await?.1) == "working";
    let q = ChatStore::update(&home(), &slug, |c| c.queue.iter().position(|q| q.id == id).map(|i| c.queue.remove(i))).map_err(e)?.ok_or("That message was sent meanwhile.")?;
    // Its own chat replaces the running one, so there is nothing to interrupt first.
    let r = if working && !q.separate { interrupt_and_send(&st, &slug, &q.text).await.map(|_| if !q.schedule.is_empty() {
        set_last(&slug, &q.schedule);
        crate::schedule::later(&app, &q.schedule, &q.trigger, "started", "You sent it from the bot's waiting messages.");
    }) } else { send_item(&app, &slug, &q).await };
    if r.is_err() {
        ChatStore::update(&home(), &slug, |c| c.queue.insert(0, q)).map_err(e)?;
    }
    r
}

/// Every 2 s: a bot whose turn ended gets its next waiting message. Taken off the list before it is sent, so it is
/// never sent twice; put back if sending failed. One message per turn.
pub fn run_queues(app: tauri::AppHandle) {
    use tauri::Manager;
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let due: Vec<String> = tauri::async_runtime::spawn_blocking(|| slugs().into_iter().filter(|s| !ChatStore::load(&home(), s).queue.is_empty()).collect()).await.unwrap_or_default();
            for slug in due {
                let Ok(_turn) = turn_of(&slug).try_lock_owned() else { continue }; // a flow waits for its answer
                let Some(head) = ChatStore::load(&home(), &slug).queue.first().cloned() else { continue };
                if of_flow(&head) {
                    // Its flow sends it. No flow of this run of Rinne: it was left when Rinne quit, and that run is over.
                    if !TICKETS.lock().unwrap_or_else(|p| p.into_inner()).contains(&head.id) {
                        let _ = ChatStore::update(&home(), &slug, |c| c.queue.retain(|q| q.id != head.id));
                    }
                    continue;
                }
                // A bot you stopped keeps its messages until you start it (one that is stopping may still look ready).
                if stopped(&slug) || !ready(&app.state::<AppState>(), &slug).await.unwrap_or(false) {
                    continue;
                }
                let Ok(Some(q)) = ChatStore::update(&home(), &slug, |c| if c.queue.first().is_some_and(|q| q.id == head.id) { Some(c.queue.remove(0)) } else { None }) else { continue };
                if !q.schedule.is_empty() && !crate::schedule::exists(&app, &q.schedule) {
                    continue; // its schedule was deleted while it waited
                }
                match send_item(&app, &slug, &q).await {
                    Ok(()) => {}
                    // A chat of its own that does not start would be tried again and again.
                    Err(x) if q.separate => crate::schedule::later(&app, &q.schedule, &q.trigger, "failed", &x),
                    Err(_) => { let _ = ChatStore::update(&home(), &slug, |c| c.queue.insert(0, q)); }
                }
            }
        }
    });
}

// ---- questions ----

#[tauri::command]
pub async fn bot_answer(slug: String, id: String, answers: Vec<Answer>, st: State<'_, AppState>) -> Result<(), String> {
    let a = open_question(&slug, &id)?;
    let (term, hc) = bot_term(&slug, &st).await?;
    botscreen::answer(&hc, &term, &a.questions, &answers).await
}

#[tauri::command]
pub async fn bot_answer_skip(slug: String, id: String, st: State<'_, AppState>) -> Result<(), String> {
    let a = open_question(&slug, &id)?;
    let (term, hc) = bot_term(&slug, &st).await?;
    botscreen::skip(&hc, &term, &a.questions).await
}

#[tauri::command]
pub async fn bot_plan(slug: String, id: String, approve: bool, st: State<'_, AppState>) -> Result<(), String> {
    open_question(&slug, &id)?.plan.ok_or("That is not a plan.")?;
    let (term, hc) = bot_term(&slug, &st).await?;
    botscreen::plan(&hc, &term, approve).await
}

/// "Allow this folder": only a folder you listed in the bot's settings, only while Claude Code asks about that one.
#[tauri::command]
pub async fn bot_allow_folder(slug: String, folder: String, st: State<'_, AppState>) -> Result<(), String> {
    if !bots::read(&home(), &slug).map_err(e)?.add_dirs.contains(&folder) {
        return Err(format!("{folder} is not one of this bot's allowed folders."));
    }
    let (term, hc) = bot_term(&slug, &st).await?;
    botscreen::allow_folder(&hc, &term, &folder).await
}

/// A one-shot answer about this chat that never enters it: no tools, nothing saved, the prompt on stdin.
#[tauri::command]
pub async fn bot_side_question(slug: String, question: String) -> Result<String, String> {
    if question.trim().is_empty() {
        return Err("Write a question first.".into());
    }
    let b = bots::read(&home(), &slug).map_err(e)?;
    let mut talk = String::new();
    if let Some(c) = chat_of(&slug) {
        let items: Vec<&Item> = c.items.iter().filter(|i| i.kind != "step").collect();
        for i in items.iter().skip(items.len().saturating_sub(16)) {
            talk += &format!("{}: {}\n\n", if i.kind == "user" { "User" } else { b.name.as_str() }, i.text.chars().take(2000).collect::<String>());
        }
    }
    let prompt = format!("You are {}, {}. Answer the user's side question briefly, from the conversation below and what you know. You have no tools here.\n\nConversation so far:\n{talk}\nSide question: {}", b.name, b.role, question.trim());
    one_shot(&b, &prompt).await
}

/// One `claude -p` answer with no tools, nothing saved, the prompt on stdin, run in the bot's own folder.
async fn one_shot(b: &Bot, prompt: &str) -> Result<String, String> {
    ask_claude(&bots::dir(&home(), &b.slug), &b.model, prompt).await
}

/// The same without a bot: run in `folder` with `model` ("" = Claude Code's default). The Harness reads chats with it.
pub(crate) async fn ask_claude(folder: &Path, model: &str, prompt: &str) -> Result<String, String> {
    use tokio::io::AsyncWriteExt;
    let claude = which("claude").ok_or("Claude Code (`claude`) is not on your PATH.")?;
    let mut cmd = tokio::process::Command::new(claude);
    cmd.arg("-p").args(["--no-session-persistence", "--strict-mcp-config", "--setting-sources", "", "--tools", ""]).args(model_args(model, "")?);
    cmd.current_dir(folder).envs(crate::loops::login_path().map(|p| ("PATH", p)));
    for k in ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID"] {
        cmd.env_remove(k);
    }
    let mut child = cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true).spawn().map_err(e)?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    stdin.write_all(prompt.as_bytes()).await.map_err(e)?;
    drop(stdin);
    let out = tokio::time::timeout(Duration::from_secs(120), child.wait_with_output()).await.map_err(|_| "No answer within 2 minutes.")?.map_err(e)?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    if !out.status.success() || text.is_empty() {
        return Err(format!("Claude Code gave no answer: {}", String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or(&text)));
    }
    Ok(text)
}

// ---- teach (H6) ----

/// A chat as plain lines for a prompt: what you asked, what it did (tool steps), what it answered; the newest part.
fn as_text(c: &Chat, bot: &str) -> String {
    let lines: Vec<String> = c.items.iter().map(|i| match i.kind.as_str() {
        "user" => format!("User: {}", i.text.chars().take(3000).collect::<String>()),
        "step" => format!("  [step] {}{}", i.text, if i.step.as_ref().is_some_and(|s| s.failed) { " (failed)" } else { "" }),
        _ => format!("{bot}: {}", i.text.chars().take(3000).collect::<String>()),
    }).collect();
    let mut out = String::new();
    for l in lines.iter().rev() {
        if out.len() + l.len() > 60_000 { break; }
        out = format!("{l}\n{out}");
    }
    out
}

/// Turn a finished chat (`chat` = its id, None = the running one) into a draft skill. Nothing is saved: you read and
/// edit the draft first.
#[tauri::command]
pub async fn bot_teach_draft(slug: String, chat: Option<String>) -> Result<String, String> {
    let b = bots::read(&home(), &slug).map_err(e)?;
    let c = match chat {
        Some(id) => { let f = chat_files(&slug)?.into_iter().find(|f| f.id == id).ok_or("That chat is gone.")?; parsed(&f.path, &f.copy) }
        None => chat_of(&slug).ok_or("This bot has no chat yet.")?,
    };
    if c.items.iter().filter(|i| i.kind == "user").count() == 0 {
        return Err("This chat has nothing to learn from yet.".into());
    }
    let prompt = format!(
        "Below is a finished chat between the user and {name}, a bot. Write a reusable skill from it: how to do this kind of task \
         again, the way the user wanted it, including corrections the user made. Output only the skill file, in this form:\n\n\
         ---\nname: <short-name-with-dashes>\ndescription: <one line: when to use this skill>\n---\n\n# <Title>\n\n## When\n...\n## Steps\n1. ...\n## Watch out\n- ...\n\n\
         Keep it short and concrete. Leave out names, secrets and one-off details.\n\nThe chat:\n{}",
        as_text(&c, &b.name), name = b.name
    );
    one_shot(&b, &prompt).await
}

/// The name a draft gives itself (its front matter), made safe; "" when it gives none.
fn draft_name(text: &str) -> String {
    let n = text.lines().find_map(|l| l.strip_prefix("name:")).map(|n| bots::slugify(n.trim())).unwrap_or_default();
    n.chars().take(60).collect::<String>().trim_end_matches('-').to_owned()
}

#[derive(Serialize)]
pub struct Taught {
    name: String,
    text: String,
}

#[tauri::command(async)]
pub fn bot_taught(slug: String) -> Result<Vec<Taught>, String> {
    bots::read(&home(), &slug).map_err(e)?;
    Ok(bots::taught(&home(), &slug).into_iter().map(|(name, text)| Taught { name, text }).collect())
}

/// Save a skill you read and edited into the bot's own skills/ folder. It applies from its next new chat.
#[tauri::command(async)]
pub fn bot_teach_save(slug: String, name: String, text: String) -> Result<String, String> {
    let name = if name.trim().is_empty() { draft_name(&text) } else { name.trim().to_owned() };
    bots::teach(&home(), &slug, &name, &text).map_err(e)?;
    Ok(name)
}

/// A taught skill → Trash.
#[tauri::command(async)]
pub fn bot_taught_delete(slug: String, name: String) -> Result<(), String> {
    bots::read(&home(), &slug).map_err(e)?;
    trash(&bots::taught_path(&home(), &slug, &name).map_err(e)?)
}

// ---- settings: memories, skills, files ----

#[tauri::command(async)]
pub fn bot_memories(slug: String) -> Result<Vec<String>, String> {
    bots::read(&home(), &slug).map_err(e)?;
    Ok(bots::memories(&std::fs::read_to_string(bots::dir(&home(), &slug).join("memory.md")).unwrap_or_default()))
}

#[tauri::command(async)]
pub fn bot_memory_set(slug: String, old: Option<String>, new: Option<String>) -> Result<Vec<String>, String> {
    bots::read(&home(), &slug).map_err(e)?;
    let p = bots::dir(&home(), &slug).join("memory.md");
    let text = bots::memory_set(&std::fs::read_to_string(&p).unwrap_or_default(), old.as_deref(), new.as_deref()).map_err(e)?;
    bots::write_private(&p, text.as_bytes()).map_err(e)?;
    Ok(bots::memories(&text))
}

#[tauri::command(async)]
pub fn bot_skills(slug: String) -> Result<Vec<(String, String)>, String> {
    let b = bots::read(&home(), &slug).map_err(e)?;
    Ok(bots::skills(&user_home()?, Path::new(&b.repo)))
}

#[derive(Serialize)]
pub struct Files {
    copy: Option<String>,
    changes: Vec<String>,
    attachments: Vec<(String, u64)>,
    chats: usize,
    chat_bytes: u64,
}

#[tauri::command(async)]
pub fn bot_files(slug: String) -> Result<Files, String> {
    bots::read(&home(), &slug).map_err(e)?;
    let here = place(&slug).ok();
    let chats = chat_files(&slug)?;
    let mut attachments: Vec<(String, u64)> = std::fs::read_dir(bots::dir(&home(), &slug).join("attachments")).into_iter().flatten().flatten()
        .filter_map(|f| Some((f.file_name().into_string().ok()?, f.metadata().ok().filter(|m| m.is_file())?.len()))).filter(|f| !f.0.starts_with('.')).collect();
    attachments.sort();
    Ok(Files {
        copy: here.as_ref().map(|(w, n)| w.session(n).copy.to_string_lossy().into_owned()),
        changes: here.map(|(w, n)| w.changes(&n).unwrap_or_default()).unwrap_or_default(),
        attachments,
        chats: chats.len(),
        chat_bytes: chats.iter().map(|c| c.size).sum(),
    })
}

/// Pick files in macOS's own dialog and copy them to the bot's attachments. The paths come from the dialog, never from
/// the page. Returns the copies.
#[tauri::command(async)]
pub fn bot_attach(slug: String, app: tauri::AppHandle) -> Result<Vec<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    bots::read(&home(), &slug).map_err(e)?;
    let mut out = vec![];
    for f in app.dialog().file().set_title("Attach files").blocking_pick_files().unwrap_or_default() {
        let p = f.into_path().map_err(e)?;
        out.push(bots::attach(&home(), &slug, &p).map_err(e)?.to_string_lossy().into_owned());
    }
    Ok(out)
}

/// H4: the files of drop `id` (drop.rs: from macOS's drop event, never from the page), copied to the bot's
/// attachments. A drop counts once and for 30 s. Folders are skipped and named.
#[tauri::command(async)]
pub fn bot_attach_dropped(slug: String, id: u64) -> Result<Vec<String>, String> {
    bots::read(&home(), &slug).map_err(e)?;
    let paths = crate::drop::take(id, &format!("bot {slug}"));
    let (mut out, mut bad) = (vec![], vec![]);
    for p in paths.iter().take(20) {
        match bots::attach(&home(), &slug, p) {
            Ok(x) => out.push(x.to_string_lossy().into_owned()),
            Err(x) => bad.push(format!("{x:#}")),
        }
    }
    crate::drop::log(&format!("attached {} to bot {slug}, {} refused", out.len(), bad.len()));
    if out.is_empty() && !bad.is_empty() {
        return Err(bad.join(" "));
    }
    Ok(out)
}

/// H4: a pasted file (base64 from the clipboard) into the bot's attachments.
#[tauri::command(async)]
pub fn bot_attach_bytes(slug: String, name: String, b64: String) -> Result<String, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.as_bytes()).map_err(|_| "That pasted file could not be read.")?;
    bots::attach_bytes(&home(), &slug, if name.trim().is_empty() { "pasted" } else { &name }, &bytes).map(|p| p.to_string_lossy().into_owned()).map_err(e)
}

/// A small picture of an attached image for the message box: a data URL, only for images in this bot's attachments.
#[tauri::command(async)]
pub fn bot_attachment_thumb(slug: String, path: String) -> Result<Option<String>, String> {
    use base64::Engine;
    let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let p = bots::attachment(&home(), &slug, &name).map_err(e)?;
    if bots::dir(&home(), &slug).join("attachments").join(&name) != Path::new(&path) {
        return Err(format!("{path} is not one of this bot's attachments."));
    }
    let ext = name.rsplit_once('.').map(|x| x.1.to_lowercase()).unwrap_or_default();
    let mime = match ext.as_str() { "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp", _ => return Ok(None) };
    if std::fs::metadata(&p).map_err(e)?.len() > 8 * 1024 * 1024 {
        return Ok(None);
    }
    Ok(Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(std::fs::read(&p).map_err(e)?))))
}

#[tauri::command(async)]
pub fn bot_attachment_remove(slug: String, name: String) -> Result<(), String> {
    trash(&bots::attachment(&home(), &slug, &name).map_err(e)?)
}

/// Show in Finder: "copy" | "bot" | "attachments" | an attachment's name.
#[tauri::command(async)]
pub fn bot_reveal(slug: String, what: String) -> Result<(), String> {
    bots::read(&home(), &slug).map_err(e)?;
    let d = bots::dir(&home(), &slug);
    let p = match what.as_str() {
        "copy" => term_of(&slug)?.1,
        "bot" => d.join("bot.md"),
        "attachments" => { let a = d.join("attachments"); std::fs::create_dir_all(&a).map_err(e)?; a }
        name => bots::attachment(&home(), &slug, name).map_err(e)?,
    };
    std::process::Command::new("/usr/bin/open").arg("-R").arg(p).status().map_err(e)?;
    Ok(())
}

/// Every chat but the running one → Trash.
#[tauri::command]
pub async fn bot_history_delete(slug: String, st: State<'_, AppState>) -> Result<usize, String> {
    let live = term_status(&st, &slug).await?.0 == "live";
    tauri::async_runtime::spawn_blocking(move || {
        let store = ChatStore::load(&home(), &slug);
        let cur = term_of(&slug).ok().and_then(|(_, c)| current_chat(&c, &store)).map(|t| t.0);
        let gone: Vec<ChatFile> = chat_files(&slug)?.into_iter().filter(|f| !(live && cur.as_deref() == Some(&f.id))).collect();
        for f in &gone {
            trash(&f.path)?;
        }
        ChatStore::update(&home(), &slug, |c| for f in &gone { c.chats.remove(&f.id); }).map_err(e)?;
        Ok(gone.len())
    }).await.map_err(e)?
}


// ---- defaults for new bots, past conversations (H7) ----

#[tauri::command(async)]
pub fn bot_defaults_get() -> Option<bots::Defaults> {
    bots::Defaults::saved(&home())
}

/// Model, effort and mode go through the same check as a bot's own.
#[tauri::command(async)]
pub fn bot_defaults_set(defaults: bots::Defaults) -> Result<(), String> {
    start_flags(&Bot { effort: defaults.effort.clone(), mode: defaults.mode.clone(), ..Bot::default() }, &defaults.model)?;
    defaults.save(&home()).map_err(e)
}

#[derive(Serialize)]
pub struct Past {
    id: String,
    title: String,
    at_ms: u64,
    size: u64,
    imported: bool,
}

/// Claude Code's conversations in the bot's repo itself (not its copies), newest first, to import one as a read-only chat.
#[tauri::command(async)]
pub fn bot_past_chats(slug: String) -> Result<Vec<Past>, String> {
    let b = bots::read(&home(), &slug).map_err(e)?;
    let have: Vec<String> = bots::imported(&home(), &slug).into_iter().map(|x| x.0).collect();
    let mut v: Vec<Past> = transcripts(Path::new(&b.repo)).into_iter().filter(|t| t.2 > 0).take(200).map(|(id, at_ms, size, p)| Past {
        title: title_of(&parsed(&p, Path::new(&b.repo)), ""), imported: have.contains(&id), id, at_ms, size,
    }).filter(|p| p.title != "New chat").collect();
    v.sort_by_key(|p| std::cmp::Reverse(p.at_ms));
    Ok(v)
}

#[tauri::command(async)]
pub fn bot_past_import(slug: String, id: String) -> Result<(), String> {
    let b = bots::read(&home(), &slug).map_err(e)?;
    bots::import_past(&home(), &slug, &project_dir(&user_home()?, Path::new(&b.repo)), &id).map(|_| ()).map_err(e)
}

// ---- export, import (H5) ----

/// Save the bot as one file where you choose: identity, instructions, memories, the tables you picked, routines and
/// taught skills. false = cancelled.
#[tauri::command(async)]
pub fn bot_export(slug: String, tables: Vec<String>, app: tauri::AppHandle) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let p = bots::export(&home(), &slug, &tables).map_err(e)?;
    let Some(f) = app.dialog().file().set_title("Export the bot").set_file_name(format!("{slug}.rinnebot")).blocking_save_file() else { return Ok(false) };
    std::fs::write(f.into_path().map_err(e)?, serde_json::to_vec_pretty(&p).map_err(e)?).map_err(e)?;
    Ok(true)
}

/// Opened packs waiting for your OK, by token. Their file came from macOS's dialog, never from the page.
static PACKS: Mutex<Option<HashMap<String, bots::Pack>>> = Mutex::new(None);

#[derive(Serialize)]
pub struct ImportPreview {
    token: String,
    pack: bots::Pack,
    /// The name is free here, or what to call it instead.
    name_free: bool,
}

/// Pick a .rinnebot file and see everything it would add, with permissions already set to the safest. None = cancelled.
#[tauri::command(async)]
pub fn bot_import_pick(app: tauri::AppHandle) -> Result<Option<ImportPreview>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(f) = app.dialog().file().set_title("Import a bot").add_filter("Rinne bot", &["rinnebot", "json"]).blocking_pick_file() else { return Ok(None) };
    let path = f.into_path().map_err(e)?;
    if std::fs::metadata(&path).map_err(e)?.len() > 20 * 1024 * 1024 {
        return Err("That file is over 20 MB, too big for a bot.".into());
    }
    let pack = bots::open_pack(&std::fs::read(&path).map_err(e)?).map_err(e)?;
    let token = bots::uuid();
    let name_free = !bots::dir(&home(), &bots::slugify(&pack.bot.name)).exists();
    PACKS.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_default().insert(token.clone(), pack.clone());
    Ok(Some(ImportPreview { token, pack, name_free }))
}

#[derive(Serialize)]
pub struct Imported {
    slug: String,
    /// Off, pointed at the new bot: the page saves them through schedule_save, with its checks.
    routines: Vec<rinne_core::schedule::Schedule>,
}

/// Add the previewed bot under `name`, working on `repo`.
#[tauri::command(async)]
pub fn bot_import(token: String, name: String, repo: String) -> Result<Imported, String> {
    let pack = PACKS.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_default().get(&token).cloned().ok_or("Open the file again: that preview is gone.")?;
    let repo_path = rinne_core::workspace::clean_path(&repo);
    if !repo_path.join(".git").exists() {
        return Err(format!("Repo: {} is not a git repository. Pick the folder that has your project's .git in it.", repo_path.display()));
    }
    let mut b = pack.bot.clone();
    (b.name, b.repo) = (name.clone(), repo_path.to_string_lossy().into_owned());
    check_settings(&mut b)?;
    let slug = bots::import(&home(), &rinne_core::bots::Pack { bot: b, ..pack.clone() }, &name, &repo_path.to_string_lossy()).map_err(e)?;
    PACKS.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_default().remove(&token);
    let routines = pack.routines.into_iter().map(|mut s| { s.target = rinne_core::schedule::Target::Bot { slug: slug.clone(), separate: matches!(s.target, rinne_core::schedule::Target::Bot { separate: true, .. }) }; s }).collect();
    Ok(Imported { slug, routines })
}

/// H3: macOS's own dictation, into the focused message box (the page focuses it first). Nothing is recorded by Rinne:
/// macOS types the words, and its own permission prompt comes the first time.
#[tauri::command]
pub fn bot_dictate(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        app.run_on_main_thread(|| {
            use objc2::runtime::{AnyClass, AnyObject, Bool, Sel};
            use objc2::{msg_send, sel};
            let Some(cls) = AnyClass::get(c"NSApplication") else { return };
            // SAFETY: documented NSApplication selectors, on the main thread; a nil target sends the action up the
            // responder chain from the focused text field (NSApplication answers startDictation:).
            unsafe {
                let ns_app: *mut AnyObject = msg_send![cls, sharedApplication];
                let action: Sel = sel!(startDictation:);
                let nil: *mut AnyObject = std::ptr::null_mut();
                let _: Bool = msg_send![ns_app, sendAction: action, to: nil, from: nil];
            }
        }).map_err(e)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("Dictation works on macOS only.".into())
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_become_flags_and_bad_ones_are_refused() {
        let d = std::env::temp_dir().canonicalize().unwrap().join("rinne-bot-args x");
        std::fs::create_dir_all(&d).unwrap();
        let d = d.to_string_lossy().into_owned();
        let b = Bot { model: "sonnet".into(), effort: "high".into(), mode: "plan".into(), tools: vec!["web".into()], add_dirs: vec![d.clone()], deny_dirs: vec![d.clone()], skills_off: vec!["p:q".into()], ..Bot::default() };
        let a = bot_args(&b, "", "sys").unwrap();
        assert_eq!(a, ["--append-system-prompt", "sys", "--model", "sonnet", "--effort", "high", "--permission-mode", "plan", "--add-dir", d.as_str(), "--disallowedTools", "Bash", &format!("Read(/{d}/**)"), &format!("Edit(/{d}/**)"), "Skill(p:q)"]);
        assert_eq!(bot_args(&b, "haiku", "s").unwrap()[3], "haiku", "the backup model, once you switched");
        for bad in [
            Bot { mode: "bypassPermissions".into(), ..b.clone() }, Bot { model: "x y".into(), ..b.clone() }, Bot { backup_model: "$(x)".into(), ..b.clone() },
            Bot { skills_off: vec!["a),Bash(".into()], ..b.clone() }, Bot { add_dirs: vec!["/".into()], ..b.clone() }, Bot { face: "12".into(), ..b.clone() }, Bot { notify: "x".into(), ..b.clone() },
        ] {
            assert!(bot_args(&bad, "", "s").is_err());
        }
        assert!(!bot_args(&Bot::default(), "", "s").unwrap().iter().any(|x| x.contains("permission")));
    }

    #[test]
    fn a_waiting_flow_starts_a_bot_once_and_leaves_a_stopped_one_alone() {
        let s = |n| Some(Duration::from_secs(n));
        assert_eq!(wait_step(false, false, None, false), Wait::Start);
        assert_eq!(wait_step(false, false, None, true), Wait::Look, "its own chat starts the bot");
        assert_eq!(wait_step(false, false, s(5), false), Wait::Look, "still coming up");
        assert_eq!(wait_step(false, false, s(30), false), Wait::Gone);
        assert_eq!(wait_step(true, false, None, false), Wait::Look);
        assert_eq!(wait_step(false, true, None, true), Wait::Gone, "you stopped it");
        assert_eq!(wait_step(false, true, s(5), false), Wait::Gone);
    }

    #[test]
    fn the_same_message_twice_is_refused() {
        let now = std::time::Instant::now();
        let waiting = [Queued { text: "hi".into(), ..Queued::default() }];
        assert!(repeated("hi", &waiting, None).unwrap().contains("already waiting"));
        assert!(repeated("hi", &[Queued { text: "hi".into(), schedule: "s1".into(), ..Queued::default() }], None).is_none(), "a schedule's prompt is not yours");
        assert!(repeated("hi", &[], Some(&("hi".into(), None))).is_some(), "the first is still going out");
        assert!(repeated("hi", &[], Some(&("hi".into(), Some(now)))).unwrap().contains("a moment ago"));
        assert!(repeated("hi", &[], Some(&("hi".into(), now.checked_sub(Duration::from_secs(6))))).is_none(), "later, the same words are a new message");
        assert!(repeated("hi there", &waiting, Some(&("hi".into(), None))).is_none());
    }

    #[test]
    fn one_turn_per_bot() {
        let a = turn_of("one-turn-a").try_lock_owned().unwrap();
        assert!(turn_of("one-turn-a").try_lock_owned().is_err(), "a flow holds it until it read the answer");
        assert!(turn_of("one-turn-b").try_lock_owned().is_ok());
        drop(a);
        assert!(turn_of("one-turn-a").try_lock_owned().is_ok());
    }

    #[test]
    fn a_draft_names_itself_safely() {
        assert_eq!(draft_name("---\nname: Weekly Report!\ndescription: x\n---"), "weekly-report");
        assert_eq!(draft_name("name: ../../etc"), "etc");
        assert_eq!(draft_name("# no front matter"), "");
        assert!(bots::valid_taught(&draft_name(&format!("name: {}", "a".repeat(200)))));
    }

    #[test]
    fn search_hits() {
        assert_eq!(around("Ünïcode text with a Needle in it", "needle").as_deref(), Some("Ünïcode text with a Needle in it"));
        assert_eq!(around("nothing", "needle"), None);
        assert!(around(&"x ".repeat(200), "x").unwrap().ends_with('…'));
    }
}
