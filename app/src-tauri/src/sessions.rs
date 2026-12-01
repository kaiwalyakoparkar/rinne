//! Sessions in workspaces (M4): own copy per session, Claude Code with the gate hook, awareness hooks and the
//! sessions MCP server. The hc terminal for a session is named `<workspace>--<session>`.

use crate::{loops::home, AppState};
use rinne_core::workspace::{valid_name, MergeResult, Workspace};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use tauri::State;

pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Interactive login shell: an app started from Finder has a bare PATH, and most users set theirs in .zshrc,
/// which a plain login shell (-l) skips. `prompt` starts the session on its task.
pub fn claude_argv(settings: &Path, mcp: &Path, extra: &[String], prompt: Option<&str>) -> Vec<String> {
    // A Rinne started from inside another Claude Code would pass its markers on; they turn off transcript saving.
    let mut line = format!("unset CLAUDECODE CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SESSION_ID; exec claude --settings {} --mcp-config {}", sh_quote(&settings.to_string_lossy()), sh_quote(&mcp.to_string_lossy()));
    for a in extra {
        line += &format!(" {}", sh_quote(a));
    }
    if let Some(p) = prompt.filter(|p| !p.trim().is_empty()) {
        // `--`: --mcp-config and --disallowedTools take several values and would swallow the prompt.
        line += &format!(" -- {}", sh_quote(p));
    }
    vec!["/bin/zsh".into(), "-ilc".into(), line]
}

/// Every tool call goes through the gate hook; secret paths are denied outright; awareness via SessionStart and
/// UserPromptSubmit (A7).
pub fn session_settings(hook: &Path, sessions: &Path) -> Value {
    let s = sh_quote(&sessions.to_string_lossy());
    json!({
        "hooks": {
            "PreToolUse": [{"matcher": "*", "hooks": [{"type": "command", "command": sh_quote(&hook.to_string_lossy()), "timeout": 86400}]}],
            "SessionStart": [{"hooks": [{"type": "command", "command": format!("{s} brief")}]}],
            "UserPromptSubmit": [{"hooks": [{"type": "command", "command": format!("{s} news")}]}]
        },
        "permissions": {"deny": ["Read(~/.ssh/**)", "Read(~/.aws/**)", "Read(~/Rinne/vault/**)", "Read(./.env*)", "Edit(./.env*)"]}
    })
}

/// Rinne's sessions server plus the servers turned on in Connections.
pub fn mcp_config(sessions: &Path, env: &HashMap<String, String>, servers: serde_json::Map<String, Value>) -> Value {
    let mut servers = servers;
    servers.insert("sessions".into(), json!({"command": sessions, "args": ["mcp"], "env": env}));
    json!({"mcpServers": servers})
}

/// Owner-only file (0600): session config is not for other users on this Mac.
fn private_write(p: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(p).map_err(|e| e.to_string())?;
    f.write_all(bytes).map_err(|e| e.to_string())
}

pub fn terminal_name(slug: &str, name: &str) -> String {
    format!("{slug}--{name}")
}

/// Write settings + MCP config into the session folder and start Claude Code in `cwd` through hc.
#[allow(clippy::too_many_arguments)]
pub async fn start_claude(st: &AppState, term: &str, dir: &Path, cwd: &Path, env: HashMap<String, String>, labels: HashMap<String, String>, extra: &[String], prompt: Option<&str>) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let settings = dir.join("settings.json");
    let mcp = dir.join("mcp.json");
    let (servers, secrets) = crate::setup::mcp_servers();
    private_write(&settings, &serde_json::to_vec_pretty(&session_settings(&st.hook_bin, &st.sessions_bin)).unwrap())?;
    private_write(&mcp, &serde_json::to_vec_pretty(&mcp_config(&st.sessions_bin, &env, servers)).unwrap())?;
    let mut env = env;
    env.extend(secrets); // token values travel only in the process environment
    let hc = st.client().await?;
    match hc.run(term, &claude_argv(&settings, &mcp, extra, prompt), cwd, &labels, &env).await {
        Ok(_) => Ok(()),
        Err(e) => Err(st.fail(e).await),
    }
}

