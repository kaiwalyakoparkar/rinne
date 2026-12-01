//! Schedules and their webhooks. The timer runs in the app: a project schedule starts a new session, a bot schedule
//! sends its prompt to the bot. When a run is due is decided in rinne_core::schedule; this file does it.

use crate::loops::home;
use crate::sessions::{model_args, start_session, terminals, StartOpts};
use crate::{bots, AppState};
use rinne_core::schedule::{self as core, Clock, Due, Record, Run, Schedule, Store, Target};
use rinne_core::workspace::Workspace;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[derive(Default)]
pub struct Schedules {
    /// Held around every read-change-write of schedules.json.
    file: Mutex<()>,
    /// Schedules being started now: a second start at the same moment is skipped.
    busy: Mutex<HashSet<String>>,
    /// One prompt at a time per bot, and which schedule sent the last one.
    bots: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    bot_last: Mutex<HashMap<String, String>>,
    /// Webhook listener (port, task): only while some schedule has its webhook on.
    hook: tokio::sync::Mutex<Option<(u16, tauri::async_runtime::JoinHandle<()>)>>,
    port: Mutex<Option<u16>>,
    hits: Mutex<HashMap<String, Instant>>,
}

pub fn e<E: std::fmt::Display>(x: E) -> String {
    format!("{x:#}")
}

fn store() -> Store {
    Store::new(&home())
}

impl Schedules {
    fn load(&self) -> Result<Vec<Record>, String> {
        let _g = self.file.lock().unwrap();
        store().load().map_err(e)
    }

    /// Change the list; saved only when the change succeeds.
    fn change<R>(&self, f: impl FnOnce(&mut Vec<Record>) -> Result<R, String>) -> Result<R, String> {
        let _g = self.file.lock().unwrap();
        let mut all = store().load().map_err(e)?;
        let r = f(&mut all)?;
        store().save(&all).map_err(e)?;
        Ok(r)
    }

    fn log(&self, r: &Run) {
        let _g = self.file.lock().unwrap();
        if let Err(x) = store().log(r) {
            eprintln!("rinne: schedule history: {x:#}");
        }
    }
}

struct Busy(AppHandle, String);
impl Drop for Busy {
    fn drop(&mut self) {
        self.0.state::<Schedules>().busy.lock().unwrap().remove(&self.1);
    }
}

enum Stop {
    Skip(String),
    Fail(String),
}
impl From<String> for Stop {
    fn from(s: String) -> Stop {
        Stop::Fail(s)
    }
}

fn new_run(rec: &Record, trigger: &str, result: &str, reason: &str) -> Run {
    let (bot, flow) = match &rec.s.target {
        Target::Bot { slug, .. } => (Some(slug.clone()), None),
        Target::Flow { slug } => (None, Some(slug.clone())),
        Target::Project { .. } => (None, None),
    };
    Run { id: rec.s.id.clone(), name: rec.s.name.clone(), at_ms: core::now() * 1000, result: result.into(), reason: reason.into(), trigger: trigger.into(), terminal: None, bot, flow }
}

/// Start one run and write it to history.
async fn fire(app: &AppHandle, rec: &Record, trigger: &str, body: Option<&str>) -> Run {
    let sch = app.state::<Schedules>();
    let mut run = new_run(rec, trigger, "started", "");
    let free = sch.busy.lock().unwrap().insert(rec.s.id.clone());
    let r = if free {
        start(app, rec, trigger, body, Busy(app.clone(), rec.s.id.clone())).await
    } else {
        Err(Stop::Skip("The last run is still starting.".into()))
    };
    match r {
        Ok((term, note)) => (run.terminal, run.reason) = (term, note),
        Err(Stop::Skip(why)) => (run.result, run.reason) = ("skipped".into(), why),
        Err(Stop::Fail(why)) => (run.result, run.reason) = ("failed".into(), why),
    }
    sch.log(&run);
    tell_failed(app, &run);
    run
}

/// A run that failed while you look elsewhere: say so.
fn tell_failed(app: &AppHandle, run: &Run) {
    if run.result == "failed" {
        crate::native::notify_away(app, &run.name, &format!("The scheduled run failed: {}", run.reason));
    }
}

fn busy_word(state: Option<&str>, activity: Option<&str>) -> bool {
    state == Some("live") && !matches!(activity, Some("done") | Some("idle"))
}

/// A terminal's (state, activity) in a listing.
pub fn terminal_state(terms: &HashMap<String, (String, Option<String>)>, term: &str) -> (Option<String>, Option<String>) {
    terms.get(term).map_or((None, None), |(s, a)| (Some(s.clone()), a.clone()))
}

