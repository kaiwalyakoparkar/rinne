//! Sessions in workspaces (M4): own copy per session, Claude Code with the gate hook, awareness hooks and the
//! sessions MCP server. The hc terminal for a session is named `<workspace>--<session>`.

use crate::{loops::home, AppState};
use rinne_core::workspace::{check_terminal, valid_name, MergeResult, Session, Workspace};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use tauri::State;

pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// An app started from Finder has a bare PATH, and most users set theirs in .zshrc, which a plain login shell (-l)
/// skips. Running .zshrc (-ilc) takes a second or more before Claude Code can draw, so with `login` (the saved login
/// environment, `save_login_env`) the shell loads that file instead; it falls back to -ilc when that environment can't
/// find the program (one just installed, say). `prompt` starts the session on its task.
/// `pre` = words that go before `claude`, like `aws-vault exec work --` (see `pre_words`).
pub fn claude_argv(pre: &[String], settings: &Path, mcp: &Path, extra: &[String], prompt: Option<&str>, login: Option<&Path>) -> Vec<String> {
    // A Rinne started from inside another Claude Code would pass its markers on; they turn off transcript saving.
    // `--setting-sources user`: the repo's own .claude/settings*.json and its .mcp.json opt-ins are not loaded. A cloned
    // repo could otherwise run hooks or start tool servers before the gate sees a single call. Its CLAUDE.md still loads.
    let mut line = format!("unset CLAUDECODE CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SESSION_ID; exec {}claude --setting-sources user --settings {} --mcp-config {}", pre.iter().map(|w| sh_quote(w) + " ").collect::<String>(), sh_quote(&settings.to_string_lossy()), sh_quote(&mcp.to_string_lossy()));
    for a in extra {
        line += &format!(" {}", sh_quote(a));
    }
    if let Some(p) = prompt.filter(|p| !p.trim().is_empty()) {
        // `--`: --mcp-config and --disallowedTools take several values and would swallow the prompt.
        line += &format!(" -- {}", sh_quote(p));
    }
    match login {
        Some(f) => {
            let prog = sh_quote(pre.first().map_or("claude", String::as_str));
            vec!["/bin/zsh".into(), "-c".into(), format!(". {}; command -v {prog} >/dev/null || exec /bin/zsh -ilc {}; {line}", sh_quote(&f.to_string_lossy()), sh_quote(&line))]
        }
        None => vec!["/bin/zsh".into(), "-ilc".into(), line],
    }
}

/// Owner-only (private_write): .zshrc often exports tokens. Not passed as hc env, which hc keeps in a file anyone can read.
fn login_file() -> std::path::PathBuf {
    home().join("cache/login-env.sh")
}

const LOGIN_MARK: &[u8] = b"\nrinne-env\n";

/// What the login shell adds to or changes in `mine`, the environment it started with, as `export` lines. `raw`: the
/// shell's output, `LOGIN_MARK`, then `env -0`.
fn login_exports(raw: &[u8], mine: &HashMap<String, String>) -> Option<String> {
    let at = raw.windows(LOGIN_MARK.len()).position(|w| w == LOGIN_MARK)? + LOGIN_MARK.len();
    let mut out = String::new();
    for kv in raw[at..].split(|b| *b == 0).map(String::from_utf8_lossy) {
        let Some((k, v)) = kv.split_once('=') else { continue };
        let name = !k.is_empty() && !k.starts_with(|c: char| c.is_ascii_digit()) && k.chars().all(|c| c == '_' || c.is_ascii_alphanumeric());
        if name && !["PWD", "OLDPWD", "SHLVL", "_"].contains(&k) && mine.get(k).map(String::as_str) != Some(v) {
            out += &format!("export {k}={}\n", sh_quote(v));
        }
    }
    Some(out)
}

/// Save the login environment again, in the background, one at a time: at app start and after each start of Claude
/// Code, so a change to .zshrc reaches the session after next.
pub fn save_login_env() {
    use std::sync::atomic::{AtomicBool, Ordering};
    static BUSY: AtomicBool = AtomicBool::new(false);
    if BUSY.swap(true, Ordering::Relaxed) {
        return;
    }
    std::thread::spawn(|| {
        // From a bare start, as from Finder: not Rinne's own environment, which may come from a terminal (RINNE_*,
        // CLAUDECODE, …) and need not match the hc server's, which the session's shell starts from.
        let mut seed: HashMap<String, String> = ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR"].iter().filter_map(|k| Some((k.to_string(), std::env::var(k).ok()?))).collect();
        seed.extend([("PATH".to_string(), "/usr/bin:/bin:/usr/sbin:/sbin".to_string()), ("TERM".into(), "xterm-256color".into())]);
        let raw = std::process::Command::new("/bin/zsh").env_clear().envs(&seed).args(["-ilc", "printf '\\nrinne-env\\n'; /usr/bin/env -0"]).stdin(std::process::Stdio::null()).output();
        if let Some(s) = raw.ok().and_then(|o| login_exports(&o.stdout, &seed)) {
            let f = login_file();
            let _ = std::fs::create_dir_all(f.parent().unwrap()).map_err(|e| e.to_string()).and_then(|_| private_write(&f, s.as_bytes()));
        }
        BUSY.store(false, Ordering::Relaxed);
    });
}

/// Every tool call goes through the gate hook; secret paths are denied outright; awareness via SessionStart and
/// UserPromptSubmit (A7). `off`: Claude Code tool servers switched off in Connections (server keys), each denied
/// whole as `mcp__<key>`, so Rinne's sessions and bots can't use them; Claude Code elsewhere is untouched.
/// Theme "auto": Claude Code asks the terminal for its background, which hc answers with the colours Rinne shows
/// (term_display), and switches when they change, so it is light in a light terminal and dark in a dark one.
pub fn session_settings(hook: &Path, sessions: &Path, off: &[String]) -> Value {
    let s = sh_quote(&sessions.to_string_lossy());
    // A second wall behind the gate's own secret list (engine gate::secret_places).
    let mut deny: Vec<String> = ["~/.ssh/**", "~/.aws/**", "~/.gnupg/**", "~/.config/gh/**", "~/.netrc", "~/Rinne/vault/**", "~/Rinne/.vault-key", "~/Rinne/cache/**", "~/Rinne/schedules/**", "./.env*"]
        .iter().map(|p| format!("Read({p})")).collect();
    deny.push("Edit(./.env*)".into());
    deny.extend(off.iter().map(|k| format!("mcp__{k}")));
    json!({
        "hooks": {
            "PreToolUse": [{"matcher": "*", "hooks": [{"type": "command", "command": sh_quote(&hook.to_string_lossy()), "timeout": 86400}]}],
            "SessionStart": [{"hooks": [{"type": "command", "command": format!("{s} brief")}]}],
            "UserPromptSubmit": [{"hooks": [{"type": "command", "command": format!("{s} news")}]}]
        },
        "fileSuggestion": at_menu(sessions),
        "theme": "auto",
        // The user's own settings could turn hooks off, and the gate with them; these settings outrank theirs.
        "disableAllHooks": false,
        "permissions": {"deny": deny}
    })
}

/// Claude Code's @ menu: other sessions first (`@fea` offers feature-1), then this copy's files.
fn at_menu(sessions: &Path) -> Value {
    json!({"type": "command", "command": format!("{} files", sh_quote(&sessions.to_string_lossy()))})
}

