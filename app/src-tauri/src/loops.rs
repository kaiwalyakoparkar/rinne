//! Workflow + loop commands (M2). Files live under ~/Rinne (RINNE_HOME overrides); the vault key is
//! ~/Rinne/.vault-key (owner-only; agents are denied reading it). Rinne does not use the Keychain.

use rinne_core::looprun::{run_loop, LoopConfig, LoopEvent};
use rinne_core::vault::VaultKey;
use rinne_core::workflow::{commit, CaseRow, Workflow};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Emitter, State};

#[derive(Default)]
pub struct Loops {
    running: Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>,
    /// A loop waiting for the user to test or veto a proposal.
    reviews: std::sync::Arc<Mutex<HashMap<String, tokio::sync::oneshot::Sender<bool>>>>,
}

pub fn home() -> PathBuf {
    std::env::var_os("RINNE_HOME").map(PathBuf::from).unwrap_or_else(|| dirs::home_dir().expect("home dir").join("Rinne"))
}

pub fn vault_key() -> Result<VaultKey, String> {
    rinne_core::vault::load_or_create_key(&home().join(".vault-key")).map_err(|e| format!("{e:#}"))
}

fn s<E: std::fmt::Display>(e: E) -> String {
    format!("{e:#}")
}

#[derive(Serialize)]
pub struct WorkflowInfo {
    name: String,
    /// The name as typed at setup ("Tag issues"); `name` is the folder (slug) every command takes.
    title: String,
    cases: usize,
    has_cases: bool,
    running: bool,
    summary: Option<Value>,
}

#[derive(Serialize)]
pub struct WorkflowFiles {
    has_cases: bool,
    /// The job's own loop settings (from its Harness practice), so Details starts from them, not from defaults.
    settings: Option<LoopSettings>,
    workflow: String,
    instructions: String,
    failures: String,
    journal: String,
    proposals: String,
    summary: Option<Value>,
    baseline: Option<Value>,
    rounds: Vec<Value>,
}

#[derive(Serialize, Deserialize)]
pub struct LoopSettings {
    pub rounds: usize,
    pub repeats: usize,
    pub parallel: usize,
    pub model: String,
    pub tuner_model: String,
    /// Ask before testing each proposal (veto possible).
    #[serde(default)]
    pub review: bool,
}

impl Loops {
    pub fn is_running(&self, name: &str) -> bool {
        self.running.lock().unwrap().get(name).is_some_and(|h| !h.inner().is_finished())
    }
}

fn read_json(p: PathBuf) -> Option<Value> {
    fs::read(p).ok().and_then(|b| serde_json::from_slice(&b).ok())
}