async fn start(app: &AppHandle, rec: &Record, trigger: &str, body: Option<&str>, busy: Busy) -> Result<(Option<String>, String), Stop> {
    if let Target::Flow { slug } = &rec.s.target {
        if crate::flow::name_of(slug).is_none() {
            return Err(Stop::Fail("Its flow was deleted. Delete the schedule too.".into()));
        }
        if crate::flow::is_running(app, slug) {
            return Err(Stop::Skip("The flow is still running.".into()));
        }
        let input = rinne_core::flow::Input { text: rec.s.prompt.trim().into(), data: body.map(str::to_owned) };
        crate::flow::begin(app, slug, input, trigger, None)?;
        return Ok((None, String::new()));
    }
    let st = app.state::<AppState>();
    // Also the check that the terminal engine answers, before a copy is made for nothing.
    let terms = terminals(&st).await?;
    let prompt = core::compose(&rec.s.prompt, body);
    match &rec.s.target {
        Target::Flow { .. } => unreachable!("handled above"),
        Target::Project { slug, track } => {
            let ws = Workspace::open(&home(), slug).map_err(|_| format!("The project {slug} is no longer in Rinne. Edit the schedule to pick another, or delete it."))?;
            if let Some(t) = rec.last_term.as_ref().and_then(|t| terms.get(t)) {
                if core::now() - rec.last_start < 30 || busy_word(Some(&t.0), t.1.as_deref()) {
                    let why = if t.1.as_deref() == Some("trust") || t.1.as_deref() == Some("blocked") { "The last run is still waiting for you." } else { "The last run is still working." };
                    return Err(Stop::Skip(why.into()));
                }
            }
            let taken: Vec<String> = ws.registry().map_err(e)?.sessions.into_iter().map(|s| s.name).collect();
            let name = core::run_name(slug, &rec.s.name, &taken);
            let term = start_session(&st, slug, &name, &rec.s.name, &StartOpts { prompt: prompt.clone(), track: track.clone(), model: rec.s.model.clone(), effort: rec.s.effort.clone(), ..Default::default() }).await?;
            let _ = std::fs::write(ws.session(&name).dir.join("schedule"), &rec.s.id); // the clock mark in Sessions
            crate::keep::note(&ws.session(&name).dir, &format!("schedule:{}", rec.s.id), &prompt);
            let id = rec.s.id.clone();
            let _ = app.state::<Schedules>().change(|all| {
                if let Some(r) = all.iter_mut().find(|r| r.s.id == id) {
                    (r.last_term, r.last_start) = (Some(term.clone()), core::now());
                }
                Ok(())
            });
            Ok((Some(term), String::new()))
        }
        Target::Bot { slug, separate } => {
            let b = bot(app, slug).await?;
            let sch = app.state::<Schedules>();
            if busy_word(b.state.as_deref(), b.activity.as_deref()) && sch.bot_last.lock().unwrap().get(slug) == Some(&rec.s.id) {
                return Err(Stop::Skip("The bot is still working on the last run.".into()));
            }
            let (a, slug, owner, t, separate) = (app.clone(), slug.clone(), rec.s.id.clone(), trigger.to_string(), *separate);
            let mut task = tauri::async_runtime::spawn(async move {
                let r = deliver(&a, &slug, &owner, &prompt, separate).await;
                drop(busy);
                r.map(|sent| {
                    let term = sent.terminal.clone();
                    // Let its state catch up before the next prompt goes to this bot.
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(8)).await;
                        drop(sent);
                    });
                    term
                })
            });
            match tokio::time::timeout(Duration::from_secs(6), &mut task).await {
                Ok(r) => Ok((r.map_err(e)??, String::new())),
                // Busy or just starting: it waits its turn. A failure after this gets its own history line.
                Err(_) => {
                    let (a, rec) = (app.clone(), rec.clone());
                    tauri::async_runtime::spawn(async move {
                        if let Ok(Err(why)) = task.await {
                            let run = new_run(&rec, &t, "failed", &why);
                            a.state::<Schedules>().log(&run);
                            tell_failed(&a, &run);
                        }
                    });
                    Ok((b.terminal, "The bot was busy or not running: the prompt is sent as soon as it is ready.".into()))
                }
            }
        }
    }
}

struct BotNow {
    terminal: Option<String>,
    state: Option<String>,
    activity: Option<String>,
    copy: Option<String>,
}

async fn bot(app: &AppHandle, slug: &str) -> Result<BotNow, String> {
    let list = serde_json::to_value(bots::bot_list(app.state::<AppState>()).await?).map_err(e)?;
    let b = list.as_array().into_iter().flatten().find(|b| b["slug"] == slug).ok_or_else(|| format!("The bot {slug} no longer exists. Pick another one."))?;
    let s = |k: &str| b[k].as_str().map(str::to_owned);
    Ok(BotNow { terminal: s("terminal"), state: s("state"), activity: s("activity"), copy: s("copy") })
}

