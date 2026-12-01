//! Discards old runs of schedules and flow steps ("Keep the last N finished runs"). The choice is rinne_core::keep's.

use crate::loops::home;
use crate::schedule::terminal_state;
use crate::sessions::{discard, terminal_name, terminals};
use crate::AppState;
use rinne_core::keep::{finished, older, said, why_keep, MadeBy, Past};
use rinne_core::schedule::{last_reply, Store, Target};
use rinne_core::workspace::{SessionRec, Workspace};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
pub struct KeptRun {
    name: String,
    terminal: String,
    why: String,
}

/// Maker -> older runs that stay although they are past the limit, as of the last look.
#[derive(Default)]
pub struct Kept(Mutex<HashMap<String, Vec<KeptRun>>>);

impl Kept {
    /// Of a maker, or of all whose name starts with it and a colon (a flow's steps).
    pub fn of(&self, by: &str) -> Vec<KeptRun> {
        let sub = format!("{by}:");
        self.0.lock().unwrap().iter().filter(|(k, _)| *k == by || k.starts_with(&sub)).flat_map(|(_, v)| v.clone()).collect()
    }
}

const FILE: &str = "made-by.json";

/// Note who made a session. Without the note it is never discarded by itself, so a failure only keeps more.
pub fn note(dir: &Path, by: &str, prompt: &str) {
    let made = MadeBy { by: by.into(), prompt: prompt.into() };
    if let Err(x) = serde_json::to_vec(&made).map_err(anyhow::Error::from).and_then(|b| Store::at(dir.to_path_buf()).write(FILE, &b)) {
        eprintln!("rinne: {}: {x:#}", dir.display());
    }
}

fn made_by(dir: &Path) -> Option<MadeBy> {
    serde_json::from_slice(&std::fs::read(dir.join(FILE)).ok()?).ok()
}

/// (maker, project, how many to keep) of everything with a limit.
fn makers() -> Vec<(String, String, u32)> {
    let mut out = vec![];
    for r in Store::new(&home()).load().unwrap_or_default() {
        if let Target::Project { slug, .. } = &r.s.target {
            out.push((format!("schedule:{}", r.s.id), slug.clone(), r.s.keep));
        }
    }
    for f in rinne_core::flow::Flows::new(&home()).load().unwrap_or_default() {
        for s in &f.steps {
            if let rinne_core::flow::Action::Session { slug, keep, .. } = &s.action {
                out.push((flow_step(&f.id, &s.name), slug.clone(), *keep));
            }
        }
    }
    out
}

pub fn flow_step(flow: &str, step: &str) -> String {
    format!("flow:{flow}:{step}")
}

/// Everything a person said in this copy's conversations; None if one can't be read.
fn all_said(user_home: &Path, copy: &Path) -> Option<Vec<String>> {
    let mut out = vec![];
    for f in std::fs::read_dir(rinne_core::draft::project_dir(user_home, copy)).ok()? {
        let p = f.ok()?.path();
        if p.extension().is_some_and(|x| x == "jsonl") {
            out.extend(said(&std::fs::read_to_string(p).ok()?));
        }
    }
    Some(out)
}

fn look(ws: &Workspace, r: &SessionRec, made: &MadeBy, open: bool, user_home: &Path) -> Past {
    let copy = ws.session(&r.name).copy;
    Past {
        status: r.status.clone(),
        star: r.star,
        archived: r.archived,
        renamed: !r.title.is_empty(),
        mark: r.mark.clone(),
        open,
        changes: ws.changes(&r.name).ok().map(|c| c.len()),
        ahead: ws.ahead(&r.name).ok(),
        ignored: ws.ignored(&r.name).ok().map(|f| f.len()),
        said: all_said(user_home, &copy),
        prompt: made.prompt.clone(),
        last_reply: rinne_core::draft::latest_transcript(user_home, &copy).and_then(|p| std::fs::read_to_string(p).ok()).and_then(|t| last_reply(&t)),
    }
}

