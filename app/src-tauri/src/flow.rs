//! Runs flows (rinne_core::flow): each step once the steps it runs after are done, up to 3 at a time, each in a
//! session or bot started the usual way, so the gate applies to every step. Triggers are by hand, or a
//! schedule/webhook/GitHub watch whose target is the flow (schedule.rs).

use crate::loops::home;
use crate::bots::{deliver, left_chat};
use crate::schedule::{e, terminal_state};
use crate::sessions::{model_args, start_session, StartOpts};
use crate::AppState;
use rinne_core::flow::{self as core, Action, Flow, Flows as Store, Input, Run};
use rinne_core::schedule::{last_reply, run_name};
use rinne_core::workspace::Workspace;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub struct Flows {
    file: Mutex<()>,
    /// Flow id -> stop flag of its run: one run per flow at a time.
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

fn store() -> Store {
    Store::new(&home())
}

fn now_ms() -> i64 {
    rinne_core::schedule::now() * 1000
}

fn find(id: &str) -> Result<Flow, String> {
    store().load().map_err(e)?.into_iter().find(|f| f.id == id).ok_or_else(|| "That flow was deleted.".into())
}

pub fn name_of(id: &str) -> Option<String> {
    find(id).ok().map(|f| f.name)
}

/// Only in the Rinne that owns this data folder, at start.
pub fn init() {
    store().tidy(now_ms());
}

pub fn is_running(app: &AppHandle, id: &str) -> bool {
    app.state::<Flows>().running.lock().unwrap().contains_key(id)
}

struct Running(AppHandle, String);
impl Drop for Running {
    fn drop(&mut self) {
        self.0.state::<Flows>().running.lock().unwrap().remove(&self.1);
    }
}

/// Start a run in the background; returns its id. `only`: just that step, with the answers of earlier runs.
pub fn begin(app: &AppHandle, id: &str, input: Input, trigger: &str, only: Option<usize>) -> Result<String, String> {
    let f = find(id)?;
    f.validate().map_err(e)?;
    if only.is_some_and(|o| o >= f.steps.len()) {
        return Err("That step was removed.".into());
    }
    let mut outputs: Vec<Option<String>> = vec![None; f.steps.len()];
    if let Some(o) = only {
        // The newest answer each earlier step gave, as long as it is still that step.
        for (i, out) in outputs.iter_mut().enumerate().take(o) {
            *out = store().runs().iter().filter(|r| r.flow == f.id).find_map(|r| r.steps.get(i).filter(|s| s.name == f.steps[i].name && s.state == "done").and_then(|s| s.output.clone()));
        }
        core::prompt(&f.steps[o].text, o, &input, &outputs).map_err(e)?; // say what is missing before starting
    }
    let stop = Arc::new(AtomicBool::new(false));
    {
        let st = app.state::<Flows>();
        let mut running = st.running.lock().unwrap();
        if running.contains_key(id) {
            return Err(format!("{} is already running.", f.name));
        }
        running.insert(id.into(), Arc::clone(&stop));
    }
    let guard = Running(app.clone(), id.into());
    let run = Run::new(&f, input, trigger, only, now_ms());
    store().save_run(&run).map_err(e)?;
    let rid = run.id.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        go(&app, Arc::new(f), Arc::new(Mutex::new(run)), outputs, stop, only.is_some()).await;
        drop(guard);
    });
    Ok(rid)
}

/// The run, shared by the steps that run side by side; every change is saved.
type Shared = Arc<Mutex<Run>>;

fn keep(run: &Run) {
    if let Err(x) = store().save_run(run) {
        eprintln!("rinne: flow history: {x:#}");
    }
}

fn set(run: &Shared, i: usize, f: impl FnOnce(&mut core::StepRun)) {
    let mut r = run.lock().unwrap();
    f(&mut r.steps[i]);
    keep(&r);
}

