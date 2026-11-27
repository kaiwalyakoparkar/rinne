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

#[tauri::command]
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
    let base: String = rinne_core::bots::slugify(&name).chars().take(34).collect();
    let sname = (1..).map(|n| format!("{base}-{n}")).find(|n| !taken.contains(n)).expect("a free name");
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