#[derive(Serialize)]
pub struct SessInfo {
    name: String,
    task: String,
    status: String,
    created_ms: u128,
    terminal: String,
    /// hc state: "live" | "finished" | "lost" … ; None when no terminal exists
    state: Option<String>,
    /// hc status: "working" | "done" | … (agent turn state)
    activity: Option<String>,
    changes: Vec<String>,
    ahead: usize,
    copy: String,
    track: String,
    /// Started by a schedule (shown with a clock).
    scheduled: bool,
    /// When Claude Code last wrote this session's transcript (ms); None before its first turn.
    last_ms: Option<u128>,
}

#[derive(Serialize)]
pub struct WsInfo {
    slug: String,
    repo: String,
    base: String,
    sessions: Vec<SessInfo>,
    overlaps: BTreeMap<String, Vec<String>>,
    escalations: Vec<Value>,
}

pub async fn terminals(st: &AppState) -> Result<HashMap<String, (String, Option<String>)>, String> {
    let hc = st.client().await?;
    match hc.call("terminal.list", json!({"all": true})).await {
        Ok(v) => Ok(v["terminals"].as_array().into_iter().flatten()
            .filter_map(|t| Some((t["name"].as_str()?.to_owned(), (t["state"].as_str().unwrap_or("").to_owned(), activity(&t["status"])))))
            .collect()),
        Err(e) => Err(st.fail(e).await),
    }
}

/// Every terminal as (name, state, activity): the app polls this for what needs you and what just finished.
#[tauri::command]
pub async fn terminal_states(st: State<'_, AppState>) -> Result<Vec<(String, String, Option<String>)>, String> {
    Ok(terminals(&st).await?.into_iter().map(|(n, (s, a))| (n, s, a)).collect())
}

/// hc's agent status word ("working", "done", "blocked", …), or "trust" while Claude Code asks whether to trust a
/// new copy's folder (hc: blocked on "trust this folder"), so the UI shows its own card for it.
fn activity(status: &Value) -> Option<String> {
    let s = status["state"].as_str().or(status.as_str())?;
    Some(if s == "blocked" && status["msg"].as_str().is_some_and(|m| m.contains("trust")) { "trust" } else { s }.to_owned())
}

/// Keys that answer "Yes, I trust this folder" on Claude Code's trust screen, from where its cursor (❯) is. None when
/// that question is not on screen, so a click can never answer some other dialog.
fn trust_keys(screen: &str) -> Option<&'static [&'static str]> {
    if !screen.contains("Yes, I trust this folder") {
        return None;
    }
    let cursor = screen.lines().find(|l| l.contains('❯') && (l.contains("No, exit") || l.contains("Yes, I trust this folder")))?;
    Some(if cursor.contains("Yes, I trust") { &["enter"] } else { &["down", "enter"] })
}

/// Answer the folder-trust question on one terminal's screen, if that is what it shows now.
async fn answer_trust(id: &str, st: &AppState) -> Result<(), String> {
    let hc = st.client().await?;
    let screen = match hc.call("terminal.read", json!({"terminal": id})).await {
        Ok(v) => v["text"].as_str().unwrap_or("").to_owned(),
        Err(e) => return Err(st.fail(e).await),
    };
    let keys = trust_keys(&screen).ok_or("Claude Code is no longer asking whether to trust this folder.")?;
    match hc.call("terminal.keys", json!({"terminal": id, "keys": keys})).await {
        Ok(_) => Ok(()),
        Err(e) => Err(st.fail(e).await),
    }
}

/// The other active sessions of `id`'s workspace that show the trust question now (live, activity "trust"). Goes by
/// the registries, not by splitting the name: a slug may itself contain "--".
fn same_question(workspaces: &[(String, Vec<String>)], id: &str, terms: &HashMap<String, (String, Option<String>)>) -> Vec<String> {
    let of = |(slug, names): &(String, Vec<String>)| names.iter().map(|n| terminal_name(slug, n)).collect::<Vec<_>>();
    let Some(all) = workspaces.iter().map(of).find(|t| t.iter().any(|x| x == id)) else { return vec![] };
    all.into_iter().filter(|t| t != id && terms.get(t).is_some_and(|(s, a)| s == "live" && a.as_deref() == Some("trust"))).collect()
}