async fn go(app: &AppHandle, f: Arc<Flow>, run: Shared, mut outputs: Vec<Option<String>>, stop: Arc<AtomicBool>, only: bool) {
    let mut tasks = tokio::task::JoinSet::new();
    let mut failed = false;
    loop {
        let mut moved = false;
        if !stop.load(Ordering::Relaxed) {
            let states: Vec<String> = run.lock().unwrap().steps.iter().map(|s| s.state.clone()).collect();
            for n in f.next(&states, &outputs, only) {
                match n {
                    core::Next::Skip(i, why) => set(&run, i, |s| (s.state, s.reason) = ("skipped".into(), why)),
                    core::Next::Run(i) if tasks.len() < core::PARALLEL => {
                        set(&run, i, |s| (s.state, s.start_ms) = ("running".into(), now_ms()));
                        let (app, f, run, outs, stop) = (app.clone(), Arc::clone(&f), Arc::clone(&run), outputs.clone(), Arc::clone(&stop));
                        tasks.spawn(async move { (i, one(&app, &f, i, &run, &outs, &stop).await) });
                    }
                    core::Next::Run(_) => continue,
                }
                moved = true;
            }
        }
        if tasks.is_empty() && !moved {
            break;
        }
        let Some(done) = tasks.join_next().await else { continue };
        let Ok((i, r)) = done else { continue }; // a step's task panicked: its state stays "running" and end() fails it
        match r {
            Ok(out) => {
                outputs[i] = out.clone();
                set(&run, i, |s| (s.state, s.end_ms, s.output, s.reason) = ("done".into(), now_ms(), out, String::new()));
            }
            Err(why) => {
                failed = true;
                set(&run, i, |s| (s.state, s.end_ms, s.reason) = ("failed".into(), now_ms(), why.clone()));
                if !stop.load(Ordering::Relaxed) {
                    crate::native::notify_away(app, &f.name, &format!("The flow failed at {}: {why}", f.steps[i].name));
                }
            }
        }
    }
    let mut r = run.lock().unwrap();
    let stopped = stop.load(Ordering::Relaxed);
    let failed = failed || r.steps.iter().any(|s| s.state == "running");
    r.end(if stopped { "stopped" } else if failed { "failed" } else { "done" }, "Stopped before it finished.", now_ms());
    keep(&r);
}

async fn one(app: &AppHandle, f: &Flow, i: usize, run: &Shared, outputs: &[Option<String>], stop: &AtomicBool) -> Result<Option<String>, String> {
    let step = &f.steps[i];
    let input = run.lock().unwrap().input.clone();
    if stop.load(Ordering::Relaxed) {
        return Err("Stopped by you.".into());
    }
    match &step.action {
        Action::Notify => {
            let text = core::note(&step.text, i, &input, outputs).map_err(e)?;
            // You asked for this one by making the step, so it counts as "needs me".
            crate::native::app_notify(app.clone(), f.name.clone(), text, Some("needs".into()))?;
            Ok(None)
        }
        Action::Session { slug, track, model, effort, .. } => {
            let text = core::prompt(&step.text, i, &input, outputs).map_err(e)?;
            let st = app.state::<AppState>();
            crate::sessions::terminals(&st).await?; // the engine answers, before a copy is made
            let ws = Workspace::open(&home(), slug).map_err(|_| format!("The project {slug} is no longer in Rinne. Edit the step to pick another."))?;
            let taken: Vec<String> = ws.registry().map_err(e)?.sessions.into_iter().map(|s| s.name).collect();
            let name = run_name(slug, &format!("{} {}", f.name.chars().take(18).collect::<String>(), step.name), &taken);
            let term = start_session(&st, slug, &name, &format!("{}: {}", f.name, step.name), &StartOpts { prompt: text.clone(), track: track.clone(), model: model.clone(), effort: effort.clone(), ..Default::default() }).await?;
            crate::keep::note(&ws.session(&name).dir, &crate::keep::flow_step(&f.id, &step.name), &text);
            set(run, i, |s| s.terminal = Some(term.clone()));
            wait_reply(app, run, i, &term, &ws.session(&name).copy, (None, 0), stop).await.map(Some)
        }
        Action::Harness { name, .. } => {
            let text = core::prompt(step.template(), i, &input, outputs).map_err(e)?;
            tokio::select! {
                r = crate::harness::use_job(name, &text) => r.map(|u| Some(u.answer)),
                _ = stopped(stop) => Err("Stopped by you.".into()),
            }
        }
        Action::Bot { slug, separate } => {
            let text = core::prompt(&step.text, i, &input, outputs).map_err(e)?;
            set(run, i, |s| (s.bot, s.reason) = (Some(slug.clone()), "Waiting for the bot to be free.".into()));
            let owner = format!("flow {}", f.id);
            let sent = tokio::select! {
                r = deliver(app, slug, &owner, &text, *separate) => r?,
                _ = stopped(stop) => return Err("Stopped by you.".into()),
            };
            set(run, i, |s| (s.reason, s.terminal) = (String::new(), sent.terminal.clone()));
            let (Some(term), Some(copy)) = (sent.terminal.clone(), sent.copy.clone()) else { return Err("The bot has no session to read its answer from.".into()) };
            let chat = sent.mark.0.clone().ok_or("The bot has no chat to read its answer from.")?;
            let out = tokio::select! {
                r = wait_reply(app, run, i, &term, Path::new(&copy), sent.mark.clone(), stop) => r,
                _ = left_chat(slug, &chat) => Err("The bot was moved to another chat before it answered.".into()),
            };
            drop(sent); // held until now: no other prompt reaches this bot while its answer is awaited
            out.map(Some)
        }
    }
}