/// What to do for a bot right now, so its prompt gets in: Start it, Restart it (fresh conversation), Send, or Wait.
#[derive(Debug, PartialEq)]
enum Step {
    Start,
    Restart,
    Send,
    Wait,
    Gone,
}

/// `started`: this run started it. A bot just started reads "idle" before its opening turn (and during the trust
/// question on some screens), so then only a finished turn counts.
fn step(state: Option<&str>, activity: Option<&str>, separate: bool, started: bool, saw_work: bool) -> Step {
    match (state == Some("live"), activity) {
        (false, _) if started => Step::Gone,
        (false, _) => Step::Start,
        (true, Some("done" | "idle")) if separate && !started => Step::Restart,
        (true, Some("done")) => Step::Send,
        (true, Some("idle")) if !started || saw_work => Step::Send,
        _ => Step::Wait,
    }
}

/// A delivered prompt. While it is held, no other schedule or flow sends to the same bot.
pub struct Sent {
    pub terminal: Option<String>,
    pub copy: Option<String>,
    /// Where its transcript ended when the prompt went in.
    pub mark: (Option<std::path::PathBuf>, u64),
    _turn: tokio::sync::OwnedMutexGuard<()>,
}

/// Send a prompt to a bot once it is at its prompt. Goes through the bot's own commands, so its tools, folders and the
/// gate are exactly those of a bot you start by hand. `owner`: the schedule or flow that sends it.
pub async fn deliver(app: &AppHandle, slug: &str, owner: &str, prompt: &str, separate: bool) -> Result<Sent, String> {
    let sch = app.state::<Schedules>();
    let lock = Arc::clone(sch.bots.lock().unwrap().entry(slug.to_string()).or_default());
    let turn = lock.lock_owned().await;
    let until = Instant::now() + Duration::from_secs(15 * 60);
    let (mut started, mut saw_work) = (false, false);
    loop {
        let st = app.state::<AppState>();
        terminals(&st).await?; // bot_list reads "not running" when the engine does not answer; do not start twice
        let b = bot(app, slug).await?;
        saw_work |= started && b.activity.as_deref() == Some("working");
        match step(b.state.as_deref(), b.activity.as_deref(), separate, started, saw_work) {
            Step::Send => {
                let mark = b.copy.as_ref().map_or((None, 0), |c| crate::flow::transcript_mark(std::path::Path::new(c)));
                bots::bot_say(slug.into(), prompt.into(), st).await?;
                sch.bot_last.lock().unwrap().insert(slug.into(), owner.into());
                return Ok(Sent { terminal: b.terminal, copy: b.copy, mark, _turn: turn });
            }
            s @ (Step::Start | Step::Restart) => {
                if s == Step::Restart {
                    bots::bot_stop(slug.into(), app.state::<AppState>()).await?;
                }
                bots::bot_start(slug.into(), st).await?;
                started = true;
            }
            Step::Gone => return Err("The bot stopped before the prompt could be sent. Open it to see why.".into()),
            Step::Wait => {}
        }
        if Instant::now() > until {
            return Err(if b.activity.as_deref() == Some("trust") { "Claude Code is asking whether to trust the bot's folder. Answer it, then run this again." } else { "The bot stayed busy for 15 minutes, so the prompt was not sent." }.into());
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

/// The timer. Only in the app that owns this data folder (the caller checks), so two open Rinnes never both fire.
pub fn run(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(3)).await;
        listen(&app).await;
        let mut tidied: Option<Instant> = None;
        loop {
            tick(&app);
            tokio::time::sleep(Duration::from_secs(10)).await;
            // Runs that ended since: every 5 minutes is soon enough.
            if tidied.is_none_or(|t| t.elapsed() > Duration::from_secs(300)) {
                tidied = Some(Instant::now());
                let app = app.clone();
                tauri::async_runtime::spawn(async move { crate::keep::tidy(&app).await });
            }
        }
    });
}

fn tick(app: &AppHandle) {
    let sch = app.state::<Schedules>();
    match sch.load() {
        Ok(all) if all.iter().any(|r| r.s.on) => {}
        _ => return, // nothing to do, or unreadable (the page says so)
    }
    core::refresh_zone();
    let now = core::now();
    let due = sch.change(|all| Ok(take_due(all, now, &core::local_offset)));
    let Ok(due) = due else { return }; // not saved: do not run, or it could run again
    for (rec, d) in due {
        match d {
            Due::Run { late, .. } => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move { fire(&app, &rec, if late { "late" } else { "timer" }, None).await });
            }
            Due::Missed { slot } => sch.log(&Run { at_ms: slot * 1000, ..new_run(&rec, "timer", "skipped", "Rinne was closed or the Mac was asleep at that time.") }),
            Due::No => {}
        }
    }
}

