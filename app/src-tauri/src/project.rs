//! Project folder commands (core/src/project.rs does the work): notes, plan, files, git, tasks, project menu.
//! Every file command takes a project, a root name and a relative path; the core checks them each time.

use crate::loops::home;
use crate::AppState;
use rinne_core::project::{self, Diff, Node, Notes, Recent, Repo, State, Task};
use rinne_core::workspace::Workspace;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use tauri::State as St;

fn e<E: std::fmt::Display>(x: E) -> String {
    format!("{x:#}")
}

/// A project by name. The name comes from the page, so it must be one that exists, not a path.
fn ws(slug: &str) -> Result<Workspace, String> {
    if slug.is_empty() || slug.contains('/') || slug.starts_with('.') {
        return Err(format!("There is no project named {slug:?}."));
    }
    Workspace::open(&home(), slug).map_err(e)
}

fn root(slug: &str, name: &str) -> Result<PathBuf, String> {
    project::root(&ws(slug)?, name).map_err(e)
}

fn user_home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "macOS did not say where your home folder is.".into())
}

#[derive(Serialize)]
pub struct Info {
    state: State,
    notes: Notes,
}

#[tauri::command(async)]
pub fn project_read(slug: String) -> Result<Info, String> {
    let w = ws(&slug)?;
    Ok(Info { state: project::state(&w).map_err(e)?, notes: project::read_notes(&w) })
}

/// Label, snooze and done of every project, for the projects list. A damaged file only loses its own project's marks.
#[tauri::command(async)]
pub fn project_marks() -> BTreeMap<String, State> {
    Workspace::list(&home()).into_iter().map(|w| { let s = project::state(&w).unwrap_or_default(); (w.slug, s) }).collect()
}

#[tauri::command(async)]
pub fn project_label(slug: String, label: String) -> Result<(), String> {
    project::set_label(&ws(&slug)?, &label).map_err(e)
}

/// `until` in ms; 0 = wake now.
#[tauri::command(async)]
pub fn project_snooze(slug: String, until: i64) -> Result<(), String> {
    project::change(&ws(&slug)?, |s| { s.snooze_until = until.max(0); Ok(()) }).map_err(e)
}

#[tauri::command(async)]
pub fn project_done(slug: String, done: bool) -> Result<(), String> {
    project::change(&ws(&slug)?, |s| { s.done = done; s.kept_active = !done; s.snooze_until = 0; Ok(()) }).map_err(e)
}

/// Let sessions of this project change plan, tracker, todos and memory without asking. Only ever your click.
#[tauri::command(async)]
pub fn project_free_notes(slug: String, on: bool) -> Result<(), String> {
    project::change(&ws(&slug)?, |s| { s.free_notes = on; Ok(()) }).map_err(e)
}

/// Editor link for this project's sessions (ide.rs). Only ever your click; sessions started after it get it.
#[tauri::command(async)]
pub fn project_ide(slug: String, on: bool) -> Result<(), String> {
    project::change(&ws(&slug)?, |s| { s.ide = on; Ok(()) }).map_err(e)
}

#[tauri::command(async)]
pub fn project_track(slug: String, from: String, to: String, folder: String) -> Result<(), String> {
    project::set_track(&ws(&slug)?, &from, &to, &folder).map_err(e)
}

/// Which phase of the plan a session was started for; "" = none.
#[tauri::command(async)]
pub fn project_link(slug: String, session: String, phase: String) -> Result<(), String> {
    let w = ws(&slug)?;
    if !w.registry().map_err(e)?.sessions.iter().any(|s| s.name == session) {
        return Err(format!("There is no session named {session}."));
    }
    project::change(&w, |s| { if phase.is_empty() { s.links.remove(&session); } else { s.links.insert(session, phase.chars().take(200).collect()); } Ok(()) }).map_err(e)
}

#[tauri::command(async)]
pub fn project_attach(slug: String, path: String) -> Result<(), String> {
    project::attach(&ws(&slug)?, &home(), &user_home()?, &rinne_core::workspace::clean_path(&path)).map_err(e)
}

#[tauri::command(async)]
pub fn project_unattach(slug: String, path: String) -> Result<(), String> {
    project::unattach(&ws(&slug)?, Path::new(&path)).map_err(e)
}

/// Copies a file you chose or dropped. Returns its name in added-files.
#[tauri::command(async)]
pub fn project_add_file(slug: String, path: String) -> Result<String, String> {
    project::add_file(&ws(&slug)?, &home(), &user_home()?, &rinne_core::workspace::clean_path(&path)).map_err(e)
}

#[tauri::command(async)]
pub fn project_recent(slug: String) -> Result<Vec<Recent>, String> {
    Ok(project::recent(&ws(&slug)?))
}

