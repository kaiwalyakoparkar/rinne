//! Workflow + loop commands (M2). Files live under ~/Rinne (RINNE_HOME overrides); the vault key lives in the
//! Keychain, service "Rinne", account "vault-key".

use rinne_core::looprun::{run_loop, LoopConfig, LoopEvent};
use rinne_core::vault::{new_key, VaultKey};
use rinne_core::workflow::{commit, CaseRow, Workflow};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::ipc::Channel;
use tauri::State;

#[derive(Default)]
pub struct Loops {
    running: Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>,
}

pub fn home() -> PathBuf {
    std::env::var_os("RINNE_HOME").map(PathBuf::from).unwrap_or_else(|| dirs::home_dir().expect("home dir").join("Rinne"))
}

pub fn vault_key() -> Result<VaultKey, String> {
    let e = keyring::Entry::new("Rinne", "vault-key").map_err(|e| format!("Keychain: {e}"))?;
    match e.get_secret() {
        Ok(k) if k.len() == 32 => Ok(k.try_into().expect("32 bytes")),
        Ok(_) => Err("Keychain item Rinne/vault-key is damaged".into()),
        Err(keyring::Error::NoEntry) => {
            let k = new_key();
            e.set_secret(&k).map_err(|e| format!("Keychain: {e}"))?;
            Ok(k)
        }
        Err(err) => Err(format!("Keychain: {err}")),
    }
}

fn s<E: std::fmt::Display>(e: E) -> String {
    format!("{e:#}")
}

#[derive(Serialize)]
pub struct WorkflowInfo {
    name: String,
    cases: usize,
    has_cases: bool,
    running: bool,
    summary: Option<Value>,
}

#[derive(Serialize)]
pub struct WorkflowFiles {
    has_cases: bool,
    workflow: String,
    instructions: String,
    failures: String,
    journal: String,
    proposals: String,
    summary: Option<Value>,
    baseline: Option<Value>,
    rounds: Vec<Value>,
}

#[derive(Deserialize)]
pub struct LoopSettings {
    rounds: usize,
    repeats: usize,
    parallel: usize,
    model: String,
    tuner_model: String,
}

fn read_json(p: PathBuf) -> Option<Value> {
    fs::read(p).ok().and_then(|b| serde_json::from_slice(&b).ok())
}