/// What is due now; moves each schedule's clock past it.
fn take_due(all: &mut [Record], now: i64, tz: &impl Fn(i64) -> i64) -> Vec<(Record, Due)> {
    all.iter_mut()
        .filter(|r| r.s.on)
        .filter_map(|r| {
            let (d, next) = core::due(&r.s.when, &r.clock, r.s.missed, now, tz);
            r.clock = next;
            (d != Due::No).then(|| (r.clone(), d))
        })
        .collect()
}

#[derive(Serialize)]
pub struct Info {
    #[serde(flatten)]
    s: Schedule,
    next_ms: Option<i64>,
    last: Option<Run>,
    /// The address to post to; None = webhook off.
    webhook: Option<String>,
    /// Older runs that stay although they are past "keep the last N".
    kept: Vec<crate::keep::KeptRun>,
}

#[tauri::command(async)]
pub fn schedule_list(app: AppHandle) -> Result<Vec<Info>, String> {
    let sch = app.state::<Schedules>();
    let all = sch.load()?;
    let history = store().history();
    let port = *sch.port.lock().unwrap();
    core::refresh_zone();
    let now = core::now();
    Ok(all
        .into_iter()
        .map(|r| Info {
            next_ms: r.s.on.then(|| r.s.when.next_run(&r.clock, now, &core::local_offset)).flatten().map(|t| t * 1000),
            kept: app.state::<crate::keep::Kept>().of(&format!("schedule:{}", r.s.id)),
            last: history.iter().find(|h| h.id == r.s.id).cloned(),
            webhook: r.token.map(|t| format!("http://127.0.0.1:{}/hook/{t}", port.map(|p| p.to_string()).unwrap_or_else(|| "…".into()))),
            s: r.s,
        })
        .collect())
}

/// Create (id "") or change a schedule. Returns its id.
#[tauri::command]
pub async fn schedule_save(schedule: Schedule, app: AppHandle) -> Result<String, String> {
    let mut s = schedule;
    s.name = s.name.trim().into();
    s.validate().map_err(e)?;
    model_args(&s.model, &s.effort)?;
    match &s.target {
        Target::Project { slug, .. } if !Workspace::list(&home()).iter().any(|w| w.slug == *slug) => return Err("Pick a project.".into()),
        Target::Bot { slug, .. } if !rinne_core::bots::list(&home()).iter().any(|b| b.slug == *slug) => return Err("Pick a bot.".into()),
        Target::Flow { slug } if crate::flow::name_of(slug).is_none() => return Err("Pick a flow.".into()),
        _ => {}
    }
    let sch = app.state::<Schedules>();
    let id = sch.change(|all| put(all, s, core::now()))?;
    listen(&app).await;
    Ok(id)
}

fn put(all: &mut Vec<Record>, mut s: Schedule, now: i64) -> Result<String, String> {
    if s.id.is_empty() {
        s.id = core::random_hex(8);
        let id = s.id.clone();
        all.push(Record { s, clock: Clock { cursor: now, day: None }, token: None, last_term: None, last_start: 0 });
        return Ok(id);
    }
    let r = all.iter_mut().find(|r| r.s.id == s.id).ok_or("That schedule was deleted.")?;
    // A new time, or back on: nothing before now counts as missed. Back on at the same time keeps today's run as done.
    if r.s.when != s.when {
        r.clock = Clock { cursor: now, day: None };
    } else if s.on && !r.s.on {
        r.clock.cursor = now;
    }
    if r.s.target != s.target {
        r.last_term = None;
    }
    let id = s.id.clone();
    r.s = s;
    Ok(id)
}

#[tauri::command]
pub async fn schedule_delete(id: String, app: AppHandle) -> Result<(), String> {
    app.state::<Schedules>().change(|all| {
        all.retain(|r| r.s.id != id);
        Ok(())
    })?;
    listen(&app).await;
    Ok(())
}

/// A flow is deleted: its schedules and webhooks go too.
pub async fn drop_flow(app: &AppHandle, flow: &str) -> Result<(), String> {
    app.state::<Schedules>().change(|all| {
        all.retain(|r| !matches!(&r.s.target, Target::Flow { slug } if slug == flow));
        Ok(())
    })?;
    listen(app).await;
    Ok(())
}