/// "Trust and continue": answer Claude Code's folder-trust question with Yes. Only ever on the user's click. Claude
/// Code keeps the answer per repo, so copies of the same repo that already show the question get the same answer.
#[tauri::command]
pub async fn session_trust(id: String, st: State<'_, AppState>) -> Result<(), String> {
    answer_trust(&id, &st).await?;
    let workspaces: Vec<(String, Vec<String>)> = Workspace::list(&home()).into_iter()
        .map(|ws| { let names = ws.active().unwrap_or_default().into_iter().map(|s| s.name).collect(); (ws.slug, names) }).collect();
    // The clicked session is answered; a failure on another one leaves its own card up to click.
    for other in same_question(&workspaces, &id, &terminals(&st).await.unwrap_or_default()) {
        let _ = answer_trust(&other, &st).await;
    }
    Ok(())
}

/// Type a message into a session and press Enter. hc refuses while Claude Code shows a question on screen (a new
/// copy first asks whether to trust its folder): say that plainly instead of hc's own words.
pub async fn send_text(st: &AppState, term: &str, text: &str) -> Result<(), String> {
    let hc = st.client().await?;
    match hc.call("terminal.send", json!({"terminal": term, "text": text})).await {
        Ok(_) => Ok(()),
        Err(e) if format!("{e:#}").contains("is blocked") => Err("Claude Code is waiting for an answer first (a new copy asks whether to trust its folder). Answer it, then send again; your message was not sent.".into()),
        Err(e) => Err(st.fail(e).await),
    }
}

#[tauri::command]
pub async fn workspace_list(st: State<'_, AppState>) -> Result<Vec<WsInfo>, String> {
    let terms = terminals(&st).await?;
    // git status for every active session: off the async runtime's threads.
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        let user_home = dirs::home_dir();
        for ws in Workspace::list(&home()) {
            let Ok(reg) = ws.registry() else { continue }; // one unreadable registry must not hide the rest
            let sessions = reg.sessions.iter().filter(|s| s.status != "discarded").map(|s| {
                let term = terminal_name(&ws.slug, &s.name);
                let t = terms.get(&term);
                let active = s.status == "active";
                let copy = ws.session(&s.name).copy;
                SessInfo {
                    last_ms: user_home.as_deref().and_then(|h| rinne_core::draft::last_activity_ms(h, &copy)),
                    name: s.name.clone(), task: s.task.clone(), status: s.status.clone(), created_ms: s.created_ms,
                    state: t.map(|t| t.0.clone()), activity: t.and_then(|t| t.1.clone()),
                    changes: if active { ws.changes(&s.name).unwrap_or_default() } else { vec![] },
                    ahead: if active { ws.ahead(&s.name).unwrap_or(0) } else { 0 },
                    copy: copy.to_string_lossy().into_owned(),
                    track: s.track.clone(),
                    scheduled: ws.session(&s.name).dir.join("schedule").exists(),
                    terminal: term,
                }
            }).collect();
            out.push(WsInfo {
                overlaps: ws.overlaps().unwrap_or_default(),
                escalations: ws.escalations().unwrap_or_default(),
                slug: ws.slug, repo: ws.repo.to_string_lossy().into_owned(), base: ws.base, sessions,
            });
        }
        out
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn workspace_add(repo: String) -> Result<String, String> {
    let p = rinne_core::workspace::clean_path(&repo);
    Workspace::open_or_create(&home(), &p).map(|w| w.slug).map_err(|e| format!("{e:#}"))
}

/// Take a repo out of Rinne. The repo itself is untouched (see Workspace::detach).
#[tauri::command]
pub async fn workspace_detach(slug: String, st: State<'_, AppState>) -> Result<(), String> {
    let ws = Workspace::open(&home(), &slug).map_err(|e| format!("{e:#}"))?;
    let names: Vec<String> = ws.registry().map_err(|e| format!("{e:#}"))?.sessions.into_iter().map(|s| s.name).collect();
    let r = tauri::async_runtime::spawn_blocking(move || ws.detach()).await.map_err(|e| e.to_string())?;
    r.map_err(|e| format!("{e:#}"))?;
    if let Ok(hc) = st.client().await {
        for n in names {
            let _ = hc.call("terminal.rm", json!({"terminal": terminal_name(&slug, &n)})).await;
        }
    }
    Ok(())
}

/// Make a plain folder a git repo (git init + a first commit of what is there), then add it. Only on the user's click.
#[tauri::command(async)]
pub fn workspace_init(path: String) -> Result<String, String> {
    let p = rinne_core::workspace::clean_path(&path);
    rinne_core::workspace::init_repo(&p).map_err(|e| format!("{e:#}"))?;
    Workspace::open_or_create(&home(), &p).map(|w| w.slug).map_err(|e| format!("{e:#}"))
}

/// `--model` / `--effort` for Claude Code; "" leaves Claude Code's own default. These reach a shell line, so check them.
pub fn model_args(model: &str, effort: &str) -> Result<Vec<String>, String> {
    let mut a = vec![];
    if !model.is_empty() {
        if model.len() > 64 || !model.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-') {
            return Err(format!("Unknown model {model:?}."));
        }
        a.extend(["--model".to_string(), model.to_string()]);
    }
    if !effort.is_empty() {
        if !["low", "medium", "high", "xhigh", "max"].contains(&effort) {
            return Err(format!("Unknown effort {effort:?}."));
        }
        a.extend(["--effort".to_string(), effort.to_string()]);
    }
    Ok(a)
}