async fn stopped(stop: &AtomicBool) {
    while !stop.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// What was said after the mark: in the chat it names (a bot has several), else in the copy's newest one.
fn reply_since(copy: &Path, mark: &(Option<PathBuf>, u64)) -> Option<String> {
    let p = mark.0.clone().or_else(|| rinne_core::draft::latest_transcript(&dirs::home_dir()?, copy))?;
    let mut f = std::fs::File::open(&p).ok()?;
    f.seek(SeekFrom::Start(mark.1)).ok()?;
    let mut b = Vec::new();
    f.read_to_end(&mut b).ok()?;
    last_reply(&String::from_utf8_lossy(&b))
}

/// Wait until the turn is over and return its last answer. Approvals and the trust question can take you a while.
#[allow(clippy::too_many_arguments)]
async fn wait_reply(app: &AppHandle, run: &Shared, i: usize, term: &str, copy: &Path, mark: (Option<PathBuf>, u64), stop: &AtomicBool) -> Result<String, String> {
    let until = Instant::now() + Duration::from_secs(6 * 3600);
    let (mut last, mut misses) = (None, 0);
    loop {
        tokio::time::sleep(Duration::from_secs(3)).await;
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped by you. Its session keeps running.".into());
        }
        let st = app.state::<AppState>();
        let (state, activity) = match crate::sessions::terminals(&st).await {
            Ok(t) => {
                misses = 0;
                terminal_state(&t, term)
            }
            Err(x) if misses >= 20 => return Err(x),
            Err(_) => {
                misses += 1;
                continue;
            }
        };
        let reply = reply_since(copy, &mark);
        match turn(state.as_deref(), activity.as_deref(), reply.as_deref(), last.as_deref()) {
            Turn::Over => return Ok(core::cut(&reply.unwrap_or_default())),
            Turn::Gone => return Err("Its session ended before it answered. Open it to see why.".into()),
            Turn::Going => {}
        }
        last = reply;
        let why = match activity.as_deref() {
            Some("trust") => "Claude Code asks whether to trust the folder.",
            Some("blocked") => "Waiting for your answer or approval.",
            _ => "",
        };
        if run.lock().unwrap().steps[i].reason != why {
            set(run, i, |s| s.reason = why.into());
        }
        if Instant::now() > until {
            return Err("It did not finish in 6 hours.".into());
        }
    }
}

