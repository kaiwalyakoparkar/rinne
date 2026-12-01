//! Save a session as a workflow (W1) and run a workflow by hand (W2): a hand run is an interactive session
//! started from workflow.md with its inputs filled in (spec §7, last line).

use crate::loops::home;
use crate::sessions::{start_claude, terminal_name};
use crate::AppState;
use rinne_core::draft::{self, Draft};
use rinne_core::workflow::Workflow;
use rinne_core::workspace::Workspace;
use std::collections::HashMap;
use tauri::State;

fn e<E: std::fmt::Display>(x: E) -> String {
    format!("{x:#}")
}

/// Propose a draft from a session's transcript.
#[tauri::command(async)]
pub fn session_draft(slug: String, name: String) -> Result<Draft, String> {
    let ws = Workspace::open(&home(), &slug).map_err(e)?;
    let copy = ws.session(&name).copy;
    let user_home = dirs::home_dir().ok_or("no home folder")?;
    let path = draft::latest_transcript(&user_home, &copy).ok_or_else(|| format!("No Claude Code transcript found for {name} yet."))?;
    let text = std::fs::read_to_string(&path).map_err(e)?;
    let mut d = draft::from_transcript(&text, &copy, &user_home);
    d.name = name;
    Ok(d)
}

#[tauri::command(async)]
pub fn workflow_save_draft(draft: Draft) -> Result<String, String> {
    let name = rinne_core::bots::slugify(&draft.name);
    let md = draft::render(&draft);
    Workflow::scaffold(&home(), &name, &md, &md).map_err(e)?;
    Ok(name)
}

#[tauri::command(async)]
pub fn workflow_inputs(name: String) -> Result<Vec<String>, String> {
    let wf = Workflow::open(&home(), &name).map_err(e)?;
    Ok(draft::parse(&std::fs::read_to_string(wf.dir.join("workflow.md")).map_err(e)?).inputs)
}

/// Start a hand run of a workflow in `slug`'s repo. Returns the terminal to open.
#[tauri::command]
pub async fn workflow_run(name: String, slug: String, values: Vec<(String, String)>, st: State<'_, AppState>) -> Result<String, String> {
    let wf = Workflow::open(&home(), &name).map_err(e)?;
    let doc = draft::parse(&std::fs::read_to_string(wf.dir.join("workflow.md")).map_err(e)?);
    if let Some(missing) = doc.inputs.iter().find(|i| !values.iter().any(|(k, v)| k == *i && !v.trim().is_empty())) {
        return Err(format!("Fill in {missing}."));
    }
    let prompt = draft::fill(&doc, &values);
    let ws = Workspace::open(&home(), &slug).map_err(e)?;
    let taken: Vec<String> = ws.registry().map_err(e)?.sessions.into_iter().map(|s| s.name).collect();
    let sname = rinne_core::schedule::run_name(&slug, &name, &taken); // fits the terminal engine, never like a bot's
    rinne_core::bots::check_session_name(&home(), &slug, &sname).map_err(e)?;
    let task = format!("{name}: {}", values.iter().map(|(_, v)| v.as_str()).collect::<Vec<_>>().join(", "));
    let s = ws.new_session(&sname, &task).map_err(e)?;
    let term = terminal_name(&slug, &sname);
    let env = HashMap::from([
        ("RINNE_HOME".to_string(), home().to_string_lossy().into_owned()),
        ("RINNE_WORKSPACE".to_string(), slug.clone()),
        ("RINNE_SESSION".to_string(), sname.clone()),
        ("RINNE_SESSION_DIR".to_string(), s.copy.to_string_lossy().into_owned()),
        ("RINNE_GATE_SOCK".to_string(), home().join("gate.sock").to_string_lossy().into_owned()),
    ]);
    let labels = HashMap::from([("app".to_string(), "rinne".to_string()), ("workspace".to_string(), slug.clone()), ("session".to_string(), sname.clone()), ("workflow".to_string(), name.clone())]);
    let worker = std::fs::read_to_string(wf.dir.join("worker/CLAUDE.md")).unwrap_or_default();
    let extra = vec!["--append-system-prompt".to_string(), worker];
    start_claude(&st, &term, &s.dir, &s.copy, env, labels, &extra, Some(&prompt)).await?;
    Ok(term)
}

#[derive(serde::Serialize)]
pub struct RunProgress {
    steps: Vec<String>,
    step: usize,
    last: String,
    /// hc terminal state: live | finished | lost; activity: working | done | …
    state: Option<String>,
    activity: Option<String>,
}

/// W2: where a hand run is, from its `Step N:` markers in the CLI transcript.
#[tauri::command]
pub async fn workflow_progress(name: String, slug: String, session: String, st: State<'_, AppState>) -> Result<RunProgress, String> {
    let wf = Workflow::open(&home(), &name).map_err(e)?;
    let doc = draft::parse(&std::fs::read_to_string(wf.dir.join("workflow.md")).map_err(e)?);
    let ws = Workspace::open(&home(), &slug).map_err(e)?;
    let copy = ws.session(&session).copy;
    let user_home = dirs::home_dir().ok_or("no home folder")?;
    let p = draft::latest_transcript(&user_home, &copy).and_then(|f| std::fs::read_to_string(f).ok()).map(|t| draft::progress(&t)).unwrap_or_default();
    let terms = crate::sessions::terminals(&st).await.unwrap_or_default();
    let t = terms.get(&terminal_name(&slug, &session));
    Ok(RunProgress { steps: draft::steps(&doc), step: p.step, last: p.last, state: t.map(|t| t.0.clone()), activity: t.and_then(|t| t.1.clone()) })
}

/// W3: your review of a hand run. "Not right" notes become tagged failures (F n) the loop and tuner use.
#[tauri::command(async)]
pub fn workflow_feedback(name: String, good: bool, note: String, run: String) -> Result<String, String> {
    let wf = Workflow::open(&home(), &name).map_err(e)?;
    let line = serde_json::json!({"run": run, "good": good, "note": note, "at_ms": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis()}).to_string();
    use std::io::Write;
    std::fs::OpenOptions::new().create(true).append(true).open(wf.dir.join("reviews.jsonl")).and_then(|mut f| writeln!(f, "{line}")).map_err(e)?;
    if good || note.trim().is_empty() {
        return Ok(if good { "Saved as “Looks good”.".into() } else { "Saved.".into() });
    }
    let path = wf.dir.join("failures.md");
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let next = text.match_indices("(F").filter_map(|(i, _)| text[i + 2..].split(')').next()?.parse::<u32>().ok()).max().unwrap_or(0) + 1;
    std::fs::write(&path, format!("{}\n- (F{next}) {} — from run {run}\n", text.trim_end(), note.trim().replace('\n', " "))).map_err(e)?;
    rinne_core::workflow::commit(&wf.dir, &format!("failure F{next} from review")).map_err(e)?;
    Ok(format!("Logged as F{next} in failures.md. The tuner reads it next round."))
}