#[tauri::command(async)]
pub fn workflow_list(loops: State<'_, Loops>) -> Result<Vec<WorkflowInfo>, String> {
    let dir = home().join("workflows");
    let mut out = Vec::new();
    for e in fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(wf) = Workflow::open(&home(), &name) else { continue };
        out.push(WorkflowInfo {
            title: rinne_core::harness::title(&wf),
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
    let p = rinne_core::workspace::clean_path(cases_path);
    let text = fs::read_to_string(&p).map_err(|e| format!("Cannot read {}: {e}", p.display()))?;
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

#[tauri::command(async)]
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
        settings: crate::harness::practice_settings(&rinne_core::harness::meta(&wf)),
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
#[tauri::command(async)]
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
pub fn loop_start(name: String, settings: LoopSettings, loops: State<'_, Loops>, app: tauri::AppHandle) -> Result<(), String> {
    start(&app, &loops, name, settings)
}

/// The Claude and Python a loop uses, found on the user's login PATH.
pub fn base_config() -> Result<LoopConfig, String> {
    Ok(LoopConfig {
        claude: which("claude").ok_or("Claude Code (`claude`) is not on your PATH. Install it, then try again.")?,
        python: which("python3").ok_or("Python 3.10+ (`python3`) is needed for score code.")?,
        // A Finder-launched app has a bare PATH; an npm-installed claude needs node on it.
        worker_env: login_path().into_iter().map(|p| ("PATH".to_string(), p)).collect(),
        tuner_env: login_path().into_iter().map(|p| ("PATH".to_string(), p)).collect(),
        ..LoopConfig::default()
    })
}

/// Start a loop. Every loop, whoever started it (Details, a Harness practice, an Undo's re-check), sends its events
/// to every window as `loop-event` {name, event} (the shared live state: Details, the rail, Inbox, Dock count) and,
/// as plain story lines, to the Harness page (`harness-story`, saved in runs/story.jsonl).
pub fn start(app: &tauri::AppHandle, loops: &Loops, name: String, settings: LoopSettings) -> Result<(), String> {
    let wf = Workflow::open(&home(), &name).map_err(s)?;
    if !wf.has_cases() {
        return Err(format!("{name} has no labelled cases yet. Add them in Set up before running the loop."));
    }
    let key = vault_key()?;
    let mut running = loops.running.lock().unwrap();
    if running.get(&name).is_some_and(|h| !h.inner().is_finished()) {
        return Err(format!("{name} is already running"));
    }
    let base = base_config()?;
    let cfg = LoopConfig {
        rounds: settings.rounds,
        repeats: settings.repeats.max(1),
        parallel: settings.parallel.max(1),
        model: settings.model,
        tuner_model: settings.tuner_model,
        review: settings.review.then(|| {
            let (reviews, name) = (std::sync::Arc::clone(&loops.reviews), name.clone());
            let f: rinne_core::looprun::Review = std::sync::Arc::new(move |_p| {
                let (tx, rx) = tokio::sync::oneshot::channel();
                reviews.lock().unwrap().insert(name.clone(), tx);
                Box::pin(async move { rx.await.unwrap_or(false) })
            });
            f
        }),
        ..base
    };
    let story = std::sync::Mutex::new(crate::harness::story_for(&wf, &key));
    let (sw, app, n) = (Workflow::open(&home(), &name).map_err(s)?, app.clone(), name.clone());
    let h = tauri::async_runtime::spawn(async move {
        let tell = move |ev: LoopEvent| {
            crate::harness::tell(&app, &sw, &n, &mut story.lock().unwrap(), &ev);
            let _ = app.emit("loop-event", serde_json::json!({"name": n, "event": ev}));
        };
        let tell = std::sync::Arc::new(tell);
        let t2 = std::sync::Arc::clone(&tell);
        if let Err(e) = run_loop(&wf, &key, &cfg, move |ev| t2(ev)).await {
            tell(LoopEvent::Phase { round: 0, phase: format!("error: {e:#}") });
        }
    });
    running.insert(name, h);
    Ok(())
}

#[tauri::command]
pub async fn loop_stop(name: String, loops: State<'_, Loops>, app: tauri::AppHandle) -> Result<(), String> {
    let h = loops.running.lock().unwrap().remove(&name);
    if let Some(h) = h {
        let was_running = !h.inner().is_finished();
        h.abort(); // child `claude` processes are killed on drop
        let _ = h.await; // wait until it really stopped, so nothing writes after the revert
        // A half-finished round must not become the next run's starting point.
        let wf = Workflow::open(&home(), &name).map_err(s)?;
        rinne_core::looprun::revert(&wf.dir).map_err(s)?;
        // A review the loop was waiting on is gone with it.
        loops.reviews.lock().unwrap().remove(&name);
        if was_running {
            crate::harness::tell_line(&app, &wf, &name, "stopped", "stopped", serde_json::json!({}));
            let _ = app.emit("loop-event", serde_json::json!({"name": name, "event": {"type": "Stopped"}}));
        }
    }
    Ok(())
}

/// Answer a proposal the loop is waiting on: test it (true) or veto it (false).
#[tauri::command]
pub fn loop_review(name: String, test: bool, loops: State<'_, Loops>) -> Result<(), String> {
    let tx = loops.reviews.lock().unwrap().remove(&name).ok_or("Nothing is waiting for your review.")?;
    tx.send(test).map_err(|_| "The loop stopped waiting.".to_string())
}

pub fn not_running(name: &str, loops: &Loops) -> Result<(), String> {
    if loops.running.lock().unwrap().get(name).is_some_and(|h| !h.inner().is_finished()) {
        return Err(format!("{name} is running. Stop the loop first."));
    }
    Ok(())
}

#[derive(Serialize)]
pub struct LabelRow {
    id: String,
    input: String,
    label: Value,
}

#[derive(Serialize)]
pub struct Labels {
    training: Vec<LabelRow>,
    holdout_count: usize,
    holdout_used: bool,
}

/// Training labels for the Labels tab. The app holds the vault key; the agents never see these.
#[tauri::command(async)]
pub fn workflow_labels(name: String) -> Result<Labels, String> {
    let wf = Workflow::open(&home(), &name).map_err(s)?;
    let key = vault_key()?;
    let labels = wf.labels(&key).map_err(s)?;
    let training = wf.cases().map_err(s)?.into_iter().filter_map(|c| labels.get(&c.id).map(|l| LabelRow { id: c.id, input: c.input, label: l.clone() })).collect();
    Ok(Labels { training, holdout_count: wf.holdout(&key).map_err(s)?.len(), holdout_used: wf.vault.join("holdout.used").exists() })
}

#[tauri::command(async)]
pub fn workflow_set_label(name: String, id: String, label: Value, loops: State<'_, Loops>) -> Result<(), String> {
    not_running(&name, &loops)?;
    Workflow::open(&home(), &name).map_err(s)?.set_label(&vault_key()?, &id, label).map_err(s)
}

#[tauri::command(async)]
pub fn workflow_add_training(name: String, cases_path: String, loops: State<'_, Loops>) -> Result<usize, String> {
    not_running(&name, &loops)?;
    let rows = read_rows(&cases_path)?;
    Workflow::open(&home(), &name).map_err(s)?.add_training(&vault_key()?, &rows).map_err(s)?;
    Ok(rows.len())
}

#[tauri::command(async)]
pub fn workflow_score_code(name: String) -> Result<String, String> {
    Workflow::open(&home(), &name).map_err(s)?.score_code(&vault_key()?).map_err(s)
}

#[tauri::command(async)]
pub fn workflow_set_score_code(name: String, code: String, loops: State<'_, Loops>) -> Result<(), String> {
    not_running(&name, &loops)?;
    let wf = Workflow::open(&home(), &name).map_err(s)?;
    let key = vault_key()?;
    // Your own code replaces a chosen check (Harness), so the page and the loop agree on what grades.
    rinne_core::harness::save_check(&wf, &key, &rinne_core::harness::Check { code: Some(code), ..rinne_core::harness::Check::new(rinne_core::harness::CheckKind::Python) }).map_err(s)
}

#[tauri::command(async)]
pub fn workflow_versions(name: String) -> Result<Vec<rinne_core::workflow::Version>, String> {
    Workflow::open(&home(), &name).map_err(s)?.versions().map_err(s)
}

#[tauri::command(async)]
pub fn workflow_use_version(name: String, version: String, loops: State<'_, Loops>) -> Result<(), String> {
    not_running(&name, &loops)?;
    Workflow::open(&home(), &name).map_err(s)?.use_version(&version).map_err(s)
}

#[derive(Serialize)]
pub struct Overview {
    /// failed check name -> (workflows it failed in, runs it failed in the latest scores)
    patterns: Vec<(String, Vec<String>, usize)>,
    /// (workflow, round, verdict, reason), newest first
    latest: Vec<(String, usize, String, String)>,
}

/// Across all workflows: failed checks that recur (plain counting, no AI) and the latest rounds.
#[tauri::command(async)]
pub fn harness_patterns() -> Overview {
    let mut checks: HashMap<String, (Vec<String>, usize)> = HashMap::new();
    let mut latest = Vec::new();
    for e in fs::read_dir(home().join("workflows")).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(wf) = Workflow::open(&home(), &name) else { continue };
        if let Some(sum) = read_json(wf.dir.join("runs/summary.json")) {
            for r in sum["rounds"].as_array().into_iter().flatten() {
                latest.push((name.clone(), r["round"].as_u64().unwrap_or(0) as usize, r["verdict"].as_str().unwrap_or("").to_owned(), r["reason"].as_str().unwrap_or("").to_owned()));
            }
        }
        let last = (1..).map(|n| wf.dir.join(format!("runs/{n}/scores.json"))).take_while(|p| p.exists()).last()
            .and_then(read_json).map(|v| v["new"].clone()).or_else(|| read_json(wf.dir.join("runs/0-baseline/scores.json")));
        for runs in last.as_ref().and_then(|v| v.as_object()).into_iter().flat_map(|o| o.values()) {
            for run in runs.as_array().into_iter().flatten() {
                for f in run["failed"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
                    let e = checks.entry(f.to_owned()).or_default();
                    if !e.0.contains(&name) { e.0.push(name.clone()); }
                    e.1 += 1;
                }
            }
        }
    }
    let mut patterns: Vec<_> = checks.into_iter().map(|(k, (w, n))| (k, w, n)).collect();
    patterns.sort_by(|a, b| b.2.cmp(&a.2));
    latest.reverse();
    latest.truncate(6);
    Overview { patterns, latest }
}

/// The user's login-shell PATH (Finder-launched apps get a bare one).
/// Read once per app run: an interactive login shell is slow (it runs the user's .zshrc).
pub fn login_path() -> Option<String> {
    static PATH: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    PATH.get_or_init(|| {
        let out = std::process::Command::new("/bin/zsh").args(["-ilc", "printf '\\n%s' \"$PATH\""]).output().ok()?;
        let p = String::from_utf8_lossy(&out.stdout).lines().last()?.trim().to_owned();
        (!p.is_empty()).then_some(p)
    })
    .clone()
}

/// Find a program the way the user's shell would: on their login PATH (a Finder-launched app has a bare one).
pub fn which(prog: &str) -> Option<PathBuf> {
    let path = login_path().or_else(|| std::env::var("PATH").ok())?;
    path.split(':').map(|d| PathBuf::from(d).join(prog)).find(|p| {
        use std::os::unix::fs::PermissionsExt;
        p.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    })
}