#[tauri::command]
pub async fn schedule_run(id: String, app: AppHandle) -> Result<Run, String> {
    let rec = app.state::<Schedules>().load()?.into_iter().find(|r| r.s.id == id).ok_or("That schedule was deleted.")?;
    Ok(fire(&app, &rec, "manual", None).await)
}

/// Newest first; all schedules, or one.
#[tauri::command(async)]
pub fn schedule_history(id: Option<String>) -> Vec<Run> {
    store().history().into_iter().filter(|r| id.as_ref().is_none_or(|i| *i == r.id)).take(200).collect()
}

#[derive(Serialize)]
pub struct Calendar {
    runs: Vec<Run>,
    /// (schedule id, when)
    coming: Vec<(String, i64)>,
}

#[tauri::command(async)]
pub fn schedule_calendar(from_ms: i64, to_ms: i64, app: AppHandle) -> Result<Calendar, String> {
    core::refresh_zone();
    let now = core::now();
    let to = (to_ms / 1000).min(from_ms / 1000 + 62 * 86400) - 1;
    let from = (from_ms / 1000 - 1).max(now);
    let coming = app
        .state::<Schedules>()
        .load()?
        .iter()
        .filter(|r| r.s.on)
        .flat_map(|r| r.s.when.slots(&r.clock, from, to, now, &core::local_offset, 6000).into_iter().map(|t| (r.s.id.clone(), t * 1000)).collect::<Vec<_>>())
        .collect();
    Ok(Calendar { runs: store().history().into_iter().filter(|r| (from_ms..to_ms).contains(&r.at_ms)).collect(), coming })
}

/// Webhook on (a new address) or off. Returns the address.
#[tauri::command]
pub async fn schedule_webhook(id: String, on: bool, app: AppHandle) -> Result<Option<String>, String> {
    let sch = app.state::<Schedules>();
    let token = sch.change(|all| {
        let r = all.iter_mut().find(|r| r.s.id == id).ok_or("That schedule was deleted.")?;
        r.token = on.then(|| core::random_hex(32));
        Ok(r.token.clone())
    })?;
    listen(&app).await;
    let port = *sch.port.lock().unwrap();
    match (token, port) {
        (Some(t), Some(p)) => Ok(Some(format!("http://127.0.0.1:{p}/hook/{t}"))),
        (Some(_), None) => Err("Rinne could not open a port on this Mac for the webhook. Turn it off and on again.".into()),
        (None, _) => Ok(None),
    }
}

/// The session's last reply is only [[no-update]]: the UI then sends no "Finished" notice.
#[tauri::command(async)]
pub fn reply_quiet(terminal: String) -> bool {
    let Some(user_home) = dirs::home_dir() else { return false };
    Workspace::list(&home()).iter().any(|ws| {
        let Some(name) = terminal.strip_prefix(&format!("{}--", ws.slug)) else { return false };
        ws.registry().is_ok_and(|r| r.sessions.iter().any(|s| s.name == name))
            && rinne_core::draft::latest_transcript(&user_home, &ws.session(name).copy).and_then(|p| std::fs::read_to_string(p).ok()).is_some_and(|t| core::quiet_reply(&t))
    })
}

// ---- webhook listener -------------------------------------------------------------------------------------------

const MAX_BODY: usize = 64 * 1024;
const MAX_HEAD: usize = 8 * 1024;

/// Open the listener when some schedule wants it, close it when none does.
async fn listen(app: &AppHandle) {
    let sch = app.state::<Schedules>();
    let mut hook = sch.hook.lock().await;
    let Ok(all) = sch.load() else { return };
    let want = all.iter().any(|r| r.token.is_some());
    if !want {
        if let Some((_, task)) = hook.take() {
            task.abort();
        }
        *sch.port.lock().unwrap() = None;
        return;
    }
    if hook.is_some() {
        return;
    }
    // Random the first time, then the same one, so an address you pasted somewhere keeps working after a restart.
    let saved: u16 = store().read("webhook-port").and_then(|s| s.trim().parse().ok()).unwrap_or(0);
    let l = match TcpListener::bind(("127.0.0.1", saved)).await {
        Ok(l) => l,
        Err(_) => match TcpListener::bind(("127.0.0.1", 0)).await {
            Ok(l) => l,
            Err(x) => return eprintln!("rinne: webhook listener: {x}"),
        },
    };
    let Ok(addr) = l.local_addr() else { return };
    let _ = store().write("webhook-port", addr.port().to_string().as_bytes());
    *sch.port.lock().unwrap() = Some(addr.port());
    let (a, b) = (app.clone(), app.clone());
    let hooks = Arc::new(Hooks {
        find: Box::new(move |token| find(&a.state::<Schedules>().load().unwrap_or_default(), token)),
        go: Box::new(move |id, body| accept(&b, id, body)),
    });
    *hook = Some((addr.port(), tauri::async_runtime::spawn(serve(l, hooks))));
}