#[tauri::command(async)]
pub fn project_list_change(slug: String, file: String, op: String, line: Option<usize>, expect: String, value: String) -> Result<(), String> {
    project::change_list(&ws(&slug)?, &file, &op, line, &expect, &value).map_err(e)
}

#[tauri::command(async)]
pub fn project_note_save(slug: String, file: String, base: Option<String>, text: String, force: bool) -> Result<(), String> {
    project::save_note(&ws(&slug)?, &file, base.as_deref(), &text, force).map_err(e)
}

// ----------------------------------------------------------------------------------------------------- files

#[tauri::command(async)]
pub fn project_tree(slug: String, at: String, rel: String) -> Result<Vec<Node>, String> {
    project::tree(&root(&slug, &at)?, &rel).map_err(e)
}

#[tauri::command(async)]
pub fn project_find(slug: String, at: String, q: String) -> Result<Vec<String>, String> {
    Ok(project::find(&root(&slug, &at)?, &q))
}

#[derive(Serialize)]
pub struct Opened {
    #[serde(flatten)]
    preview: serde_json::Value,
    /// When it was last changed (ms): the page asks again to see whether it changed on disk.
    at_ms: i64,
    size: u64,
    /// Its whole text is here, so it can be edited and saved.
    editable: bool,
}

#[tauri::command(async)]
pub fn project_open(slug: String, at: String, rel: String) -> Result<Opened, String> {
    let r = root(&slug, &at)?;
    let (p, mut f) = project::open(&r, &rel).map_err(e)?;
    let m = f.metadata().map_err(e)?;
    let ext = p.extension().map(|x| x.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if project::QUICKLOOK.contains(&ext.as_str()) {
        return Ok(Opened { preview: quicklook(&mut f, &ext), at_ms: ms(&m), size: m.len(), editable: false });
    }
    let mut preview = crate::insight::preview_open(&p, f)?;
    let mut editable = false;
    // Text (and SVG, which is also text): all of it, up to 1 MB.
    if preview.kind == "text" {
        match project::read_text(&r, &rel) {
            Ok(t) => { preview.data = t; preview.note.clear(); editable = true; }
            Err(x) => preview.note = format!("{} {}", preview.note, e(x)).trim().to_owned(),
        }
    }
    Ok(Opened { preview: serde_json::to_value(preview).map_err(e)?, at_ms: ms(&m), size: m.len(), editable })
}

/// Office, iWork and HEIC: a picture of the first page by macOS Quick Look, or a plain note why there is none.
fn quicklook(f: &mut std::fs::File, ext: &str) -> serde_json::Value {
    match project::quicklook(f, ext) {
        Ok(png) => serde_json::json!({"kind": "image", "mime": "image/png", "data": base64::Engine::encode(&base64::engine::general_purpose::STANDARD, png),
            "note": "A picture of the first page, made by macOS Quick Look. Open the file in its app for the rest."}),
        Err(x) => serde_json::json!({"kind": "none", "mime": "", "data": "", "note": e(x)}),
    }
}

fn ms(m: &std::fs::Metadata) -> i64 {
    m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64)
}

/// When a file was last changed; None = it is gone.
#[tauri::command(async)]
pub fn project_stat(slug: String, at: String, rel: String) -> Result<Option<i64>, String> {
    let r = root(&slug, &at)?;
    Ok(project::open(&r, &rel).ok().and_then(|(_, f)| f.metadata().ok()).map(|m| ms(&m)))
}

#[tauri::command(async)]
pub fn project_save(slug: String, at: String, rel: String, base: Option<String>, text: String, force: bool) -> Result<(), String> {
    project::save(&root(&slug, &at)?, &rel, base.as_deref(), &text, force).map_err(e)
}

#[tauri::command(async)]
pub fn project_new_folder(slug: String, at: String, rel: String) -> Result<(), String> {
    project::new_folder(&root(&slug, &at)?, &rel).map_err(e)
}

#[tauri::command(async)]
pub fn project_rename(slug: String, at: String, from: String, to: String) -> Result<(), String> {
    project::rename(&root(&slug, &at)?, &from, &to).map_err(e)
}

#[tauri::command(async)]
pub fn project_trash(slug: String, at: String, rel: String) -> Result<(), String> {
    to_trash(&project::trash_path(&root(&slug, &at)?, &rel).map_err(e)?)
}

/// macOS's own Trash, so Put Back works. Never deletes.
pub(crate) fn to_trash(p: &Path) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy()));
    NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&url, None).map_err(|x| format!("macOS could not move it to the Trash: {}", x.localizedDescription()))
}

#[tauri::command(async)]
pub fn project_diff(slug: String, at: String, rel: String) -> Result<Diff, String> {
    project::diff(&ws(&slug)?, &at, &rel).map_err(e)
}