/// Where a session keeps the model/effort it was started with, so Resume starts it the same way.
const ARGS_FILE: &str = "claude-args.json";

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn session_new(slug: String, name: String, task: String, track: Option<String>, model: Option<String>, effort: Option<String>, st: State<'_, AppState>) -> Result<String, String> {
    start_session(&st, &slug, &name, &task, &task, track.as_deref().unwrap_or(""), model.as_deref().unwrap_or(""), effort.as_deref().unwrap_or("")).await
}

/// A new session in its own copy. `task` is its title, `prompt` its first message.
#[allow(clippy::too_many_arguments)]
pub async fn start_session(st: &AppState, slug: &str, name: &str, task: &str, prompt: &str, track: &str, model: &str, effort: &str) -> Result<String, String> {
    valid_name(name).map_err(|e| e.to_string())?;
    let extra = model_args(model, effort)?;
    let (slug, name) = (slug.to_string(), name.to_string());
    let ws = Workspace::open(&home(), &slug).map_err(|e| format!("{e:#}"))?;
    let s = ws.new_session(&name, task).map_err(|e| format!("{e:#}"))?;
    if !track.trim().is_empty() {
        ws.set_track(&name, track).map_err(|e| format!("{e:#}"))?;
    }
    let term = terminal_name(&slug, &name);
    let env = HashMap::from([
        ("RINNE_HOME".to_string(), home().to_string_lossy().into_owned()),
        ("RINNE_WORKSPACE".to_string(), slug.clone()),
        ("RINNE_SESSION".to_string(), name.clone()),
        ("RINNE_SESSION_DIR".to_string(), s.copy.to_string_lossy().into_owned()),
        ("RINNE_GATE_SOCK".to_string(), home().join("gate.sock").to_string_lossy().into_owned()),
    ]);
    let labels = HashMap::from([("app".to_string(), "rinne".to_string()), ("workspace".to_string(), slug.clone()), ("session".to_string(), name.clone())]);
    if !extra.is_empty() {
        let _ = std::fs::create_dir_all(&s.dir).and_then(|_| std::fs::write(s.dir.join(ARGS_FILE), serde_json::to_vec(&extra).unwrap()));
    }
    start_claude(st, &term, &s.dir, &s.copy, env, labels, &extra, Some(prompt)).await?;
    Ok(term)
}

fn merge_msg(r: MergeResult, base: &str, verb: &str) -> String {
    match r {
        MergeResult::Merged { commits } => format!("{verb}: {commits} commit{} on {base}.", if commits == 1 { "" } else { "s" }),
        MergeResult::NothingToMerge => "Nothing to merge yet.".into(),
        MergeResult::Conflict(files) => format!("Conflict in {}. Nothing changed; ask the session to update from {base} and resolve it.", files.join(", ")),
    }
}

