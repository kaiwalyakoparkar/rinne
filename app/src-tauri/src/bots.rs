//! Bot commands (M5). Starting a bot = starting a session named `bot-<slug>` in the bot's repo, with its job as the
//! first prompt, its memory in the system prompt, and its tool choices as permission rules (spec §5).

use crate::loops::home;
use crate::sessions::{start_claude, terminal_name, terminals};
use crate::AppState;
use rinne_core::bots::{self, Bot};
use rinne_core::workspace::Workspace;
use serde::Serialize;
use std::collections::HashMap;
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
}

fn session_base(slug: &str) -> String {
    format!("bot-{slug}").chars().take(36).collect()
}

/// The bot's current session: the newest active one named bot-<slug> or bot-<slug>-<n>.
fn current_session(ws: &Workspace, slug: &str) -> Option<String> {
    let base = session_base(slug);
    let reg = ws.registry().ok()?;
    reg.sessions.iter().rev().find(|s| s.status == "active" && (s.name == base || s.name.strip_prefix(&format!("{base}-")).is_some_and(|n| n.parse::<u32>().is_ok()))).map(|s| s.name.clone())
}

/// A fresh name after the last copy was merged or discarded.
fn next_session(ws: &Workspace, slug: &str) -> Result<String, String> {
    let base = session_base(slug);
    let taken: Vec<String> = ws.registry().map_err(e)?.sessions.into_iter().map(|s| s.name).collect();
    Ok(std::iter::once(base.clone()).chain((2..).map(|n| format!("{base}-{n}"))).find(|n| !taken.contains(n)).expect("a free name"))
}

fn e<E: std::fmt::Display>(x: E) -> String {
    format!("{x:#}")
}

#[tauri::command]
pub async fn bot_list(st: State<'_, AppState>) -> Result<Vec<BotInfo>, String> {
    let terms = terminals(&st).await.unwrap_or_default();
    let ws = Workspace::list(&home());
    Ok(bots::list(&home())
        .into_iter()
        .map(|b| {
            let w = ws.iter().find(|w| w.repo.to_string_lossy() == b.repo || std::path::Path::new(&b.repo).canonicalize().ok().as_deref() == Some(w.repo.as_path()));
            let sess = w.and_then(|w| current_session(w, &b.slug).map(|n| (w, n)));
            let term = sess.as_ref().map(|(w, n)| terminal_name(&w.slug, n));
            let copy = sess.as_ref().map(|(w, n)| w.session(n).copy.to_string_lossy().into_owned());
            let t = term.as_ref().and_then(|t| terms.get(t));
            BotInfo {
                memory: std::fs::read_to_string(bots::dir(&home(), &b.slug).join("memory.md")).unwrap_or_default(),
                workspace: w.map(|w| w.slug.clone()),
                state: t.map(|t| t.0.clone()),
                activity: t.and_then(|t| t.1.clone()),
                terminal: term,
                copy,
                bot: b,
            }
        })
        .collect())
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
    bots::save(&home(), &bot, memory.as_deref(), create).map_err(e)
}

#[tauri::command]
pub async fn bot_start(slug: String, st: State<'_, AppState>) -> Result<String, String> {
    let b = bots::read(&home(), &slug).map_err(e)?;
    let ws = Workspace::open_or_create(&home(), std::path::Path::new(&b.repo)).map_err(e)?;
    // Same own copy as last run; a fresh one once the last was merged or discarded.
    let (name, s) = match current_session(&ws, &slug) {
        Some(n) => (n.clone(), ws.session(&n)),
        None => { let n = next_session(&ws, &slug)?; let s = ws.new_session(&n, &b.job).map_err(e)?; (n, s) }
    };
    let term = terminal_name(&ws.slug, &name);
    if let Ok(hc) = st.client().await {
        let _ = hc.kill(&term).await; // a finished or lost run of this bot
    }
    let bdir = bots::dir(&home(), &slug);
    let env = HashMap::from([
        ("RINNE_HOME".to_string(), home().to_string_lossy().into_owned()),
        ("RINNE_WORKSPACE".to_string(), ws.slug.clone()),
        ("RINNE_SESSION".to_string(), name.clone()),
        ("RINNE_SESSION_DIR".to_string(), s.copy.to_string_lossy().into_owned()),
        ("RINNE_GATE_SOCK".to_string(), home().join("gate.sock").to_string_lossy().into_owned()),
        ("RINNE_WRITE_ALSO".to_string(), bdir.to_string_lossy().into_owned()),
    ]);
    let labels = HashMap::from([("app".to_string(), "rinne".to_string()), ("workspace".to_string(), ws.slug.clone()), ("session".to_string(), name.clone()), ("bot".to_string(), slug.clone())]);
    let memory = bdir.join("memory.md");
    let mut extra = vec![
        "--append-system-prompt".to_string(),
        format!(
            "You are {}, a bot in Rinne. Role: {}. You work in your own copy of {}. Keep short notes for your next run in {} \
             (you may edit that file; nothing else outside your copy). Anything that leaves your copy waits for the user's approval.\n\nYour notes so far:\n{}",
            b.name, b.role, b.repo, memory.display(), std::fs::read_to_string(&memory).unwrap_or_default()
        ),
    ];
    if !b.model.is_empty() {
        extra.extend(["--model".to_string(), b.model.clone()]);
    }
    if ["low", "medium", "high", "xhigh", "max"].contains(&b.effort.as_str()) {
        extra.extend(["--effort".to_string(), b.effort.clone()]);
    }
    let mut deny = vec![];
    if !b.tools.iter().any(|t| t == "shell") {
        deny.push("Bash");
    }
    if !b.tools.iter().any(|t| t == "web") {
        deny.extend(["WebFetch", "WebSearch"]);
    }
    if !deny.is_empty() {
        extra.extend(["--disallowedTools".to_string(), deny.join(",")]);
    }
    start_claude(&st, &term, &s.dir, &s.copy, env, labels, &extra, Some(&b.job)).await?;
    Ok(term)
}