/// One pass over every maker. Called from the schedule timer, so only in the Rinne that owns this data folder.
pub async fn tidy(app: &AppHandle) {
    let Some(user_home) = dirs::home_dir() else { return };
    let mut kept: HashMap<String, Vec<KeptRun>> = HashMap::new();
    for (by, slug, keep) in makers().into_iter().filter(|m| m.2 > 0) {
        let Ok(ws) = Workspace::open(&home(), &slug) else { continue };
        let Ok(recs) = ws.active() else { continue };
        let mine: Vec<(SessionRec, MadeBy)> = recs.into_iter().filter_map(|r| made_by(&ws.session(&r.name).dir).filter(|m| m.by == by).map(|m| (r, m))).collect();
        if mine.len() <= keep as usize {
            continue;
        }
        let st = app.state::<AppState>();
        let Ok(terms) = terminals(&st).await else { return }; // unknown states: touch nothing
        let now = rinne_core::schedule::now() * 1000;
        let is_over = |name: &str, terms: &HashMap<String, (String, Option<String>)>| {
            let term = terminal_name(&slug, name);
            let (s, a) = terminal_state(terms, &term);
            let quiet = rinne_core::draft::last_activity_ms(&user_home, &ws.session(name).copy).map(|t| now - t as i64);
            !waits(app, &term) && finished(s.as_deref(), a.as_deref(), quiet)
        };
        let over = mine.iter().filter(|(r, _)| is_over(&r.name, &terms)).map(|(r, _)| (r.name.clone(), r.created_ms)).collect();
        for name in older(over, keep) {
            let term = terminal_name(&slug, &name);
            let Some((r, made)) = mine.iter().find(|(r, _)| r.name == name).cloned() else { continue };
            let open = st.attached_keys().iter().any(|k| k.ends_with(&format!("|{term}")));
            let (w, uh) = (ws.clone(), user_home.clone());
            let Ok(past) = tauri::async_runtime::spawn_blocking(move || look(&w, &r, &made, open, &uh)).await else { continue };
            if let Some(why) = why_keep(&past) {
                kept.entry(by.clone()).or_default().push(KeptRun { name, terminal: term, why: why.into() });
                continue;
            }
            // Looking took a moment: is it still over, and still as it was?
            let Ok(now_terms) = terminals(&st).await else { return };
            let same = ws.record(&name).is_ok_and(|r| r.status == "active" && !r.star && !r.archived && r.mark == past.mark);
            if !is_over(&name, &now_terms) || !same || st.attached_keys().iter().any(|k| k.ends_with(&format!("|{term}"))) {
                continue;
            }
            let who = if by.starts_with("flow:") { "Flow" } else { "Schedule" };
            if let Err(x) = discard(&st, &slug, &name, who, "An older finished run with no work in it.").await {
                kept.entry(by.clone()).or_default().push(KeptRun { name, terminal: term, why: x });
            }
        }
    }
    *app.state::<Kept>().0.lock().unwrap() = kept;
}

/// A call of it waits for your approval.
fn waits(app: &AppHandle, term: &str) -> bool {
    crate::gate::gate_list(app.state()).iter().any(|p| p.session() == term)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_real_copy_is_judged_by_its_git_state_and_its_conversation() {
        let root = std::env::temp_dir().join(format!("rinne-keep-{}", rinne_core::schedule::random_hex(6)));
        let (repo, user) = (root.join("repo"), root.join("me"));
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&user).unwrap();
        let git = |d: &Path, a: &[&str]| rinne_core::workflow::git(d, &[&["-c", "user.name=t", "-c", "user.email=t@t"], a].concat()).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("a.txt"), "a").unwrap();
        std::fs::write(repo.join(".gitignore"), "out/\n.env\n").unwrap();
        std::fs::write(repo.join(".env"), "the repo's own, not in the copy").unwrap();
        git(&repo, &["add", "-A"]);
        git(&repo, &["commit", "-q", "-m", "start"]);
        let ws = Workspace::open_or_create(&root.join("home"), &repo).unwrap();
        let s = ws.new_session("run-1", "n").unwrap();
        assert!(made_by(&s.dir).is_none());
        note(&s.dir, "schedule:x", "Check CI.");
        let made = made_by(&s.dir).unwrap();
        assert_eq!(made.by, "schedule:x");
        let judge = || why_keep(&look(&ws, &ws.record("run-1").unwrap(), &made, false, &user));
        assert!(judge().unwrap().contains("conversation"), "no transcript: kept");
        let talks = rinne_core::draft::project_dir(&user, &s.copy);
        std::fs::create_dir_all(&talks).unwrap();
        let said = |t: &str| format!("{}\n", serde_json::json!({"type": "user", "message": {"content": t}}));
        std::fs::write(talks.join("1.jsonl"), said("Check CI.")).unwrap();
        assert_eq!(judge(), None);
        std::fs::write(talks.join("2.jsonl"), said("now fix it")).unwrap();
        assert_eq!(judge(), Some("You wrote in it."), "also in another conversation of the same copy");
        std::fs::write(talks.join("2.jsonl"), "").unwrap();
        std::fs::write(s.copy.join("new.txt"), "x").unwrap();
        assert_eq!(judge(), Some("It has changes."));
        git(&s.copy, &["add", "-A"]);
        git(&s.copy, &["commit", "-q", "-m", "work"]);
        assert!(judge().is_some(), "committed work is not merged");
        git(&s.copy, &["reset", "-q", "--hard", "main"]);
        assert_eq!(judge(), None);
        std::fs::create_dir_all(s.copy.join("out")).unwrap();
        std::fs::write(s.copy.join("out/report.md"), "x").unwrap();
        assert_eq!(ws.changes("run-1").unwrap(), Vec::<String>::new(), "git status alone does not see it");
        assert_eq!(ws.ignored("run-1").unwrap(), ["out/"]);
        assert_eq!(judge(), Some("It has files that git ignores."));
        std::fs::remove_dir_all(s.copy.join("out")).unwrap();
        assert_eq!(judge(), None);
        ws.edit("run-1", |r| r.star = true).unwrap();
        assert_eq!(judge(), Some("You pinned it."));
    }
}