#[tauri::command]
pub fn workflow_list(loops: State<'_, Loops>) -> Result<Vec<WorkflowInfo>, String> {
    let dir = home().join("workflows");
    let mut out = Vec::new();
    for e in fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(wf) = Workflow::open(&home(), &name) else { continue };
        out.push(WorkflowInfo {
            cases: wf.cases().map(|c| c.len()).unwrap_or(0),
            has_cases: wf.has_cases(),
            running: loops.running.lock().unwrap().get(&name).is_some_and(|h| !h.inner().is_finished()),
            summary: read_json(wf.dir.join("runs/summary.json")),
            name,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

/// `cases_path`: JSON Lines, one {"id", "created", "input", "label"} per line.
#[tauri::command(async)]
pub fn workflow_create(name: String, instructions: String, score_py: String, cases_path: String, holdout: usize) -> Result<(), String> {
    let rows = read_rows(&cases_path)?;
    let key = vault_key()?;
    Workflow::create(&home(), name.trim(), &instructions, &score_py, &rows, holdout, &key).map_err(s)?;
    Ok(())
}

fn read_rows(cases_path: &str) -> Result<Vec<CaseRow>, String> {
    let text = fs::read_to_string(cases_path).map_err(|e| format!("Cannot read {cases_path}: {e}"))?;
    text.lines()
        .enumerate()
        .filter(|(_, l)| !l.trim().is_empty())
        .map(|(i, l)| serde_json::from_str(l).map_err(|e| format!("Line {}: {e}", i + 1)))
        .collect()
}

/// Seal labelled cases for a workflow that has none yet (e.g. one saved from a session).
#[tauri::command(async)]
pub fn workflow_add_cases(name: String, score_py: String, cases_path: String, holdout: usize) -> Result<(), String> {
    let wf = Workflow::open(&home(), &name).map_err(s)?;
    wf.add_cases(&score_py, &read_rows(&cases_path)?, holdout, &vault_key()?).map_err(s)
}

#[tauri::command]
pub fn workflow_read(name: String) -> Result<WorkflowFiles, String> {
    let wf = Workflow::open(&home(), &name).map_err(s)?;
    let r = |p: &str| fs::read_to_string(wf.dir.join(p)).unwrap_or_default();
    let mut rounds = Vec::new();
    for n in 1.. {
        let Some(v) = read_json(wf.dir.join(format!("runs/{n}/scores.json"))) else {
            if wf.dir.join(format!("runs/{n}")).is_dir() { continue_round(&mut rounds, n); continue; }
            break;
        };
        rounds.push(serde_json::json!({"round": n, "scores": v}));
    }
    Ok(WorkflowFiles {
        has_cases: wf.has_cases(),
        workflow: r("workflow.md"),
        instructions: r("worker/CLAUDE.md"),
        failures: r("failures.md"),
        journal: r("tuner/journal.md"),
        proposals: r("tuner/proposals.md"),
        summary: read_json(wf.dir.join("runs/summary.json")),
        baseline: read_json(wf.dir.join("runs/0-baseline/scores.json")),
        rounds,
    })
}

/// A round that ended at a wall or with no proposal has a folder but no scores.
fn continue_round(rounds: &mut Vec<Value>, n: usize) {
    rounds.push(serde_json::json!({"round": n, "scores": null}));
}

/// Save one of the files the user may edit by hand, and commit it so the loop starts from it.
#[tauri::command]
pub fn workflow_save(name: String, file: String, text: String, loops: State<'_, Loops>) -> Result<(), String> {
    if loops.running.lock().unwrap().get(&name).is_some_and(|h| !h.inner().is_finished()) {
        return Err(format!("{name} is running. Stop the loop before editing its files."));
    }
    let wf = Workflow::open(&home(), &name).map_err(s)?;
    let rel = match file.as_str() {
        "workflow" => "workflow.md",
        "instructions" => "worker/CLAUDE.md",
        "failures" => "failures.md",
        _ => return Err(format!("Not an editable file: {file}")),
    };
    fs::write(wf.dir.join(rel), text).map_err(s)?;
    commit(&wf.dir, &format!("edit {rel}")).map_err(s)
}

#[tauri::command(async)]
pub fn loop_start(name: String, settings: LoopSettings, on_event: Channel<LoopEvent>, loops: State<'_, Loops>) -> Result<(), String> {
    let wf = Workflow::open(&home(), &name).map_err(s)?;
    if !wf.has_cases() {
        return Err(format!("{name} has no labelled cases yet. Add them in Set up before running the loop."));
    }
    let key = vault_key()?;
    let mut running = loops.running.lock().unwrap();
    if running.get(&name).is_some_and(|h| !h.inner().is_finished()) {
        return Err(format!("{name} is already running"));
    }
    let cfg = LoopConfig {
        claude: which("claude").ok_or("Claude Code (`claude`) is not on your PATH. Install it, then try again.")?,
        python: which("python3").ok_or("Python 3.10+ (`python3`) is needed for score code.")?,
        rounds: settings.rounds,
        repeats: settings.repeats.max(1),
        parallel: settings.parallel.max(1),
        model: settings.model,
        tuner_model: settings.tuner_model,
        // A Finder-launched app has a bare PATH; an npm-installed claude needs node on it.
        worker_env: login_path().into_iter().map(|p| ("PATH".to_string(), p)).collect(),
        tuner_env: login_path().into_iter().map(|p| ("PATH".to_string(), p)).collect(),
        ..LoopConfig::default()
    };
    let ch = on_event.clone();
    let h = tauri::async_runtime::spawn(async move {
        if let Err(e) = run_loop(&wf, &key, &cfg, move |ev| { let _ = ch.send(ev); }).await {
            let _ = on_event.send(LoopEvent::Phase { round: 0, phase: format!("error: {e:#}") });
        }
    });
    running.insert(name, h);
    Ok(())
}

#[tauri::command]
pub async fn loop_stop(name: String, loops: State<'_, Loops>) -> Result<(), String> {
    let h = loops.running.lock().unwrap().remove(&name);
    if let Some(h) = h {
        h.abort(); // child `claude` processes are killed on drop
        let _ = h.await; // wait until it really stopped, so nothing writes after the revert
        // A half-finished round must not become the next run's starting point.
        let wf = Workflow::open(&home(), &name).map_err(s)?;
        rinne_core::looprun::revert(&wf.dir).map_err(s)?;
    }
    Ok(())
}

/// The user's login-shell PATH (Finder-launched apps get a bare one).
pub fn login_path() -> Option<String> {
    let out = std::process::Command::new("/bin/zsh").args(["-ilc", "printf %s \"$PATH\""]).output().ok()?;
    let p = String::from_utf8_lossy(&out.stdout).lines().last()?.trim().to_owned();
    (!p.is_empty()).then_some(p)
}

/// Find a program the way the user's shell would: a Finder-launched app has a bare PATH.
pub fn which(prog: &str) -> Option<PathBuf> {
    let out = std::process::Command::new("/bin/zsh").args(["-ilc", &format!("command -v {prog}")]).output().ok()?;
    let p = String::from_utf8_lossy(&out.stdout).lines().last()?.trim().to_owned();
    (!p.is_empty() && p.starts_with('/')).then(|| PathBuf::from(p))
}