#[tauri::command]
pub async fn bot_stop(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    let b = bots::read(&home(), &slug).map_err(e)?;
    let ws = Workspace::open_or_create(&home(), std::path::Path::new(&b.repo)).map_err(e)?;
    let Some(name) = current_session(&ws, &slug) else { return Ok(()) };
    let hc = st.client().await?;
    match hc.kill(&terminal_name(&ws.slug, &name)).await {
        Ok(()) => Ok(()),
        Err(x) => Err(st.fail(x).await),
    }
}

/// Pause: press the stop key in the bot's session; it waits until you resume or write to it.
#[tauri::command]
pub async fn bot_pause(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    let (term, hc) = bot_term(&slug, &st).await?;
    hc.call("terminal.interrupt", serde_json::json!({"terminal": term})).await.map(|_| ()).map_err(e)
}

#[tauri::command]
pub async fn bot_resume(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    let (term, _) = bot_term(&slug, &st).await?;
    crate::sessions::send_text(&st, &term, "Continue where you stopped.").await
}

async fn bot_term(slug: &str, st: &AppState) -> Result<(String, rinne_engine::hc_client::HcClient), String> {
    let b = bots::read(&home(), slug).map_err(e)?;
    let ws = Workspace::open_or_create(&home(), std::path::Path::new(&b.repo)).map_err(e)?;
    let name = current_session(&ws, slug).ok_or("This bot is not running.")?;
    Ok((terminal_name(&ws.slug, &name), st.client().await?))
}

/// Removes the bot's copy, branch, bot.md and memory.md. The UI confirms first.
#[tauri::command]
pub async fn bot_delete(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    let b = bots::read(&home(), &slug).map_err(e)?;
    if let Ok(ws) = Workspace::open_or_create(&home(), std::path::Path::new(&b.repo)) {
        if let Some(name) = current_session(&ws, &slug) {
            if let Ok(hc) = st.client().await {
                let _ = hc.kill(&terminal_name(&ws.slug, &name)).await;
            }
            ws.discard(&name).map_err(e)?;
        }
    }
    std::fs::remove_dir_all(bots::dir(&home(), &slug)).map_err(e)
}

/// The bot's chat (B1–B7): its current copy's newest Claude Code transcript as messages and progress lines.
#[tauri::command(async)]
pub fn bot_thread(slug: String) -> Result<Vec<rinne_core::draft::Item>, String> {
    let b = bots::read(&home(), &slug).map_err(e)?;
    let ws = Workspace::open_or_create(&home(), std::path::Path::new(&b.repo)).map_err(e)?;
    let Some(name) = current_session(&ws, &slug) else { return Ok(vec![]) };
    let copy = ws.session(&name).copy;
    let user_home = dirs::home_dir().ok_or("no home folder")?;
    let Some(t) = rinne_core::draft::latest_transcript(&user_home, &copy) else { return Ok(vec![]) };
    Ok(rinne_core::draft::thread(&std::fs::read_to_string(t).map_err(e)?, &copy))
}

/// Composer: type the message into the bot's session.
#[tauri::command]
pub async fn bot_say(slug: String, text: String, st: State<'_, AppState>) -> Result<(), String> {
    let (term, _) = bot_term(&slug, &st).await?;
    crate::sessions::send_text(&st, &term, &text).await
}