/// Show a root, or one thing in it, in Finder. Nothing is opened or run.
#[tauri::command(async)]
pub fn project_finder(slug: String, at: String, rel: String) -> Result<(), String> {
    let r = root(&slug, &at)?;
    let p = if rel.is_empty() { r } else { project::trash_path(&r, &rel).map_err(e)? };
    match std::process::Command::new("/usr/bin/open").args(["-R", "--"]).arg(p).status() {
        Ok(s) if s.success() => Ok(()),
        _ => Err("Finder did not open.".into()),
    }
}

#[derive(Serialize)]
pub struct Place {
    slug: String,
    at: String,
    rel: String,
}

/// The file behind a path printed in a session's terminal (`<project>--<session>`).
#[tauri::command(async)]
pub fn project_locate(term: String, text: String) -> Result<Place, String> {
    let (w, name) = session_of(&term)?;
    let (at, rel) = project::locate(&w, &name, &text).map_err(e)?;
    Ok(Place { slug: w.slug, at, rel })
}

#[tauri::command(async)]
pub fn template_list() -> Vec<project::Template> {
    project::templates(&home())
}

/// The project's notes as a new template. Returns the notes it holds.
#[tauri::command(async)]
pub fn template_save(slug: String, name: String) -> Result<Vec<String>, String> {
    project::save_template(&home(), &ws(&slug)?, &name).map_err(e)
}

/// Give a project the template's notes it does not have yet. Returns the ones written.
#[tauri::command(async)]
pub fn template_apply(slug: String, name: String) -> Result<Vec<String>, String> {
    project::apply_template(&home(), &ws(&slug)?, &name).map_err(e)
}

/// To macOS's Trash, so Put Back works.
#[tauri::command(async)]
pub fn template_trash(name: String) -> Result<(), String> {
    to_trash(&project::template_path(&home(), &name).map_err(e)?)
}

/// The project and session behind a session's terminal (`<project>--<session>`).
fn session_of(term: &str) -> Result<(Workspace, String), String> {
    // A project's name may have "--" in it, so find the one that really has this session.
    for w in Workspace::list(&home()) {
        let Some(name) = term.strip_prefix(&format!("{}--", w.slug)) else { continue };
        if w.registry().is_ok_and(|r| r.sessions.iter().any(|s| s.name == name)) {
            let name = name.to_owned();
            return Ok((w, name));
        }
    }
    Err("That session does not belong to a project.".into())
}

#[derive(Serialize)]
pub struct Change {
    at: String,
    rel: String,
    /// Unified diff of the file now against what the call would leave.
    patch: String,
    new_file: bool,
}

/// An Edit, MultiEdit or Write call waiting for approval, as a diff: the file as it is now in the session's project
/// (copy, repo, notes or an attached folder, by real place) against what the call would make of it. Reads only.
#[tauri::command(async)]
pub fn change_diff(term: String, tool: String, input: serde_json::Value) -> Result<Change, String> {
    let (w, session) = session_of(&term)?;
    let path = input["file_path"].as_str().ok_or("The call names no file.")?;
    let (at, rel, old) = project::place(&w, &session, path).map_err(e)?;
    let new = project::proposed(&tool, &input, old.as_deref()).map_err(e)?;
    Ok(Change { patch: crate::ide::patch(old.as_deref().unwrap_or(""), &new, &rel)?, new_file: old.is_none(), at, rel })
}

fn project_session(term: &str) -> Result<Workspace, String> {
    let (w, session) = session_of(term)?;
    if rinne_core::insight::is_bot(&home(), &w.slug, &session) {
        return Err("This is a bot's session. Attach files on the Bots page.".into());
    }
    Ok(w)
}

fn added_path(w: &Workspace, added: &str) -> Result<String, String> {
    Ok(project::notes_dir(w).canonicalize().map_err(e)?.join("added-files").join(added).to_string_lossy().into_owned())
}

/// A picture pasted (`name` + base64 `data`) on a session: copied into the project's added-files. Returns the copy's
/// full path, which the page types into the prompt (and never sends by itself).
#[tauri::command(async)]
pub fn session_add_file(term: String, name: Option<String>, data: String) -> Result<String, String> {
    let w = project_session(&term)?;
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, data.as_bytes()).map_err(|_| "The pasted picture could not be read.".to_string())?;
    added_path(&w, &project::add_bytes(&w, name.as_deref().unwrap_or("pasted.png"), &bytes).map_err(e)?)
}

/// The files of drop `id` (drop.rs: from macOS's drop event, never from the page) on a session: copied into the
/// project's added-files, at most 20. Returns the copies' full paths; a file that could not be added fails the call
/// only when none could.
#[tauri::command(async)]
pub fn session_add_dropped(term: String, id: u64) -> Result<Vec<String>, String> {
    let w = project_session(&term)?;
    let (mut out, mut bad) = (vec![], vec![]);
    for p in crate::drop::take(id, &format!("session {term}")).iter().take(20) {
        match project::add_file(&w, &home(), &user_home()?, p).map_err(e).and_then(|a| added_path(&w, &a)) {
            Ok(x) => out.push(x),
            Err(x) => bad.push(x),
        }
    }
    crate::drop::log(&format!("attached {} to session {term}, {} refused", out.len(), bad.len()));
    if out.is_empty() && !bad.is_empty() {
        return Err(bad.join(" "));
    }
    Ok(out)
}