/// A session started by an older Rinne has no @ menu of sessions: its settings file predates it, and Claude Code
/// doesn't read that file again. It does reread the copy's .claude/settings.local.json, so the menu goes there, added
/// to what the file holds, and only where git ignores that file (as Claude Code sets up), so it never gets committed.
pub fn menu_for_older_sessions(home: &Path, sessions: &Path) {
    for ws in Workspace::list(home) {
        for s in ws.active().unwrap_or_default().into_iter().filter(|s| s.kind != "shell") {
            let s = ws.session(&s.name);
            if std::fs::read_to_string(s.dir.join("settings.json")).map_or(true, |t| t.contains("fileSuggestion")) {
                continue;
            }
            // Not ignored, or tracked (check-ignore says no for a tracked file): leave it; Resume gives the menu.
            let ignored = std::process::Command::new("git").arg("-C").arg(&s.copy).args(["check-ignore", "-q", ".claude/settings.local.json"])
                .status().is_ok_and(|x| x.success());
            let local = s.copy.join(".claude/settings.local.json");
            let mut v = match std::fs::read(&local) {
                Err(_) => json!({}),
                Ok(b) => match serde_json::from_slice::<Value>(&b) { Ok(v) if v.is_object() => v, _ => continue }, // never clobber
            };
            if !ignored || v.get("fileSuggestion").is_some() {
                continue;
            }
            v["fileSuggestion"] = at_menu(sessions);
            let _ = std::fs::create_dir_all(s.copy.join(".claude"));
            let _ = private_write(&local, &serde_json::to_vec_pretty(&v).unwrap());
        }
    }
}

/// Rinne's sessions server plus the servers turned on in Connections.
pub fn mcp_config(sessions: &Path, env: &HashMap<String, String>, servers: serde_json::Map<String, Value>) -> Value {
    let mut servers = servers;
    servers.insert("sessions".into(), json!({"command": sessions, "args": ["mcp"], "env": env}));
    json!({"mcpServers": servers})
}

/// Owner-only file (0600): session config is not for other users on this Mac. Written whole or not at all.
fn private_write(p: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let tmp = p.with_extension("tmp");
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp).map_err(|e| e.to_string())?;
    f.write_all(bytes).and_then(|_| std::fs::rename(&tmp, p)).map_err(|e| e.to_string())
}

pub fn terminal_name(slug: &str, name: &str) -> String {
    format!("{slug}--{name}")
}

/// Write settings + MCP config into the session folder and start Claude Code in `cwd` through hc.
#[allow(clippy::too_many_arguments)]
pub async fn start_claude(st: &AppState, term: &str, dir: &Path, cwd: &Path, env: HashMap<String, String>, labels: HashMap<String, String>, extra: &[String], prompt: Option<&str>) -> Result<(), String> {
    start_claude_after(st, &[], term, dir, cwd, env, labels, extra, prompt).await
}