/// Every token is compared in full, whichever matches. A schedule that is off does not answer.
fn find(all: &[Record], token: &str) -> Option<String> {
    all.iter().fold(None, |hit, r| match &r.token {
        Some(t) if core::same_secret(t, token) && r.s.on => Some(r.s.id.clone()),
        _ => hit,
    })
}

/// At most one accepted call per schedule in 10 seconds.
fn allow(hits: &mut HashMap<String, Instant>, id: &str, now: Instant) -> bool {
    if hits.get(id).is_some_and(|t| now.duration_since(*t) < Duration::from_secs(10)) {
        return false;
    }
    hits.insert(id.into(), now);
    true
}

fn accept(app: &AppHandle, id: &str, body: Vec<u8>) -> (u16, &'static str) {
    let sch = app.state::<Schedules>();
    let Some(rec) = sch.load().unwrap_or_default().into_iter().find(|r| r.s.id == id) else { return (404, "not found") };
    if !allow(&mut sch.hits.lock().unwrap(), id, Instant::now()) {
        return (429, "one call every 10 seconds");
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let text = String::from_utf8_lossy(&body);
        fire(&app, &rec, "webhook", Some(text.as_ref()).filter(|t| !t.is_empty())).await
    });
    (202, "accepted")
}

struct Hooks {
    /// token -> schedule id
    find: Box<dyn Fn(&str) -> Option<String> + Send + Sync>,
    go: Box<dyn Fn(&str, Vec<u8>) -> (u16, &'static str) + Send + Sync>,
}

async fn serve(l: TcpListener, hooks: Arc<Hooks>) {
    let slots = Arc::new(tokio::sync::Semaphore::new(8));
    loop {
        let Ok((s, _)) = l.accept().await else {
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        };
        let Ok(slot) = Arc::clone(&slots).try_acquire_owned() else { continue }; // too many at once: hang up
        let hooks = Arc::clone(&hooks);
        tauri::async_runtime::spawn(async move {
            let _ = tokio::time::timeout(Duration::from_secs(10), answer(s, &hooks)).await;
            drop(slot);
        });
    }
}

async fn answer(mut s: TcpStream, hooks: &Hooks) -> std::io::Result<()> {
    let (code, msg) = handle(&mut s, hooks).await?;
    let word = match code {
        202 => "Accepted",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        411 => "Length Required",
        413 => "Content Too Large",
        429 => "Too Many Requests",
        _ => "Error",
    };
    let more = match code {
        429 => "Retry-After: 10\r\n",
        405 => "Allow: POST\r\n",
        _ => "",
    };
    s.write_all(format!("HTTP/1.1 {code} {word}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n{more}Connection: close\r\n\r\n{msg}\n", msg.len() + 1).as_bytes()).await?;
    s.shutdown().await?;
    // Read off a little of what was refused, so the sender sees the answer and not a reset connection.
    let _ = tokio::io::copy(&mut (&mut s).take(256 * 1024), &mut tokio::io::sink()).await;
    Ok(())
}

async fn handle(s: &mut TcpStream, hooks: &Hooks) -> std::io::Result<(u16, &'static str)> {
    let mut buf = Vec::new();
    let end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        if buf.len() > MAX_HEAD {
            return Ok((400, "bad request"));
        }
        let mut chunk = [0u8; 2048];
        match s.read(&mut chunk).await? {
            0 => return Ok((400, "bad request")),
            n => buf.extend_from_slice(&chunk[..n]),
        }
    };
    let head = match parse_head(&buf[..end]) {
        Ok(h) => h,
        Err(x) => return Ok(x),
    };
    // Nobody without the token gets Rinne to read a body.
    let Some(id) = (hooks.find)(&head.token) else { return Ok((404, "not found")) };
    if head.len > MAX_BODY {
        return Ok((413, "at most 64 KB"));
    }
    if head.wants_continue {
        s.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await?;
    }
    let mut body = buf.split_off(end + 4);
    body.truncate(head.len);
    let have = body.len();
    body.resize(head.len, 0);
    s.read_exact(&mut body[have..]).await?;
    Ok((hooks.go)(&id, body))
}

#[derive(Debug)]
struct Head {
    token: String,
    len: usize,
    wants_continue: bool,
}