#[derive(Debug, PartialEq)]
enum Turn {
    Going,
    Over,
    Gone,
}

/// Over = at its prompt with an answer that is the same as at the last look ("done" can still be the turn before, and
/// the transcript can be a moment behind the screen).
fn turn(state: Option<&str>, activity: Option<&str>, reply: Option<&str>, last: Option<&str>) -> Turn {
    match (state, activity) {
        (Some("live"), Some("done" | "idle")) if reply.is_some() && reply == last => Turn::Over,
        (Some("live"), _) => Turn::Going,
        // It ended by itself after answering: the answer counts.
        _ if reply.is_some() && reply == last => Turn::Over,
        _ if reply.is_some() => Turn::Going,
        _ => Turn::Gone,
    }
}

#[derive(Serialize)]
pub struct Info {
    #[serde(flatten)]
    f: Flow,
    running: bool,
    last: Option<Run>,
    /// Older sessions that stay although they are past "keep the last N".
    kept: Vec<crate::keep::KeptRun>,
}

#[tauri::command(async)]
pub fn flow_list(app: AppHandle) -> Result<Vec<Info>, String> {
    let runs = store().runs();
    Ok(store().load().map_err(e)?.into_iter().map(|f| Info { kept: app.state::<crate::keep::Kept>().of(&format!("flow:{}", f.id)), running: is_running(&app, &f.id), last: runs.iter().find(|r| r.flow == f.id).cloned(), f }).collect())
}

/// Create (id "") or change. Returns the id.
#[tauri::command(async)]
pub fn flow_save(flow: Flow, app: AppHandle) -> Result<String, String> {
    let mut f = flow;
    f.name = f.name.trim().into();
    f.validate().map_err(e)?;
    let (ws, bots) = (Workspace::list(&home()), rinne_core::bots::list(&home()));
    for (i, s) in f.steps.iter().enumerate() {
        match &s.action {
            Action::Session { slug, model, effort, .. } => {
                model_args(model, effort)?;
                if !ws.iter().any(|w| w.slug == *slug) {
                    return Err(format!("Step {}: pick a project.", i + 1));
                }
            }
            Action::Bot { slug, .. } if !bots.iter().any(|b| b.slug == *slug) => return Err(format!("Step {}: pick a bot.", i + 1)),
            Action::Harness { name, .. } if rinne_core::workflow::Workflow::open(&home(), name).is_err() => return Err(format!("Step {}: pick a Harness job.", i + 1)),
            _ => {}
        }
    }
    put(&app, f)
}

fn put(app: &AppHandle, mut f: Flow) -> Result<String, String> {
    let st = app.state::<Flows>();
    let _g = st.file.lock().unwrap();
    let mut all = store().load().map_err(e)?;
    if f.id.is_empty() {
        f.id = rinne_core::schedule::random_hex(8);
        all.push(f.clone());
    } else {
        *all.iter_mut().find(|x| x.id == f.id).ok_or("That flow was deleted.")? = f.clone();
    }
    store().save(&all).map_err(e)?;
    Ok(f.id)
}

/// Its schedules and webhooks go with it.
#[tauri::command]
pub async fn flow_delete(id: String, app: AppHandle) -> Result<(), String> {
    if is_running(&app, &id) {
        return Err("It is running. Stop it first.".into());
    }
    crate::schedule::drop_flow(&app, &id).await?;
    let st = app.state::<Flows>();
    let _g = st.file.lock().unwrap();
    let mut all = store().load().map_err(e)?;
    all.retain(|f| f.id != id);
    store().save(&all).map_err(e)
}

#[tauri::command(async)]
pub fn flow_run(id: String, input: String, only: Option<usize>, app: AppHandle) -> Result<String, String> {
    if input.len() > 20_000 || input.contains('\0') {
        return Err("The input is too long. Keep it under 20,000 characters.".into());
    }
    begin(&app, &id, Input { text: input, data: None }, if only.is_some() { "step" } else { "manual" }, only)
}