#[tauri::command(async)]
pub fn project_git(slug: String, full: bool) -> Result<Vec<Repo>, String> {
    project::repos(&ws(&slug)?, full).map_err(e)
}

// ----------------------------------------------------------------------------------------------------- tasks

#[derive(Serialize)]
pub struct TaskInfo {
    #[serde(flatten)]
    task: Task,
    terminal: String,
    /// hc state: live | finished; None = not run yet.
    state: Option<String>,
    exit_code: Option<i64>,
}

#[tauri::command]
pub async fn task_list(slug: String, st: St<'_, AppState>) -> Result<Vec<TaskInfo>, String> {
    let tasks = project::tasks(&ws(&slug)?, &user_home()?).map_err(e)?;
    if tasks.is_empty() {
        return Ok(vec![]);
    }
    let hc = st.client().await?;
    let list = match hc.call("terminal.list", serde_json::json!({"all": true})).await { Ok(v) => v, Err(x) => return Err(st.fail(x).await) };
    Ok(tasks.into_iter().map(|task| {
        let terminal = project::task_terminal(&slug, &task.label);
        let t = list["terminals"].as_array().into_iter().flatten().find(|t| t["name"] == terminal.as_str());
        TaskInfo { state: t.and_then(|t| t["state"].as_str()).map(str::to_owned), exit_code: t.and_then(|t| t["exit_code"].as_i64()), terminal, task }
    }).collect())
}

/// Some(text) = not started: show this exact text and call again with it as `accepted`. None = started.
/// Only ever called from your click; nothing in Rinne runs a task by itself.
#[tauri::command]
pub async fn task_run(slug: String, label: String, accepted: Option<String>, st: St<'_, AppState>) -> Result<Option<String>, String> {
    let w = ws(&slug)?;
    let t = project::tasks(&w, &user_home()?).map_err(e)?.into_iter().find(|t| t.label == label).ok_or_else(|| format!("There is no task named {label} in .vscode/tasks.json any more."))?;
    if !t.problem.is_empty() {
        return Err(t.problem);
    }
    if !project::accept_task(&w, &t, accepted.as_deref()).map_err(e)? {
        return Ok(Some(t.text()));
    }
    let name = project::task_terminal(&slug, &label);
    let hc = st.client().await?;
    let _ = hc.kill(&name).await; // the last run
    let labels = HashMap::from([("app".to_string(), "rinne".to_string()), ("task".to_string(), "1".to_string())]);
    let env: HashMap<String, String> = t.env.clone().into_iter().collect();
    // The same login shell as sessions, so the same programs are found. The line is the text you accepted.
    match hc.run(&name, &["/bin/zsh".into(), "-ilc".into(), t.line.clone()], Path::new(&t.cwd), &labels, &env).await {
        Ok(_) => Ok(None),
        Err(x) => Err(st.fail(x).await),
    }
}

/// A task's terminal, only if `label` is a task of this project.
fn task_term(slug: &str, label: &str) -> Result<String, String> {
    ws(slug)?;
    Ok(project::task_terminal(slug, label))
}

/// Ends it; its output and exit code stay.
#[tauri::command]
pub async fn task_stop(slug: String, label: String, st: St<'_, AppState>) -> Result<(), String> {
    let t = task_term(&slug, &label)?;
    match st.client().await?.call("terminal.kill", serde_json::json!({"terminal": t})).await {
        Ok(_) => Ok(()),
        Err(x) => Err(st.fail(x).await),
    }
}

#[tauri::command]
pub async fn task_output(slug: String, label: String, st: St<'_, AppState>) -> Result<String, String> {
    let t = task_term(&slug, &label)?;
    match st.client().await?.call("terminal.read", serde_json::json!({"terminal": t, "lines": 2000})).await {
        Ok(v) => Ok(v["text"].as_str().unwrap_or("").trim_end().to_owned()),
        Err(x) => Err(st.fail(x).await),
    }
}

/// Remove a project from Rinne. Its notes go to the Trash (workspace_detach does that).
#[tauri::command]
pub async fn project_remove(slug: String, st: St<'_, AppState>) -> Result<(), String> {
    ws(&slug)?;
    crate::sessions::workspace_detach(slug, st).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_project_name_is_never_a_path() {
        for bad in ["", "..", "../x", "a/b", ".hidden", "/etc"] {
            assert!(ws(bad).is_err(), "{bad}");
        }
    }
}
