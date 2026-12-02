//! GitHub watches of schedules (rinne_core::github): off by default, one per schedule. Every minute, each watch that is
//! due asks the user's `gh` for the repo's newest issues, pull requests and review comments, in read-only GET calls
//! with arguments (no shell). New items start the schedule once, their text as marked untrusted data, like a webhook's.

use crate::schedule::{e, Schedules};
use rinne_core::github::{body, items, Watch};
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// Only in the Rinne that owns this data folder (as the schedule timer).
pub fn run(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut last: HashMap<String, Instant> = HashMap::new();
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let Ok(all) = app.state::<Schedules>().load() else { continue };
            for rec in all.into_iter().filter(|r| r.s.on) {
                let Some(w) = rec.github.clone() else { continue };
                if last.get(&rec.s.id).is_some_and(|t| t.elapsed() < Duration::from_secs(w.every as u64 * 60)) {
                    continue;
                }
                last.insert(rec.s.id.clone(), Instant::now());
                if let Err(x) = look(&app, &rec.s.id, w).await {
                    eprintln!("rinne: GitHub watch of {}: {x}", rec.s.name);
                }
            }
        }
    });
}

async fn gh(path: &str, w: &Watch) -> Result<String, String> {
    let bin = crate::loops::which("gh").ok_or("GitHub CLI (gh) is not installed.")?;
    let mut c = tokio::process::Command::new(bin);
    c.args(["api", "-X", "GET", &format!("repos/{}/{path}", w.repo), "-f", "sort=created", "-f", "direction=desc", "-f", "per_page=30"]);
    if path == "issues" {
        c.args(["-f", "state=all"]);
    }
    if let Some(p) = crate::loops::login_path() {
        c.env("PATH", p);
    }
    c.env("GH_PROMPT_DISABLED", "1").stdin(std::process::Stdio::null()).kill_on_drop(true);
    let out = tokio::time::timeout(Duration::from_secs(60), c.output()).await.map_err(|_| "gh did not answer in a minute.".to_string())?.map_err(e)?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("gh failed").to_owned());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

async fn look(app: &AppHandle, id: &str, mut w: Watch) -> Result<(), String> {
    w.validate().map_err(e)?;
    let issues = if w.issues || w.prs { gh("issues", &w).await? } else { "[]".into() };
    let comments = if w.comments { gh("pulls/comments", &w).await? } else { "[]".into() };
    let repo = w.repo.clone();
    let new = w.fresh(items(&w, &issues, &comments));
    // Saved before the run starts: a crash in between loses a run, never doubles one.
    let rec = app.state::<Schedules>().change(|all| {
        let r = all.iter_mut().find(|r| r.s.id == id).ok_or("That schedule was deleted.")?;
        match r.github.as_mut() {
            Some(g) if g.repo == repo => (g.seen, g.primed) = (w.seen.clone(), w.primed),
            _ => return Err("The watch changed meanwhile.".into()),
        }
        Ok(r.clone())
    })?;
    if !new.is_empty() {
        crate::schedule::fire(app, &rec, "github", Some(&body(&repo, &new))).await;
    }
    Ok(())
}

/// Turn a schedule's GitHub watch on (or change it) or off (None). A new repo starts afresh.
#[tauri::command(async)]
pub fn schedule_github(id: String, watch: Option<Watch>, app: AppHandle) -> Result<(), String> {
    if let Some(w) = &watch {
        w.validate().map_err(e)?;
        if crate::loops::which("gh").is_none() {
            return Err("Install the GitHub CLI (gh) and sign in with it in Connections first.".into());
        }
    }
    app.state::<Schedules>().change(|all| {
        let r = all.iter_mut().find(|r| r.s.id == id).ok_or("That schedule was deleted.")?;
        r.github = watch.map(|mut w| {
            match &r.github {
                Some(old) if old.repo == w.repo => (w.seen, w.primed) = (old.seen.clone(), old.primed),
                _ => (w.seen, w.primed) = (vec![], false),
            }
            w
        });
        Ok(())
    })
}