#[tauri::command(async)]
pub fn session_merge(slug: String, name: String) -> Result<String, String> {
    let ws = Workspace::open(&home(), &slug).map_err(|e| format!("{e:#}"))?;
    ws.merge(&name).map(|r| merge_msg(r, &ws.base, "Merged")).map_err(|e| format!("{e:#}"))
}

#[tauri::command(async)]
pub fn session_update(slug: String, name: String) -> Result<String, String> {
    let ws = Workspace::open(&home(), &slug).map_err(|e| format!("{e:#}"))?;
    ws.update_from_base(&name).map(|r| merge_msg(r, &ws.base, "Replayed")).map_err(|e| format!("{e:#}"))
}

/// Start Claude Code again in a stopped session's own copy, continuing its last conversation (spec §4: Resume).
#[tauri::command]
pub async fn session_resume(slug: String, name: String, st: State<'_, AppState>) -> Result<String, String> {
    let ws = Workspace::open(&home(), &slug).map_err(|e| format!("{e:#}"))?;
    let s = ws.session(&name);
    if !s.copy.exists() {
        return Err(format!("{name} has no own copy any more."));
    }
    let term = terminal_name(&slug, &name);
    if let Ok(hc) = st.client().await {
        let _ = hc.kill(&term).await;
    }
    let env = HashMap::from([
        ("RINNE_HOME".to_string(), home().to_string_lossy().into_owned()),
        ("RINNE_WORKSPACE".to_string(), slug.clone()),
        ("RINNE_SESSION".to_string(), name.clone()),
        ("RINNE_SESSION_DIR".to_string(), s.copy.to_string_lossy().into_owned()),
        ("RINNE_GATE_SOCK".to_string(), home().join("gate.sock").to_string_lossy().into_owned()),
    ]);
    let labels = HashMap::from([("app".to_string(), "rinne".to_string()), ("workspace".to_string(), slug.clone()), ("session".to_string(), name.clone())]);
    // Re-checked on the way back in: the file sits on disk and its words reach a shell line.
    let saved: Vec<String> = std::fs::read(s.dir.join(ARGS_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let get = |k: &str| saved.iter().position(|a| a == k).and_then(|i| saved.get(i + 1)).map(String::as_str).unwrap_or("");
    let mut extra = model_args(get("--model"), get("--effort")).unwrap_or_default();
    extra.push("--continue".to_string());
    start_claude(&st, &term, &s.dir, &s.copy, env, labels, &extra, None).await?;
    Ok(term)
}

/// A message from you to a session; it reads it on its next turn.
#[tauri::command(async)]
pub fn session_message(slug: String, to: String, text: String) -> Result<(), String> {
    Workspace::open(&home(), &slug).and_then(|ws| ws.message("you", &to, &text)).map(|_| ()).map_err(|e| format!("{e:#}"))
}

/// Push the session's branch and open a pull request with the GitHub CLI. Only ever runs on your click.
#[tauri::command(async)]
pub fn session_pr(slug: String, name: String) -> Result<String, String> {
    let ws = Workspace::open(&home(), &slug).map_err(|e| format!("{e:#}"))?;
    let copy = ws.session(&name).copy;
    let path = crate::loops::login_path().unwrap_or_default();
    let run = |prog: &str, args: &[&str]| -> Result<String, String> {
        let o = std::process::Command::new(prog).args(args).current_dir(&copy).env("PATH", &path).output().map_err(|e| format!("{prog}: {e}"))?;
        if !o.status.success() {
            return Err(format!("{prog} {}: {}", args.first().unwrap_or(&""), String::from_utf8_lossy(&o.stderr).trim()));
        }
        Ok(String::from_utf8_lossy(&o.stdout).trim().to_owned())
    };
    let gh = crate::loops::which("gh").ok_or("The GitHub CLI (gh) is not installed. Install it and run `gh auth login`.")?;
    let git = |a: &[&str]| { let mut v = vec!["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"]; v.extend_from_slice(a); run("git", &v) };
    if !git(&["status", "--porcelain"])?.is_empty() {
        git(&["add", "-A"])?;
        git(&["-c", "user.name=Rinne", "-c", "user.email=rinne@localhost", "commit", "-q", "-m", &format!("Work from session {name}")])?;
    }
    git(&["push", "-u", "origin", &format!("rinne/{name}")])?;
    let task = ws.registry().ok().and_then(|r| r.sessions.into_iter().find(|s| s.name == name)).map(|s| s.task).unwrap_or_default();
    let title = if task.is_empty() { format!("Work from session {name}") } else { task.lines().next().unwrap_or("").chars().take(70).collect() };
    run(&gh.to_string_lossy(), &["pr", "create", "--head", &format!("rinne/{name}"), "--base", &ws.base, "--title", &title, "--body", &format!("Opened from Rinne session `{name}`.")])
}

/// Ends the session and removes its own copy and branch. The UI confirms first: unmerged work is lost.
#[tauri::command]
pub async fn session_discard(slug: String, name: String, st: State<'_, AppState>) -> Result<(), String> {
    if let Ok(hc) = st.client().await {
        let term = terminal_name(&slug, &name);
        let _ = hc.kill(&term).await;
    }
    let ws = Workspace::open(&home(), &slug).map_err(|e| format!("{e:#}"))?;
    ws.discard(&name).map_err(|e| format!("{e:#}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wakes_at_prompt_after_a_turn_only() {
        let p = |state: &str, status: Value, turn: u64| at_prompt(&json!(state), &status, &json!(turn));
        assert!(p("live", json!("done"), 1));
        assert!(p("live", json!("idle"), 2)); // seen or interrupted: still at the prompt
        assert!(p("live", json!({"state": "idle"}), 2));
        assert!(!p("live", json!("idle"), 0)); // may be the folder-trust question
        assert!(!p("live", json!("working"), 3));
        assert!(!p("finished", json!("done"), 3));
    }

    #[test]
    fn trust_question_shows_as_trust_and_is_answered_yes_only_on_its_own_screen() {
        assert_eq!(activity(&json!({"state": "blocked", "kind": "permission", "msg": "trust this folder"})).as_deref(), Some("trust"));
        assert_eq!(activity(&json!({"state": "blocked", "kind": "permission", "msg": "Bash"})).as_deref(), Some("blocked"));
        assert_eq!(activity(&json!("done")).as_deref(), Some("done"));
        let screen = " Quick safety check: Is this a project you created or one you trust?\n\n ❯ No, exit\n   Yes, I trust this folder\n";
        assert_eq!(trust_keys(screen), Some(&["down", "enter"][..]));
        assert_eq!(trust_keys(&screen.replace("❯ No", "  No").replace("  Yes, I", "❯ Yes, I")), Some(&["enter"][..]));
        assert_eq!(trust_keys(" Do you want to proceed?\n ❯ 1. Yes\n   2. No\n"), None);
    }

    #[test]
    fn trust_click_covers_only_the_same_repos_sessions_that_ask_now() {
        let w = |slug: &str, names: &[&str]| (slug.to_string(), names.iter().map(|n| n.to_string()).collect::<Vec<_>>());
        let wss = [w("a", &["one", "two", "busy", "gone", "none"]), w("a--b", &["one"]), w("a-2", &["one"])];
        let t = |name: &str, state: &str, act: &str| (name.to_string(), (state.to_string(), Some(act.to_string())));
        let terms = HashMap::from([t("a--one", "live", "trust"), t("a--two", "live", "trust"), t("a--busy", "live", "blocked"), t("a--gone", "finished", "trust"),
            t("a--b--one", "live", "trust"), t("a-2--one", "live", "trust"), t("a--stray", "live", "trust")]);
        assert_eq!(same_question(&wss, "a--one", &terms), ["a--two"]);
        assert!(same_question(&wss, "a--b--one", &terms).is_empty());
        assert!(same_question(&wss, "not-ours", &terms).is_empty());
    }

    #[test]
    fn model_and_effort_pass_only_when_set_and_valid() {
        assert_eq!(model_args("", "").unwrap(), Vec::<String>::new());
        assert_eq!(model_args("opus", "high").unwrap(), ["--model", "opus", "--effort", "high"]);
        assert_eq!(model_args("claude-sonnet-4.5", "").unwrap(), ["--model", "claude-sonnet-4.5"]);
        assert!(model_args("opus; rm -rf ~", "").is_err());
        assert!(model_args("", "huge").is_err());
    }

    #[test]
    fn claude_starts_through_login_shell_with_settings_mcp_and_task() {
        let a = claude_argv(Path::new("/r/s 1/settings.json"), Path::new("/r/mcp.json"), &["--model".into(), "sonnet".into()], Some("Fix #451: it's broken"));
        assert_eq!(a[..2], ["/bin/zsh", "-ilc"]);
        assert_eq!(a[2], "unset CLAUDECODE CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SESSION_ID; exec claude --settings '/r/s 1/settings.json' --mcp-config '/r/mcp.json' '--model' 'sonnet' -- 'Fix #451: it'\\''s broken'");
        assert!(!claude_argv(Path::new("/s"), Path::new("/m"), &[], Some("  ")).last().unwrap().ends_with("'  '"));
    }

    #[test]
    fn settings_install_gate_and_awareness_hooks_and_secret_denies() {
        let v = session_settings(Path::new("/A/bin/rinne-hook"), Path::new("/A/bin/rinne-sessions"));
        assert_eq!(v["hooks"]["PreToolUse"][0]["matcher"], "*");
        assert_eq!(v["hooks"]["PreToolUse"][0]["hooks"][0]["command"], "'/A/bin/rinne-hook'");
        assert_eq!(v["hooks"]["SessionStart"][0]["hooks"][0]["command"], "'/A/bin/rinne-sessions' brief");
        assert_eq!(v["hooks"]["UserPromptSubmit"][0]["hooks"][0]["command"], "'/A/bin/rinne-sessions' news");
        let deny = v["permissions"]["deny"].to_string();
        for p in ["~/.ssh/**", "~/.aws/**", "~/Rinne/vault/**", ".env"] {
            assert!(deny.contains(p), "{p} missing from {deny}");
        }
    }
}

/// Wake sessions that have unread messages: once a session finishes its turn, type a short note into it, so its
/// UserPromptSubmit hook shows the messages and it answers. Runs in the app, so it also covers sessions started
/// by an older Rinne. Only at the prompt after a finished turn: never types into a starting session or its
/// folder-trust question.
pub fn wake_on_messages(app: tauri::AppHandle) {
    use tauri::Manager;
    tauri::async_runtime::spawn(async move {
        let mut woken: HashMap<String, usize> = HashMap::new();
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let st = app.state::<AppState>();
            let Ok(hc) = st.client().await else { continue };
            let Ok(list) = hc.call("terminal.list", json!({})).await else { continue };
            let at_prompt: Vec<String> = list["terminals"].as_array().into_iter().flatten()
                .filter(|t| at_prompt(&t["state"], &t["status"], &t["turn"]))
                .filter_map(|t| t["name"].as_str().map(str::to_owned)).collect();
            let due = tauri::async_runtime::spawn_blocking(move || {
                let mut due = vec![];
                for ws in Workspace::list(&home()) {
                    for s in ws.active().unwrap_or_default() {
                        let term = terminal_name(&ws.slug, &s.name);
                        if !at_prompt.contains(&term) { continue; }
                        if let Some(n) = ws.wake_needed(&s.name) { due.push((term, n)); }
                    }
                }
                due
            }).await.unwrap_or_default();
            for (term, n) in due {
                if woken.get(&term) == Some(&n) { continue; }
                if hc.call("terminal.send", json!({"terminal": term, "text": "You have a new message from another session (Rinne)."})).await.is_ok() {
                    woken.insert(term, n);
                }
            }
        }
    });
}

/// Waiting at its prompt: hc says "done" after a turn, and "idle" once the user has seen it or after an
/// interrupted turn. "idle" with turn 0 can be the folder-trust question, so it needs a finished turn.
fn at_prompt(state: &Value, status: &Value, turn: &Value) -> bool {
    let s = status["state"].as_str().or(status.as_str());
    state == "live" && (s == Some("done") || (s == Some("idle") && turn.as_u64().unwrap_or(0) > 0))
}