/// Claude Code asks once per folder whether to trust it and keeps the answer in its ~/.claude.json, under
/// `projects.<folder>`. Rinne's own folders (copies of repos the user added) are answered before it starts, so it never
/// asks there; any other folder still asks. Holds Claude Code's own lock on the file while writing. On any doubt nothing
/// is written, and the "Trust and continue" card is still there to answer.
async fn trust_own_folder(cwd: &Path) {
    let (Ok(dir), Ok(rinne)) = (cwd.canonicalize(), home().canonicalize()) else { return };
    let Some(config) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()).map(std::path::PathBuf::from).or_else(dirs::home_dir) else { return };
    let (Ok(file), Some(folder)) = (config.join(".claude.json").canonicalize(), dir.to_str()) else { return };
    if !dir.starts_with(&rinne) {
        return;
    }
    let lock = config.join(".claude.json.lock"); // proper-lockfile's: a folder beside the file
    for tries in 0.. {
        if std::fs::create_dir(&lock).is_ok() {
            break;
        }
        if tries == 20 {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    if let Some(out) = std::fs::read_to_string(&file).ok().and_then(|t| with_trusted(&t, folder)) {
        let _ = private_write(&file, out.as_bytes());
    }
    let _ = std::fs::remove_dir(&lock);
}

/// Claude Code's config text with `folder` added to `projects` as trusted, every other byte as it was. None when the
/// folder is already there, or the text is not laid out as Claude Code writes it (read back: only that entry may differ).
fn with_trusted(text: &str, folder: &str) -> Option<String> {
    let mut want: Value = serde_json::from_str(text).ok()?;
    if !want["projects"].is_object() || want["projects"].get(folder).is_some() {
        return None;
    }
    let entry = json!({"allowedTools": [], "mcpContextUris": [], "mcpServers": {}, "enabledMcpjsonServers": [], "disabledMcpjsonServers": [], "hasTrustDialogAccepted": true});
    const OPEN: &str = "\n  \"projects\": {";
    let at = text.find(OPEN)? + OPEN.len();
    let after = if text[at..].starts_with('}') { "\n  " } else { "," };
    let out = format!("{}\n    {}: {}{after}{}", &text[..at], serde_json::to_string(folder).ok()?, serde_json::to_string_pretty(&entry).ok()?.replace('\n', "\n    "), &text[at..]);
    want["projects"][folder] = entry;
    (serde_json::from_str::<Value>(&out).ok()? == want).then_some(out)
}

#[allow(clippy::too_many_arguments)]
async fn start_claude_after(st: &AppState, pre: &[String], term: &str, dir: &Path, cwd: &Path, env: HashMap<String, String>, labels: HashMap<String, String>, extra: &[String], prompt: Option<&str>) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let settings = dir.join("settings.json");
    let mcp = dir.join("mcp.json");
    let (servers, secrets) = crate::setup::mcp_servers();
    private_write(&settings, &serde_json::to_vec_pretty(&session_settings(&st.hook_bin, &st.sessions_bin, &crate::setup::tools_off())).unwrap())?;
    private_write(&mcp, &serde_json::to_vec_pretty(&mcp_config(&st.sessions_bin, &env, servers)).unwrap())?;
    let mut env = env;
    env.extend(secrets); // token values travel only in the process environment
    trust_own_folder(cwd).await;
    let hc = st.client().await?;
    let login = login_file();
    let argv = claude_argv(pre, &settings, &mcp, extra, prompt, login.is_file().then_some(login.as_path()));
    let run = hc.run(term, &argv, cwd, &labels, &env).await;
    save_login_env();
    match run {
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
    title: String,
    star: bool,
    archived: bool,
    /// "" | "unread" | "needs", until it is opened.
    mark: String,
    /// "" = Claude Code, "shell" = a plain terminal.
    kind: String,
    /// The bot whose session this is (its slug): it starts on the Bots page only.
    bot: Option<String>,
    /// When Claude Code last wrote this session's transcript (ms); None before its first turn.
    last_ms: Option<u128>,
    /// Claude Code's title for the conversation (/rename, else its own); "" before it has one.
    cc_title: String,
    /// Its git branch.
    branch: String,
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
    crate::activity::trust(&id, false);
    let workspaces: Vec<(String, Vec<String>)> = Workspace::list(&home()).into_iter()
        .map(|ws| { let names = ws.active().unwrap_or_default().into_iter().filter(|s| s.kind != "shell").map(|s| s.name).collect(); (ws.slug, names) }).collect();
    // The clicked session is answered; a failure on another one leaves its own card up to click.
    for other in same_question(&workspaces, &id, &terminals(&st).await.unwrap_or_default()) {
        if answer_trust(&other, &st).await.is_ok() {
            crate::activity::trust(&other, true);
        }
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
        let bots: Vec<String> = rinne_core::bots::list(&home()).into_iter().map(|b| b.slug).collect();
        for ws in Workspace::list(&home()) {
            let Ok(reg) = ws.registry() else { continue }; // one unreadable registry must not hide the rest
            let sessions = reg.sessions.iter().filter(|s| s.status != "discarded").map(|s| {
                let term = terminal_name(&ws.slug, &s.name);
                let t = terms.get(&term);
                let active = s.status == "active";
                let copy = ws.session(&s.name).copy;
                SessInfo {
                    last_ms: user_home.as_deref().and_then(|h| rinne_core::draft::last_activity_ms(h, &copy)),
                    cc_title: if s.kind == "shell" { String::new() } else { user_home.as_deref().and_then(|h| rinne_core::draft::claude_title(h, &copy)).unwrap_or_default() },
                    branch: s.branch(),
                    title: s.title.clone(), star: s.star, archived: s.archived, mark: s.mark.clone(), kind: s.kind.clone(),
                    bot: bots.iter().find(|b| rinne_core::bots::owns(&ws.slug, b, &bots, &s.name)).cloned(),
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
    crate::bots::let_project_go(&st, &ws).await?;
    let names: Vec<String> = ws.registry().map_err(|e| format!("{e:#}"))?.sessions.into_iter().map(|s| s.name).collect();
    let r = tauri::async_runtime::spawn_blocking(move || ws.detach(|p| crate::project::to_trash(p).map_err(anyhow::Error::msg))).await.map_err(|e| e.to_string())?;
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
        if model.len() > 64 || model.starts_with('-') || !model.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-') {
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

/// How a session starts: the New session form, its per-project and global defaults, and what Resume uses again.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StartOpts {
    /// "" = Claude Code, "shell" = a plain terminal.
    pub kind: String,
    pub model: String,
    pub effort: String,
    /// Claude Code's permission mode; "" or "default" leaves its own.
    pub mode: String,
    pub add_dirs: Vec<String>,
    pub chrome: Option<bool>,
    /// Words before `claude`, like `aws-vault exec work --`.
    pub pre: String,
    #[serde(skip_serializing)]
    pub prompt: String,
    #[serde(skip_serializing)]
    pub track: String,
    /// The new session's git branch; "" = rinne/<name>. Only when it is made.
    #[serde(skip_serializing)]
    pub branch: String,
}

/// The words that go before `claude`. Each is also quoted, so nothing here reaches the shell as syntax; the rest keeps
/// the line what it looks like: Claude Code with Rinne's approvals, started through another program.
fn pre_words(pre: &str) -> Result<Vec<String>, String> {
    if pre.chars().any(|c| c.is_control()) {
        return Err("The command before claude must be one line.".into());
    }
    let words: Vec<String> = pre.split(' ').filter(|w| !w.is_empty()).map(str::to_owned).collect();
    for (i, w) in words.iter().enumerate() {
        if w.len() > 200 || words.len() > 20 || !w.chars().all(|c| c.is_ascii_alphanumeric() || "@%+=:,./_-".contains(c)) {
            return Err(format!("The command before claude can't have {w:?}: use plain words (letters, digits and @ % + = : , . / _ -)."));
        }
        let low = w.to_lowercase();
        let program = low.rsplit('/').next().unwrap_or("");
        // A shell would take only its own words and drop Rinne's; another claude, or one of its flags, would start
        // without the approvals; these variables decide which claude starts and where its approvals go.
        let shell = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"].contains(&program);
        let var = low.split_once('=').is_some_and(|(k, _)| k.starts_with("rinne") || k.starts_with("claude") || k.starts_with("dyld") || ["home", "path", "shell", "zdotdir", "node_options", "bash_env", "env"].contains(&k));
        if shell || var || program == "claude" || low.contains("bypass") || low.contains("dangerously") || (i == 0 && (w.starts_with('-') || w.contains('='))) {
            return Err(format!("The command before claude can't have {w:?}: Rinne could not be sure its approvals still apply."));
        }
    }
    Ok(words)
}

/// A folder Claude Code may use besides the copy. Not the whole disk or home, and nothing around or inside Rinne's own
/// data, Claude Code's, or your keys.
fn extra_dir(d: &str, user_home: &Path, rinne: &Path) -> Result<String, String> {
    if d.chars().any(|c| c.is_control()) {
        return Err("A folder path has characters that are not allowed.".into());
    }
    let p = rinne_core::workspace::clean_path(d);
    let real = p.canonicalize().ok().filter(|r| p.is_absolute() && r.is_dir()).ok_or_else(|| format!("No folder at {d}. Choose one that exists, with its full path."))?;
    let closed = [rinne.to_path_buf(), user_home.join(".ssh"), user_home.join(".aws"), user_home.join(".claude"), user_home.join(".gnupg"), user_home.join("Library")];
    for c in closed {
        let c = c.canonicalize().unwrap_or(c);
        // macOS's disk ignores case, and canonicalize gives the case on disk.
        if real.starts_with(&c) || c.starts_with(&real) {
            return Err(format!("{d} can't be an extra folder: it holds, or is part of, Rinne's or Claude Code's data, your keys or your apps' data."));
        }
    }
    real.to_str().map(str::to_owned).ok_or_else(|| format!("{d} has a name Rinne can't pass on."))
}

/// (words before claude, arguments after it). Every value that reaches the shell line is checked here, also when it
/// was read back from disk. There is no way to bypass permissions through this.
fn start_args(o: &StartOpts, user_home: &Path, rinne: &Path) -> Result<(Vec<String>, Vec<String>), String> {
    if !["", "shell"].contains(&o.kind.as_str()) {
        return Err(format!("Unknown kind of session {:?}.", o.kind));
    }
    let mut a = model_args(&o.model, &o.effort)?;
    match o.mode.as_str() {
        "" | "default" => {}
        "manual" | "plan" | "acceptEdits" | "auto" | "dontAsk" => a.extend(["--permission-mode".to_string(), o.mode.clone()]),
        m => return Err(format!("Rinne does not start sessions with the permission mode {m:?}.")),
    }
    for d in &o.add_dirs {
        a.extend(["--add-dir".to_string(), extra_dir(d, user_home, rinne)?]);
    }
    match o.chrome {
        Some(true) => a.push("--chrome".into()),
        Some(false) => a.push("--no-chrome".into()),
        None => {}
    }
    Ok((pre_words(&o.pre)?, a))
}

/// settings.json's `session_defaults`, before it is saved: the same check as for a session that starts. They say how a
/// session starts, not what it does, so no prompt, track or kind.
pub fn check_defaults(v: &Value) -> Result<(), String> {
    let o: StartOpts = serde_json::from_value(v.clone()).map_err(|e| format!("Those defaults can't be used: {e}."))?;
    if !o.kind.is_empty() || !o.prompt.is_empty() || !o.track.is_empty() || !o.branch.is_empty() {
        return Err("Defaults can't have a first message, a track, a branch or a kind of session.".into());
    }
    checked(&o).map(|_| ())
}

pub fn checked(o: &StartOpts) -> Result<(Vec<String>, Vec<String>), String> {
    start_args(o, &dirs::home_dir().ok_or("macOS did not say where your home folder is.")?, &home())
}

/// `checked`, plus the project's attached folders through the same check.
fn all_args(ws: &Workspace, name: &str, o: &StartOpts) -> Result<(Vec<String>, Vec<String>), String> {
    with_attached(o, project_folders(ws, name, &home()), checked)
}

/// The project's attached folders, for its own sessions; a bot has its own list.
fn project_folders(ws: &Workspace, name: &str, home: &Path) -> Vec<String> {
    if rinne_core::insight::is_bot(home, &ws.slug, name) { vec![] } else { rinne_core::project::add_dir_args(ws) }
}

/// Where a session may keep the project's notes without asking: only when the project says so, and never a bot.
fn project_notes(ws: &Workspace, name: &str, home: &Path) -> Result<Option<std::path::PathBuf>, String> {
    if rinne_core::insight::is_bot(home, &ws.slug, name) { Ok(None) } else { rinne_core::project::free_notes_dir(ws).map_err(x) }
}

fn with_attached(o: &StartOpts, attached: Vec<String>, check: impl Fn(&StartOpts) -> Result<(Vec<String>, Vec<String>), String>) -> Result<(Vec<String>, Vec<String>), String> {
    check(o)?; // the form's own values first, so a message names the right thing
    let mut all = o.clone();
    for d in attached.into_iter().filter(|a| a != "--add-dir") {
        if !all.add_dirs.contains(&d) {
            all.add_dirs.push(d);
        }
    }
    check(&all).map_err(|e| format!("An attached folder of this project can't be used: {e} Remove it on the Overview tab."))
}

/// Where a session keeps what it was started with, so Resume starts it the same way.
const OPTS_FILE: &str = "session-options.json";
/// The same from an older Rinne: ["--model", "opus", …].
const ARGS_FILE: &str = "claude-args.json";

fn save_opts(dir: &Path, o: &StartOpts) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    private_write(&dir.join(OPTS_FILE), &serde_json::to_vec_pretty(o).unwrap())
}

fn read_opts(dir: &Path) -> Result<StartOpts, String> {
    if let Ok(b) = std::fs::read(dir.join(OPTS_FILE)) {
        return serde_json::from_slice(&b).map_err(|_| "The options this session was started with can't be read. Use Resume with options….".into());
    }
    let old: Vec<String> = std::fs::read(dir.join(ARGS_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let get = |k: &str| old.iter().position(|a| a == k).and_then(|i| old.get(i + 1)).cloned().unwrap_or_default();
    Ok(StartOpts { model: get("--model"), effort: get("--effort"), ..Default::default() })
}

fn x<E: std::fmt::Display>(e: E) -> String {
    format!("{e:#}")
}

/// Start (or start again) what a session runs, in its own copy. `more` comes after the checked arguments.
async fn launch(st: &AppState, ws: &Workspace, s: &Session, o: &StartOpts, more: &[String], prompt: Option<&str>) -> Result<String, String> {
    let (pre, mut extra) = all_args(ws, &s.name, o)?;
    extra.extend_from_slice(more);
    let slug = &ws.slug;
    let term = terminal_name(slug, &s.name);
    let mut env = HashMap::from([
        ("RINNE_HOME".to_string(), home().to_string_lossy().into_owned()),
        ("RINNE_WORKSPACE".to_string(), slug.to_string()),
        ("RINNE_SESSION".to_string(), s.name.clone()),
        ("RINNE_SESSION_DIR".to_string(), s.copy.to_string_lossy().into_owned()),
        ("RINNE_GATE_SOCK".to_string(), home().join("gate.sock").to_string_lossy().into_owned()),
    ]);
    let labels = HashMap::from([("app".to_string(), "rinne".to_string()), ("workspace".to_string(), slug.to_string()), ("session".to_string(), s.name.clone())]);
    // Off by default: then the hook has nothing to let through and every write there is an Inbox card.
    if let Some(d) = project_notes(ws, &s.name, &home())? {
        env.insert("RINNE_WRITE_ALSO".into(), d.to_string_lossy().into_owned());
    }
    if o.kind == "shell" {
        let hc = st.client().await?;
        return match hc.run(&term, &rinne_core::settings::shell_argv(&crate::setup::settings_get()), &s.copy, &labels, &HashMap::new()).await {
            Ok(_) => Ok(term),
            Err(e) => Err(st.fail(e).await),
        };
    }
    // Editor link (off by default): Claude Code finds Rinne's lock file by this port and connects by itself.
    if crate::ide::wanted(ws, &s.name) {
        env.insert("CLAUDE_CODE_SSE_PORT".into(), crate::ide::launching(&s.copy)?.to_string());
    }
    start_claude_after(st, &pre, &term, &s.dir, &s.copy, env, labels, &extra, prompt).await?;
    Ok(term)
}

/// New session from the form. Its first prompt, if any, is also its title.
#[tauri::command]
pub async fn session_new(slug: String, name: String, opts: StartOpts, st: State<'_, AppState>) -> Result<String, String> {
    let task: String = opts.prompt.trim().lines().next().unwrap_or("").chars().take(100).collect();
    start_session(&st, &slug, &name, &task, &opts).await
}

/// A new session in its own copy. `task` is its title, `opts.prompt` its first message.
pub async fn start_session(st: &AppState, slug: &str, name: &str, task: &str, opts: &StartOpts) -> Result<String, String> {
    valid_name(name).map_err(x)?;
    check_terminal(slug, name).map_err(x)?;
    rinne_core::bots::check_session_name(&home(), slug, name).map_err(x)?;
    let ws = Workspace::open(&home(), slug).map_err(x)?;
    all_args(&ws, name, opts)?; // before a copy is made for nothing
    let branch = opts.branch.trim();
    if !branch.is_empty() {
        rinne_core::workspace::check_branch(branch).map_err(x)?;
    }
    st.client().await?;
    let s = ws.new_session_on(name, task, branch).map_err(x)?;
    ws.edit(name, |r| (r.track, r.kind) = (opts.track.trim().into(), opts.kind.clone())).map_err(x)?;
    save_opts(&s.dir, opts)?;
    launch(st, &ws, &s, opts, &[], Some(&opts.prompt)).await
}

/// A new session that starts from this one's files and conversation. Both go on separately.
#[tauri::command]
pub async fn session_fork(slug: String, name: String, new_name: String, st: State<'_, AppState>) -> Result<String, String> {
    valid_name(&new_name).map_err(x)?;
    check_terminal(&slug, &new_name).map_err(x)?;
    rinne_core::bots::refuse_bot_session(&home(), &slug, &name).map_err(x)?;
    rinne_core::bots::check_session_name(&home(), &slug, &new_name).map_err(x)?;
    let ws = Workspace::open(&home(), &slug).map_err(x)?;
    let o = read_opts(&ws.session(&name).dir)?;
    if ws.record(&name).map_err(x)?.kind == "shell" {
        return Err("A plain terminal has no conversation to fork.".into());
    }
    let id = transcript(&ws, &name).and_then(|p| conversation_id(&p)).ok_or("This session has no conversation yet, so there is nothing to fork. Start a new session instead.")?;
    all_args(&ws, &new_name, &o)?;
    st.client().await?;
    let (w, n, from) = (ws.clone(), new_name.clone(), name.clone());
    let s = tauri::async_runtime::spawn_blocking(move || w.fork_session(&name, &n)).await.map_err(x)?.map_err(x)?;
    save_opts(&s.dir, &o)?;
    // Claude Code finds a conversation by its id in every worktree of the same repo, and each copy is one.
    let term = launch(&st, &ws, &s, &o, &["--resume".into(), id, "--fork-session".into()], None).await?;
    crate::activity::session(&slug, &new_name, "You", "forked", &format!("From {from}"));
    Ok(term)
}

/// Stop the session's program. Its copy, branch and conversation stay; Resume starts it again.
#[tauri::command]
pub async fn session_stop(slug: String, name: String, st: State<'_, AppState>) -> Result<(), String> {
    Workspace::open(&home(), &slug).and_then(|w| w.record(&name)).map_err(x)?;
    let hc = st.client().await?;
    match hc.kill(&terminal_name(&slug, &name)).await {
        Ok(()) => Ok(()),
        Err(e) => Err(st.fail(e).await),
    }
}

#[derive(Deserialize)]
pub struct Change {
    star: Option<bool>,
    archived: Option<bool>,
    title: Option<String>,
    track: Option<String>,
    /// "" clears it (the session was opened).
    mark: Option<String>,
}

#[tauri::command]
pub async fn session_edit(slug: String, name: String, change: Change, st: State<'_, AppState>) -> Result<(), String> {
    let line = |s: &Option<String>, max: usize| s.as_ref().map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect::<String>());
    let (title, track) = (line(&change.title, 120), line(&change.track, 200));
    if change.mark.as_deref().is_some_and(|m| !["", "unread", "needs"].contains(&m)) {
        return Err("Unknown mark.".into());
    }
    if change.archived == Some(true) && terminals(&st).await?.get(&terminal_name(&slug, &name)).is_some_and(|t| t.0 == "live") {
        return Err("Stop it first: an archived session is out of sight, so it must not keep working.".into());
    }
    let archived = change.archived;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    Workspace::open(&home(), &slug).and_then(|w| w.edit(&name, |s| {
        if let Some(v) = change.star { s.star = v }
        if let Some(v) = change.archived { s.archived = v }
        if let Some(v) = title { s.title = v }
        if let Some(v) = track { s.track = v }
        if let Some(v) = change.mark {
            if v.is_empty() { s.opened_ms = now }
            s.mark = v;
        }
    })).map_err(x)?;
    if let Some(on) = archived {
        crate::activity::session(&slug, &name, "You", if on { "archived" } else { "unarchived" }, "");
    }
    Ok(())
}

fn transcript(ws: &Workspace, name: &str) -> Option<std::path::PathBuf> {
    rinne_core::draft::latest_transcript(&dirs::home_dir()?, &ws.session(name).copy)
}

/// Claude Code's conversation id: its transcript's file name. It reaches a shell line, so nothing but a UUID passes.
fn conversation_id(transcript: &Path) -> Option<String> {
    let id = transcript.file_stem()?.to_str()?;
    (id.len() == 36 && id.bytes().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == b'-' } else { c.is_ascii_hexdigit() })).then(|| id.to_owned())
}

/// The session's newest transcript, for the messages view and Copy session id.
#[tauri::command(async)]
pub fn session_transcript(slug: String, name: String) -> Result<Option<String>, String> {
    let ws = Workspace::open(&home(), &slug).map_err(x)?;
    ws.record(&name).map_err(x)?;
    Ok(transcript(&ws, &name).map(|p| p.to_string_lossy().into_owned()))
}

/// The last lines on every live session's screen: (terminal, lines).
#[tauri::command]
pub async fn session_screens(st: State<'_, AppState>) -> Result<Vec<(String, Vec<String>)>, String> {
    let ours: Vec<String> = Workspace::list(&home()).into_iter().flat_map(|w| w.active().unwrap_or_default().into_iter().map(move |s| terminal_name(&w.slug, &s.name))).collect();
    let terms = terminals(&st).await?;
    let hc = st.client().await?;
    let mut out = vec![];
    for t in ours.into_iter().filter(|t| terms.get(t).is_some_and(|v| v.0 == "live")) {
        let text = hc.call("terminal.read", json!({"terminal": t})).await.ok().and_then(|v| v["text"].as_str().map(tail)).unwrap_or_default();
        out.push((t, text));
    }
    Ok(out)
}

fn tail(screen: &str) -> Vec<String> {
    let l: Vec<&str> = screen.lines().map(str::trim_end).filter(|l| !l.is_empty()).collect();
    l[l.len().saturating_sub(8)..].iter().map(|l| l.chars().take(160).collect()).collect()
}

#[derive(Serialize)]
pub struct Defaults {
    project: Option<StartOpts>,
    global: Option<StartOpts>,
    /// What this session was started with, for Resume with options….
    session: Option<StartOpts>,
}

const DEFAULTS_FILE: &str = "session-defaults.json";

/// Global ones are settings.json's `session_defaults`; a project's are in its folder.
#[tauri::command(async)]
pub fn session_defaults_get(slug: String, name: Option<String>) -> Result<Defaults, String> {
    let ws = Workspace::open(&home(), &slug).map_err(x)?;
    Ok(Defaults {
        project: std::fs::read(ws.dir.join(DEFAULTS_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()),
        global: serde_json::from_value(crate::setup::settings_get()["session_defaults"].clone()).ok(),
        session: match name {
            Some(n) => { ws.record(&n).map_err(x)?; read_opts(&ws.session(&n).dir).ok() }
            None => None,
        },
    })
}

/// None = use the global defaults again.
#[tauri::command(async)]
pub fn session_defaults_set(slug: String, opts: Option<StartOpts>) -> Result<(), String> {
    let p = Workspace::open(&home(), &slug).map_err(x)?.dir.join(DEFAULTS_FILE);
    if let Some(o) = &opts { checked(o)?; }
    private_write(&p, &serde_json::to_vec_pretty(&opts).unwrap())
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

/// Start a stopped session again in its own copy, continuing its last conversation (spec §4: Resume). `opts` = Resume
/// with options…: used now and kept for the next time.
#[tauri::command]
pub async fn session_resume(slug: String, name: String, opts: Option<StartOpts>, st: State<'_, AppState>) -> Result<String, String> {
    let ws = Workspace::open(&home(), &slug).map_err(x)?;
    let rec = ws.record(&name).map_err(x)?;
    rinne_core::bots::refuse_bot_session(&home(), &slug, &name).map_err(x)?;
    let s = ws.session(&name);
    if !s.copy.exists() {
        return Err(format!("{name} has no own copy any more."));
    }
    let mut o = match &opts { Some(o) => o.clone(), None => read_opts(&s.dir)? };
    o.kind = rec.kind; // a session stays what it is
    all_args(&ws, &name, &o).map_err(|e| if opts.is_some() { e } else { format!("{e} Use Resume with options… to change it.") })?;
    if let Ok(hc) = st.client().await {
        let _ = hc.kill(&terminal_name(&slug, &name)).await;
    }
    if opts.is_some() {
        save_opts(&s.dir, &o)?;
    }
    if rec.archived {
        ws.edit(&name, |r| r.archived = false).map_err(x)?;
    }
    launch(&st, &ws, &s, &o, &["--continue".into()], Some(&o.prompt)).await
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
    let rec = ws.record(&name).map_err(|e| format!("{e:#}"))?;
    let branch = rec.branch();
    git(&["push", "-u", "origin", &branch])?;
    let task = rec.task;
    let title = if task.is_empty() { format!("Work from session {name}") } else { task.lines().next().unwrap_or("").chars().take(70).collect() };
    let url = run(&gh.to_string_lossy(), &["pr", "create", "--head", &branch, "--base", &ws.base, "--title", &title, "--body", &format!("Opened from Rinne session `{name}`.")])?;
    crate::activity::session(&slug, &name, "You", "pull request", &url);
    Ok(url)
}

/// Ends the session and removes its own copy and branch. The UI confirms first: unmerged work is lost.
#[tauri::command]
pub async fn session_discard(slug: String, name: String, st: State<'_, AppState>) -> Result<(), String> {
    discard(&st, &slug, &name, "You", "").await
}

/// `who` and `why` go into Activity: you, or a schedule or flow tidying up its own old runs (keep.rs).
pub async fn discard(st: &AppState, slug: &str, name: &str, who: &str, why: &str) -> Result<(), String> {
    if let Ok(hc) = st.client().await {
        let term = terminal_name(slug, name);
        let _ = hc.kill(&term).await;
    }
    let ws = Workspace::open(&home(), slug).map_err(|e| format!("{e:#}"))?;
    ws.discard(name).map_err(|e| format!("{e:#}"))?;
    crate::activity::session(slug, name, who, "discarded", why);
    Ok(())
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
    fn sessions_from_an_older_rinne_get_the_at_menu_through_their_copys_local_settings() {
        let t = tempfile_dir("menu").canonicalize().unwrap();
        let home = t.join("Rinne");
        let git = |dir: &Path, a: &[&str]| assert!(std::process::Command::new("git").arg("-C").arg(dir).args(a).status().unwrap().success());
        let mut ws = vec![];
        for r in ["plain", "tracked"] {
            let repo = t.join(r);
            std::fs::create_dir_all(&repo).unwrap();
            rinne_core::workspace::init_repo(&repo).unwrap();
            if r == "plain" {
                std::fs::write(repo.join(".git/info/exclude"), ".claude/settings.local.json\n").unwrap();
            } else {
                std::fs::create_dir_all(repo.join(".claude")).unwrap();
                std::fs::write(repo.join(".claude/settings.local.json"), "{}").unwrap();
                git(&repo, &["add", "-f", ".claude/settings.local.json"]);
                git(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "local settings"]);
            }
            ws.push(Workspace::open_or_create(&home, &repo).unwrap());
        }
        let bin = Path::new("/A/bin/rinne-sessions");
        let start = |w: &Workspace, name: &str, current: bool| {
            let s = w.new_session(name, "").unwrap();
            let v = if current { session_settings(Path::new("/A/bin/rinne-hook"), bin, &[]) } else { json!({"hooks": {}}) };
            std::fs::write(s.dir.join("settings.json"), v.to_string()).unwrap();
            s.copy.join(".claude/settings.local.json")
        };
        let old = start(&ws[0], "old", false);
        std::fs::create_dir_all(old.parent().unwrap()).unwrap();
        std::fs::write(&old, r#"{"permissions": {"allow": ["Bash(ls)"]}}"#).unwrap();
        let new = start(&ws[0], "new", true);
        let in_git = start(&ws[1], "old-too", false);

        menu_for_older_sessions(&home, bin);
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&old).unwrap()).unwrap();
        assert_eq!(v["fileSuggestion"]["command"], "'/A/bin/rinne-sessions' files");
        assert_eq!(v["permissions"]["allow"][0], "Bash(ls)", "what was there stays");
        assert!(!new.exists(), "a session started by this Rinne has it in its own settings");
        assert_eq!(std::fs::read_to_string(&in_git).unwrap(), "{}", "a file git tracks is never changed");
    }

    #[test]
    fn a_session_without_a_turn_is_woken_only_when_its_input_box_shows() {
        let rule = "─".repeat(40);
        // A new session at its prompt (as hc reads it: a no-break space after ❯).
        let fresh = format!(" ▝▝   ▝▝   ~/Rinne/workspaces/n8n/sessions/feature-1/copy\n{rule}\n❯\u{a0}Try \"fix typecheck errors\"\n{rule}\n   no-branch  Opus 5.5\n");
        assert!(input_box(&fresh));
        // Never the folder-trust question: Enter there answers "No, exit".
        assert!(!input_box(" Quick safety check: Is this a project you created or one you trust?\n\n ❯ No, exit\n   Yes, I trust this folder\n"));
        assert!(!input_box(&format!("{fresh} Quick safety check\n ❯ No, exit\n   Yes, I trust this folder\n")));
        // Nor another question, nor a screen still starting.
        assert!(!input_box(&format!("{rule}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n")));
        assert!(!input_box(" ▐▛███▜▌   Claude Code v2.1.336\n"));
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
    fn own_folder_is_added_as_trusted_and_the_rest_of_claude_json_stays_byte_for_byte() {
        let f = "/Users/me/Rinne/workspaces/a/sessions/b \"c\"/copy";
        let text = "{\n  \"zeta\": 1,\n  \"projects\": {\n    \"/x\": {\n      \"hasTrustDialogAccepted\": true\n    }\n  },\n  \"alpha\": [\n    2\n  ]\n}";
        let out = with_trusted(text, f).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["projects"][f]["hasTrustDialogAccepted"], true);
        assert_eq!(v["projects"]["/x"]["hasTrustDialogAccepted"], true);
        let entry_end = out.find("\n    },\n    \"/x\"").unwrap() + "\n    },".len();
        assert_eq!(format!("{}{}", &out[..text.find("\"projects\": {").unwrap() + 13], &out[entry_end..]), text);
        // Empty projects, as a fresh Claude Code writes it.
        let empty = with_trusted("{\n  \"projects\": {}\n}", f).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&empty).unwrap()["projects"][f]["hasTrustDialogAccepted"], true);
        assert!(empty.ends_with("    }\n  }\n}"));
        // Already known: left as it is. Not laid out as Claude Code writes it: left alone.
        assert!(with_trusted(&out, f).is_none());
        assert!(with_trusted("{\"projects\":{}}", f).is_none());
        assert!(with_trusted("{\n  \"projects\": []\n}", f).is_none());
        assert!(with_trusted("not json", f).is_none());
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
    fn start_options_pass_only_the_allow_list() {
        let t = tempfile_dir("opts");
        let (uh, rinne) = (t.join("home"), t.join("home/Rinne"));
        for d in ["home/Rinne/workspaces", "home/.ssh/keys", "home/code/a b", "home/.claude", "home/.gnupg", "home/Library/Keychains"] { std::fs::create_dir_all(t.join(d)).unwrap(); }
        std::os::unix::fs::symlink(uh.join(".ssh"), uh.join("code/link")).unwrap();
        std::fs::write(uh.join("code/file"), "").unwrap();
        let go = |o: StartOpts| start_args(&o, &uh, &rinne);
        let d = StartOpts::default;
        assert_eq!(go(d()).unwrap(), (vec![], vec![]));
        assert_eq!(go(StartOpts { mode: "default".into(), ..d() }).unwrap(), (vec![], vec![]));
        for m in ["plan", "acceptEdits", "auto", "dontAsk"] {
            assert_eq!(go(StartOpts { mode: m.into(), ..d() }).unwrap().1, ["--permission-mode", m]);
        }
        for m in ["bypassPermissions", "bypass", "BypassPermissions", "plan; ls", "plan\n", "-p", "--dangerously-skip-permissions", "$(id)"] {
            assert!(go(StartOpts { mode: m.into(), ..d() }).is_err(), "{m}");
        }
        for m in ["opus;id", "$(id)", "opus\nid", "--dangerously-skip-permissions", "-x", "a b", "`id`", "a'b"] {
            assert!(go(StartOpts { model: m.into(), ..d() }).is_err(), "model {m}");
            assert!(go(StartOpts { effort: m.into(), ..d() }).is_err(), "effort {m}");
        }
        assert!(go(StartOpts { kind: "codex".into(), ..d() }).is_err());
        assert_eq!(go(StartOpts { chrome: Some(false), ..d() }).unwrap().1, ["--no-chrome"]);

        assert_eq!(go(StartOpts { pre: "aws-vault exec  p --".into(), ..d() }).unwrap().0, ["aws-vault", "exec", "p", "--"]);
        assert_eq!(go(StartOpts { pre: "env AWS_PROFILE=dev@x".into(), ..d() }).unwrap().0, ["env", "AWS_PROFILE=dev@x"]);
        for p in ["a; b", "a && b", "a | b", "$(id)", "`id`", "a\nb", "a > f", "'a'", "a\\b", "~/x", "a*", "-c x", "A=1 b", "sh -c", "/bin/zsh -c", "env bash", "claude", "/opt/bin/claude --model x", "foo --dangerously-skip-permissions",
            "foo bypassPermissions", "env RINNE_SESSION_DIR=/", "env CLAUDE_CONFIG_DIR=/x", "env PATH=/x", "env HOME=/x", "é"] {
            assert!(go(StartOpts { pre: p.into(), ..d() }).is_err(), "pre {p:?}");
        }

        let dir = |p: &str| go(StartOpts { add_dirs: vec![p.into()], ..d() });
        let ok = uh.join("code/a b").canonicalize().unwrap().to_string_lossy().into_owned();
        assert_eq!(dir(&ok).unwrap().1, ["--add-dir".to_string(), ok.clone()]);
        let at = |s: &str| uh.join(s).to_string_lossy().into_owned();
        for p in ["/", "relative", "-x", "--add-dir", "/no/such; id", &at(""), &at("Rinne"), &at("Rinne/workspaces"), &at(".ssh"), &at(".ssh/keys"), &at(".claude"), &at(".gnupg"), &at("Library"), &at("Library/Keychains"), &at("code/link"), &at("code/file"), &at("code/../.ssh"), &format!("{ok}\n/")] {
            assert!(dir(p).is_err(), "dir {p:?}");
        }
    }

    #[test]
    fn attached_folders_pass_the_same_check() {
        let t = tempfile_dir("attached");
        for d in ["home/.ssh", "home/Rinne", "work", "more"] { std::fs::create_dir_all(t.join(d)).unwrap(); }
        let at = |s: &str| t.join(s).canonicalize().unwrap().to_string_lossy().into_owned();
        let o = StartOpts { add_dirs: vec![at("work")], ..Default::default() };
        let go = |dirs: &[String]| with_attached(&o, dirs.iter().flat_map(|d| ["--add-dir".to_string(), d.clone()]).collect(), |o| start_args(o, &t.join("home"), &t.join("home/Rinne")));
        assert_eq!(go(&[]).unwrap().1, ["--add-dir".to_string(), at("work")]);
        assert_eq!(go(&[at("work"), at("more")]).unwrap().1, ["--add-dir".to_string(), at("work"), "--add-dir".into(), at("more")]);
        assert!(go(&[at("home/.ssh")]).unwrap_err().contains("attached folder"));
        assert!(go(&["--dangerously-skip-permissions".into()]).is_err());
    }

    #[test]
    fn project_folders_and_notes_are_for_sessions_not_bots() {
        let t = tempfile_dir("bots").canonicalize().unwrap();
        let (home, repo) = (t.join("Rinne"), t.join("lantern"));
        for d in [&home, &repo, &t.join("other")] { std::fs::create_dir_all(d).unwrap(); }
        std::fs::write(repo.join("a"), "").unwrap();
        rinne_core::workspace::init_repo(&repo).unwrap();
        let ws = Workspace::open_or_create(&home, &repo).unwrap();
        rinne_core::project::change(&ws, |s| { s.free_notes = true; s.folders.push(t.join("other")); Ok(()) }).unwrap();
        let b = rinne_core::bots::Bot { slug: "helper".into(), name: "Helper".into(), role: "Helps".into(), job: "Help".into(), repo: repo.to_string_lossy().into_owned(), ..Default::default() };
        rinne_core::bots::save(&home, &b, None, true).unwrap();
        let bot = rinne_core::bots::session_base("lantern", "helper");
        assert_eq!(project_folders(&ws, "fix", &home), ["--add-dir".to_string(), t.join("other").to_string_lossy().into_owned()]);
        assert_eq!(project_notes(&ws, "fix", &home).unwrap().unwrap(), ws.dir.canonicalize().unwrap().join("project"));
        for n in [bot.clone(), format!("{bot}-2")] {
            assert!(project_folders(&ws, &n, &home).is_empty() && project_notes(&ws, &n, &home).unwrap().is_none(), "{n}");
        }
    }

    #[test]
    fn saved_defaults_get_the_same_check_as_a_session() {
        assert!(check_defaults(&json!({"model": "opus", "mode": "plan", "chrome": null, "from_the_future": 1})).is_ok());
        for bad in [json!({"mode": "bypassPermissions"}), json!({"pre": "a; b"}), json!({"model": "--x"}), json!({"add_dirs": ["/"]}), json!({"kind": "shell"}), json!({"prompt": "hi"}), json!({"chrome": "yes"})] {
            assert!(check_defaults(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn options_on_disk_are_checked_again_and_old_files_still_load() {
        let t = tempfile_dir("disk");
        std::fs::write(t.join(ARGS_FILE), r#"["--model","opus","--effort","high","--dangerously-skip-permissions"]"#).unwrap();
        let o = read_opts(&t).unwrap();
        assert_eq!(start_args(&o, &t, &t.join("r")).unwrap().1, ["--model", "opus", "--effort", "high"]);
        std::fs::write(t.join(OPTS_FILE), r#"{"model":"opus","mode":"bypassPermissions","from_the_future":1}"#).unwrap();
        assert!(start_args(&read_opts(&t).unwrap(), &t, &t.join("r")).is_err());
        std::fs::write(t.join(OPTS_FILE), "{").unwrap();
        assert!(read_opts(&t).is_err());
        let o = StartOpts { mode: "plan".into(), prompt: "secret plan".into(), chrome: Some(true), ..Default::default() };
        save_opts(&t, &o).unwrap();
        let text = std::fs::read_to_string(t.join(OPTS_FILE)).unwrap();
        assert!(!text.contains("secret plan"), "the first prompt is sent once, not kept for Resume");
        assert_eq!(read_opts(&t).unwrap(), StartOpts { prompt: String::new(), ..o });
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(t.join(OPTS_FILE)).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn fork_takes_only_a_real_conversation_id() {
        let id = "0a1b2c3d-1111-2222-3333-444455556666";
        assert_eq!(conversation_id(Path::new(&format!("/x/{id}.jsonl"))).as_deref(), Some(id));
        for bad in ["agent-1", "--help", "0a1b2c3d-1111-2222-3333-44445555666;", "0a1b2c3d-1111-2222-3333-44445555$(i)"] {
            assert_eq!(conversation_id(Path::new(&format!("/x/{bad}.jsonl"))), None, "{bad}");
        }
    }

    #[test]
    fn marks_come_from_what_changed() {
        assert_eq!(mark_for(Some("working"), "done", false), Some("unread"));
        assert_eq!(mark_for(Some("done"), "done", true), None);
        assert_eq!(mark_for(Some("working"), "blocked", false), Some("needs"));
        assert_eq!(mark_for(Some("blocked"), "blocked", false), None);
        assert_eq!(mark_for(None, "trust", false), Some("needs"));
        assert_eq!(mark_for(None, "done", true), Some("unread")); // finished while Rinne was closed
        assert_eq!(mark_for(None, "done", false), None);
        assert_eq!(mark_for(Some("idle"), "working", false), None);
    }

    #[test]
    fn screens_show_their_last_lines() {
        assert_eq!(tail("a\n\n  b  \n\n"), ["a", "  b"]);
        assert_eq!(tail(&(0..20).map(|i| format!("{i}\n")).collect::<String>()).first().map(String::as_str), Some("12"));
        assert_eq!(tail("\n"), Vec::<String>::new());
    }

    fn tempfile_dir(n: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("rinne-sess-{n}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn claude_starts_through_login_shell_with_settings_mcp_and_task() {
        let a = claude_argv(&[], Path::new("/r/s 1/settings.json"), Path::new("/r/mcp.json"), &["--model".into(), "sonnet".into()], Some("Fix #451: it's broken"), None);
        assert_eq!(a[..2], ["/bin/zsh", "-ilc"]);
        assert_eq!(a[2], "unset CLAUDECODE CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SESSION_ID; exec claude --setting-sources user --settings '/r/s 1/settings.json' --mcp-config '/r/mcp.json' '--model' 'sonnet' -- 'Fix #451: it'\\''s broken'");
        let pre = ["aws-vault".to_string(), "exec".into(), "p".into(), "--".into()];
        assert!(claude_argv(&pre, Path::new("/s"), Path::new("/m"), &[], Some("-x"), None)[2].ends_with("exec 'aws-vault' 'exec' 'p' '--' claude --setting-sources user --settings '/s' --mcp-config '/m' -- '-x'"));
        assert!(!claude_argv(&[], Path::new("/s"), Path::new("/m"), &[], Some("  "), None).last().unwrap().ends_with("'  '"));
    }

    #[test]
    fn saved_login_env_starts_claude_without_zshrc_and_falls_back_when_it_cannot_find_it() {
        let line = claude_argv(&[], Path::new("/s"), Path::new("/m"), &[], None, None).remove(2);
        let a = claude_argv(&[], Path::new("/s"), Path::new("/m"), &[], None, Some(Path::new("/h/login env.sh")));
        assert_eq!(a[..2], ["/bin/zsh", "-c"]);
        assert_eq!(a[2], format!(". '/h/login env.sh'; command -v 'claude' >/dev/null || exec /bin/zsh -ilc {}; {line}", sh_quote(&line)));
        let pre = ["aws-vault".to_string(), "exec".into(), "p".into(), "--".into()];
        assert!(claude_argv(&pre, Path::new("/s"), Path::new("/m"), &[], None, Some(Path::new("/f")))[2].contains("command -v 'aws-vault' "));
    }

    #[test]
    fn login_env_keeps_only_what_the_login_shell_added_or_changed() {
        let mine = HashMap::from([("HOME".to_string(), "/Users/me".to_string()), ("PATH".into(), "/usr/bin".into()), ("RINNE_SESSION".into(), "x".into())]);
        let raw = b"hello from zshrc\n\nrinne-env\nHOME=/Users/me\0PATH=/opt/homebrew/bin:/usr/bin\0RINNE_SESSION=x\0TOKEN=it's\0PWD=/\0SHLVL=2\0_=/usr/bin/env\0BAD-NAME=1\0MULTI=a\nb\0";
        assert_eq!(login_exports(raw, &mine).unwrap(), "export PATH='/opt/homebrew/bin:/usr/bin'\nexport TOKEN='it'\\''s'\nexport MULTI='a\nb'\n");
        assert_eq!(login_exports(b"zsh: no env", &mine), None);
    }

    #[test]
    fn settings_install_gate_and_awareness_hooks_and_secret_denies() {
        let v = session_settings(Path::new("/A/bin/rinne-hook"), Path::new("/A/bin/rinne-sessions"), &["claude_ai_Google_Drive".into()]);
        assert_eq!(v["hooks"]["PreToolUse"][0]["matcher"], "*");
        assert_eq!(v["hooks"]["PreToolUse"][0]["hooks"][0]["command"], "'/A/bin/rinne-hook'");
        assert_eq!(v["hooks"]["SessionStart"][0]["hooks"][0]["command"], "'/A/bin/rinne-sessions' brief");
        assert_eq!(v["hooks"]["UserPromptSubmit"][0]["hooks"][0]["command"], "'/A/bin/rinne-sessions' news");
        assert_eq!(v["fileSuggestion"]["command"], "'/A/bin/rinne-sessions' files");
        assert_eq!(v["theme"], "auto");
        assert_eq!(v["disableAllHooks"], false);
        let deny = v["permissions"]["deny"].to_string();
        for p in ["~/.ssh/**", "~/.aws/**", "~/Rinne/vault/**", ".env"] {
            assert!(deny.contains(p), "{p} missing from {deny}");
        }
        assert!(deny.contains("\"mcp__claude_ai_Google_Drive\""), "{deny}");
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
        let mut before: Option<HashMap<String, String>> = None;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let st = app.state::<AppState>();
            let Ok(hc) = st.client().await else { continue };
            let Ok(list) = hc.call("terminal.list", json!({})).await else { continue };
            let names = |keep: &dyn Fn(&Value) -> bool| -> Vec<String> {
                list["terminals"].as_array().into_iter().flatten().filter(|t| keep(t)).filter_map(|t| t["name"].as_str().map(str::to_owned)).collect()
            };
            // Idle before its first turn: at its prompt, or on the folder-trust question. Its screen decides (below).
            let fresh = names(&|t| t["state"] == "live" && activity(&t["status"]).as_deref() == Some("idle") && t["turn"].as_u64().unwrap_or(0) == 0);
            let at_prompt = [names(&|t| at_prompt(&t["state"], &t["status"], &t["turn"])), fresh.clone()].concat();
            let mut now: HashMap<String, String> = list["terminals"].as_array().into_iter().flatten().filter(|t| t["state"] == "live")
                .filter_map(|t| Some((t["name"].as_str()?.to_owned(), activity(&t["status"])?))).collect();
            // A call waiting for approval looks like "working" to hc.
            for p in crate::gate::gate_list(app.state()) {
                now.insert(p.session, "blocked".into());
            }
            let old = before.replace(now.clone());
            let due = tauri::async_runtime::spawn_blocking(move || {
                let mut due = vec![];
                let user_home = dirs::home_dir().unwrap_or_default();
                for ws in Workspace::list(&home()) {
                    for s in ws.active().unwrap_or_default() {
                        if s.kind == "shell" { continue; } // never type into, or mark, a plain terminal
                        let term = terminal_name(&ws.slug, &s.name);
                        if let Some(a) = now.get(&term) {
                            let was = old.as_ref().and_then(|o| o.get(&term)).map(String::as_str);
                            let newer = was.is_none() && a == "done" && s.opened_ms > 0
                                && rinne_core::draft::last_activity_ms(&user_home, &ws.session(&s.name).copy).is_some_and(|t| t > s.opened_ms as u128);
                            // A reply of only [[no-update]] is not news.
                            let quiet = || rinne_core::draft::latest_transcript(&user_home, &ws.session(&s.name).copy).and_then(|p| std::fs::read_to_string(p).ok()).is_some_and(|t| rinne_core::schedule::quiet_reply(&t));
                            if let Some(m) = mark_for(was, a, newer).filter(|m| *m != s.mark && !(*m == "unread" && quiet())) {
                                let _ = ws.edit(&s.name, |r| r.mark = m.into());
                            }
                        }
                        if !at_prompt.contains(&term) { continue; }
                        if let Some(n) = ws.wake_needed(&s.name) { due.push((term, n)); }
                    }
                }
                due
            }).await.unwrap_or_default();
            for (term, n) in due {
                if woken.get(&term) == Some(&n) { continue; }
                if fresh.contains(&term) {
                    let screen = hc.call("terminal.read", json!({"terminal": &term})).await.ok().and_then(|v| v["text"].as_str().map(str::to_owned));
                    if !screen.is_some_and(|s| input_box(&s)) { continue; }
                }
                if hc.call("terminal.send", json!({"terminal": term, "text": "You have a new message from another session (Rinne)."})).await.is_ok() {
                    woken.insert(term, n);
                }
            }
        }
    });
}

/// Waiting at its prompt: hc says "done" after a turn, and "idle" once the user has seen it or after an
/// interrupted turn. "idle" with turn 0 can be the folder-trust question, so it needs a finished turn.
pub fn at_prompt(state: &Value, status: &Value, turn: &Value) -> bool {
    let s = status["state"].as_str().or(status.as_str());
    state == "live" && (s == Some("done") || (s == Some("idle") && turn.as_u64().unwrap_or(0) > 0))
}

/// A session that hasn't had a turn yet sits at its prompt when Claude Code's input box shows: a ❯ line between two
/// rules. Not on the folder-trust question, where Enter would answer "No, exit" and close the session.
fn input_box(screen: &str) -> bool {
    let rule = |l: &str| l.trim().chars().count() > 10 && l.trim().chars().all(|c| c == '─');
    let lines: Vec<&str> = screen.lines().collect();
    trust_keys(screen).is_none() && lines.windows(3).any(|w| rule(w[0]) && w[1].starts_with('❯') && rule(w[2]))
}

/// The mark a session gets when its activity goes from `was` (None: not seen yet in this run of Rinne) to `now`.
/// `newer`: it wrote something after you last opened it.
fn mark_for(was: Option<&str>, now: &str, newer: bool) -> Option<&'static str> {
    match now {
        "blocked" | "trust" if was != Some(now) => Some("needs"),
        "done" if was == Some("working") || (was.is_none() && newer) => Some("unread"),
        _ => None,
    }
}