/// Stops after what is running now; sessions and bots it started keep going.
#[tauri::command]
pub fn flow_stop(id: String, app: AppHandle) {
    if let Some(s) = app.state::<Flows>().running.lock().unwrap().get(&id) {
        s.store(true, Ordering::Relaxed);
    }
}

#[tauri::command(async)]
pub fn flow_runs(id: String) -> Vec<Run> {
    store().runs().into_iter().filter(|r| r.flow == id).take(50).collect()
}

#[tauri::command(async)]
pub fn flow_export(id: String) -> Result<String, String> {
    find(&id).map(|f| f.export())
}

/// Write the export to <home>/flows/exports and show it in Finder. Returns the path.
#[tauri::command(async)]
pub fn flow_export_file(id: String) -> Result<String, String> {
    let f = find(&id)?;
    let name = match rinne_core::bots::slugify(&f.name) {
        n if n.is_empty() => "flow".to_string(),
        n => n,
    };
    let dir = home().join("flows/exports");
    let file = format!("{name}.json");
    rinne_core::schedule::Store::at(dir.clone()).write(&file, f.export().as_bytes()).map_err(e)?;
    let p = dir.join(file);
    if !crate::selftest::enabled() {
        let _ = std::process::Command::new("open").arg("-R").arg(&p).status();
    }
    Ok(p.to_string_lossy().into_owned())
}

/// A new flow from a shared file. Its projects and bots may not exist here: the page marks those steps, and they fail
/// plainly until you pick others.
#[tauri::command(async)]
pub fn flow_import(text: String, app: AppHandle) -> Result<String, String> {
    let f = Flow::import(&text).map_err(e)?;
    for s in &f.steps {
        if let Action::Session { model, effort, .. } = &s.action {
            model_args(model, effort)?;
        }
    }
    put(&app, f)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turn_is_over_only_at_the_prompt_with_a_settled_answer() {
        assert_eq!(turn(Some("live"), Some("done"), None, None), Turn::Going, "still the turn before");
        assert_eq!(turn(Some("live"), Some("done"), Some("a"), None), Turn::Going, "may still grow");
        assert_eq!(turn(Some("live"), Some("done"), Some("a"), Some("a")), Turn::Over);
        assert_eq!(turn(Some("live"), Some("working"), Some("a"), Some("a")), Turn::Going);
        assert_eq!(turn(Some("live"), Some("blocked"), Some("a"), Some("a")), Turn::Going, "waits for an approval");
        assert_eq!(turn(Some("finished"), None, Some("a"), Some("a")), Turn::Over);
        assert_eq!(turn(None, None, None, None), Turn::Gone);
    }

    #[test]
    fn the_answer_is_what_came_after_the_mark() {
        let t = tempfile_dir();
        let p = t.join("a.jsonl");
        let line = |s: &str| format!("{}\n", serde_json::json!({"type": "assistant", "message": {"content": [{"type": "text", "text": s}]}}));
        std::fs::write(&p, line("old")).unwrap();
        let read = |from: u64| reply_since(&t, &(Some(p.clone()), from));
        let mark = std::fs::metadata(&p).unwrap().len();
        assert_eq!(read(mark), None);
        std::fs::write(&p, line("old") + &line("new")).unwrap();
        assert_eq!(read(mark).as_deref(), Some("new"));
        std::fs::write(t.join("b.jsonl"), line("another chat, newer")).unwrap();
        assert_eq!(read(mark).as_deref(), Some("new"), "only the chat the prompt went into");
        assert_eq!(reply_since(&t, &(Some(t.join("not-yet.jsonl")), 0)), None, "a new chat before its first line");
    }

    fn tempfile_dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("rinne-flow-{}", rinne_core::schedule::random_hex(6)));
        std::fs::create_dir_all(&d).unwrap();
        d
    }
}