/// POST /hook/<token> addressed to this Mac, not from a web page (an Origin header, or a Host name that only points
/// here: a site can aim its own name at 127.0.0.1).
fn parse_head(head: &[u8]) -> Result<Head, (u16, &'static str)> {
    let bad = (400, "bad request");
    let text = std::str::from_utf8(head).map_err(|_| bad)?;
    let mut lines = text.split("\r\n");
    let mut first = lines.next().unwrap_or("").split(' ');
    let (method, path, version) = (first.next().unwrap_or(""), first.next().unwrap_or(""), first.next().unwrap_or(""));
    if !version.starts_with("HTTP/1.") || first.next().is_some() {
        return Err(bad);
    }
    let (mut host, mut len, mut wants_continue) = (None, None, false);
    for l in lines {
        let (k, v) = l.split_once(':').ok_or(bad)?;
        let v = v.trim();
        match k.to_ascii_lowercase().as_str() {
            "host" if host.is_some() => return Err(bad),
            "host" => host = Some(v.to_owned()),
            "origin" => return Err((403, "not from a web page")),
            "transfer-encoding" => return Err((411, "send a Content-Length")),
            "content-length" if len.is_some() || !v.bytes().all(|b| b.is_ascii_digit()) => return Err(bad),
            "content-length" => len = Some(v.parse::<usize>().map_err(|_| bad)?),
            "expect" => wants_continue = v.eq_ignore_ascii_case("100-continue"),
            _ => {}
        }
    }
    let host = host.unwrap_or_default();
    if !["127.0.0.1", "localhost"].contains(&host.split(':').next().unwrap_or("")) {
        return Err((403, "only from this Mac"));
    }
    if method != "POST" {
        return Err((405, "use POST"));
    }
    let token = path.strip_prefix("/hook/").ok_or((404, "not found"))?.split('?').next().unwrap_or("").to_owned();
    Ok(Head { token, len: len.unwrap_or(0), wants_continue })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rinne_core::schedule::{Missed, When};

    fn rec(id: &str, on: bool, token: Option<&str>) -> Record {
        Record {
            s: Schedule { id: id.into(), name: "n".into(), prompt: "p".into(), target: Target::Project { slug: "w".into(), track: String::new() }, when: When::Daily { time: 540 }, model: String::new(), effort: String::new(), on, missed: Missed::Skip, keep: 10 },
            clock: Clock::default(),
            token: token.map(Into::into),
            last_term: None,
            last_start: 0,
        }
    }

    #[test]
    fn due_moves_the_clock_and_off_schedules_stay_put() {
        let nine = 20000 * 86400 + 9 * 3600;
        let mut all = vec![rec("a", true, None), rec("b", false, None)];
        for r in &mut all {
            r.clock.cursor = nine - 60;
        }
        let d = take_due(&mut all, nine + 5, &|_| 0);
        assert_eq!(d.len(), 1);
        assert_eq!((d[0].0.s.id.as_str(), &d[0].1), ("a", &Due::Run { slot: nine, late: false }));
        assert!(take_due(&mut all, nine + 15, &|_| 0).is_empty());
        assert_eq!(all[1].clock.cursor, nine - 60);
    }

    #[test]
    fn saving_keeps_the_token_and_turning_on_does_not_run_old_slots() {
        let mut all = vec![];
        let mut s = rec("", true, None).s;
        s.id = put(&mut all, s.clone(), 1000).unwrap();
        assert_eq!(all[0].clock.cursor, 1000, "nothing before it was made is missed");
        all[0].token = Some("t".into());
        all[0].clock = Clock { cursor: 1000, day: Some(3) };
        s.name = "renamed".into();
        put(&mut all, s.clone(), 5000).unwrap();
        assert_eq!((all[0].token.as_deref(), all[0].clock.cursor), (Some("t"), 1000), "a rename moves nothing");
        s.on = false;
        put(&mut all, s.clone(), 6000).unwrap();
        s.on = true;
        put(&mut all, s.clone(), 9000).unwrap();
        assert_eq!(all[0].clock, Clock { cursor: 9000, day: Some(3) });
        s.when = When::Hourly { minute: 1 };
        put(&mut all, s.clone(), 9500).unwrap();
        assert_eq!(all[0].clock, Clock { cursor: 9500, day: None });
        s.id = "gone".into();
        assert!(put(&mut all, s, 1).is_err());
    }

    #[test]
    fn a_bot_gets_its_prompt_only_at_its_prompt() {
        let s = |st, act, sep, started, saw| step(st, act, sep, started, saw);
        assert_eq!(s(None, None, false, false, false), Step::Start);
        assert_eq!(s(Some("finished"), None, false, false, false), Step::Start);
        assert_eq!(s(Some("live"), Some("done"), false, false, false), Step::Send);
        assert_eq!(s(Some("live"), Some("working"), false, false, false), Step::Wait);
        assert_eq!(s(Some("live"), Some("trust"), false, true, false), Step::Wait);
        assert_eq!(s(Some("live"), Some("blocked"), true, false, false), Step::Wait, "never restarts a bot that waits for you");
        assert_eq!(s(Some("live"), Some("idle"), false, true, false), Step::Wait, "not before its opening turn");
        assert_eq!(s(Some("live"), Some("idle"), false, true, true), Step::Send);
        assert_eq!(s(Some("live"), Some("idle"), true, false, false), Step::Restart);
        assert_eq!(s(Some("live"), Some("done"), true, true, true), Step::Send);
        assert_eq!(s(None, None, true, true, true), Step::Gone, "does not start it again and again");
    }

    #[test]
    fn request_heads() {
        let p = |s: &str| parse_head(s.replace('\n', "\r\n").as_bytes());
        let h = p("POST /hook/abc?x=1 HTTP/1.1\nHost: 127.0.0.1:5\nContent-Length: 7").unwrap();
        assert_eq!((h.token.as_str(), h.len), ("abc", 7));
        assert_eq!(p("POST /hook/a HTTP/1.1\nHost: localhost").unwrap().len, 0);
        let code = |s: &str| p(s).unwrap_err().0;
        assert_eq!(code("GET /hook/a HTTP/1.1\nHost: localhost"), 405);
        assert_eq!(code("POST /x HTTP/1.1\nHost: localhost"), 404);
        assert_eq!(code("POST /hook/a HTTP/1.1\nHost: evil.example"), 403);
        assert_eq!(code("POST /hook/a HTTP/1.1"), 403);
        assert_eq!(code("POST /hook/a HTTP/1.1\nHost: localhost\nOrigin: https://evil.example"), 403);
        assert_eq!(code("POST /hook/a HTTP/1.1\nHost: localhost\nTransfer-Encoding: chunked"), 411);
        assert_eq!(code("POST /hook/a HTTP/1.1\nHost: localhost\nContent-Length: 1\nContent-Length: 2"), 400);
        assert_eq!(code("POST /hook/a HTTP/1.1\nHost: localhost\nContent-Length: -1"), 400);
        assert_eq!(code("nonsense"), 400);
    }

    #[test]
    fn tokens_find_their_schedule_and_calls_are_spaced() {
        let all = [rec("a", true, Some("t1")), rec("b", false, Some("t2")), rec("c", true, None)];
        assert_eq!(find(&all, "t1").as_deref(), Some("a"));
        assert_eq!(find(&all, "t2"), None, "off");
        assert_eq!(find(&all, ""), None);
        let (mut hits, t) = (HashMap::new(), Instant::now());
        assert!(allow(&mut hits, "a", t) && !allow(&mut hits, "a", t + Duration::from_secs(9)) && allow(&mut hits, "b", t));
        assert!(allow(&mut hits, "a", t + Duration::from_secs(10)));
    }

    /// A real listener over real sockets.
    #[test]
    fn listener_answers_on_loopback_only_to_the_token_and_within_the_limits() {
        tauri::async_runtime::block_on(async {
            let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let addr = l.local_addr().unwrap();
            assert!(addr.ip().is_loopback());
            let got = Arc::new(Mutex::new(Vec::<Vec<u8>>::new()));
            let g = Arc::clone(&got);
            let hooks = Hooks { find: Box::new(|t| (t == "tok").then(|| "a".into())), go: Box::new(move |_, b| { g.lock().unwrap().push(b); (202, "accepted") }) };
            let task = tauri::async_runtime::spawn(serve(l, Arc::new(hooks)));
            let send = |req: Vec<u8>| async move {
                let mut s = TcpStream::connect(addr).await.unwrap();
                let _ = s.write_all(&req).await;
                let mut out = String::new();
                let _ = s.read_to_string(&mut out).await;
                out
            };
            let post = |token: &str, body: &[u8]| [format!("POST /hook/{token} HTTP/1.1\r\nHost: {addr}\r\nContent-Length: {}\r\n\r\n", body.len()).as_bytes(), body].concat();
            assert!(send(post("tok", b"hello")).await.starts_with("HTTP/1.1 202"));
            assert!(send(post("nope", b"hello")).await.starts_with("HTTP/1.1 404"));
            assert!(send(post("tok", &vec![b'x'; MAX_BODY])).await.starts_with("HTTP/1.1 202"));
            assert!(send(post("tok", &vec![b'x'; MAX_BODY + 1])).await.starts_with("HTTP/1.1 413"));
            assert!(send(vec![b'x'; MAX_HEAD + 4096]).await.starts_with("HTTP/1.1 400"));
            let sizes: Vec<usize> = got.lock().unwrap().iter().map(Vec::len).collect();
            assert_eq!(sizes, [5, MAX_BODY]);
            task.abort();
        });
    }
}
