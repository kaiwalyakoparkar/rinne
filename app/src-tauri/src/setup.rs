//! M7: environment checks, example workflow, app settings, Connections (MCP servers), quick task.
//! Rinne stores no tokens: a server that needs one reads it from an environment variable your shell already sets.

use crate::loops::{home, which};
use rinne_core::harness::{self as hx, Draft, Practice};
use rinne_core::workflow::Workflow;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

fn e<E: std::fmt::Display>(x: E) -> String {
    format!("{x:#}")
}

/// Run a command with the user's login PATH, without starting an interactive shell each time.
fn shell(cmd: &str) -> Option<String> {
    let mut c = std::process::Command::new("/bin/sh");
    c.args(["-c", cmd]);
    if let Some(p) = crate::loops::login_path() {
        c.env("PATH", p);
    }
    let o = c.output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).trim().to_owned())
}

#[derive(Serialize)]
pub struct EnvCheck {
    claude_found: bool,
    claude_version: Option<String>,
    claude_signed_in: bool,
    python_found: bool,
    python_version: Option<String>,
    python_ok: bool,
}

/// Never reads a token: sign-in is checked with `claude auth status`, which only reports whether one exists (A14).
#[tauri::command(async)]
pub fn env_check() -> EnvCheck {
    let claude = which("claude");
    let status = claude.as_ref().and_then(|_| shell("claude auth status --json"));
    let py = which("python3");
    let pyv = py.as_ref().and_then(|_| shell("python3 -c 'import sys; print(\"%d.%d\" % sys.version_info[:2])'"));
    let ok = pyv.as_deref().and_then(|v| v.split_once('.')).and_then(|(a, b)| Some((a.parse::<u32>().ok()?, b.lines().last()?.parse::<u32>().ok()?))).is_some_and(|(a, b)| a > 3 || (a == 3 && b >= 10));
    EnvCheck {
        claude_found: claude.is_some(),
        claude_version: claude.as_ref().and_then(|_| shell("claude --version")).and_then(|s| s.lines().last().map(str::to_owned)),
        claude_signed_in: status.and_then(|s| serde_json::from_str::<Value>(s.lines().skip_while(|l| !l.trim_start().starts_with('{')).collect::<Vec<_>>().join("\n").as_str()).ok()).is_some_and(|v| v["loggedIn"] == true),
        python_found: py.is_some(),
        python_version: pyv.and_then(|s| s.lines().last().map(str::to_owned)),
        python_ok: ok,
    }
}

#[tauri::command]
pub fn settings_get() -> Value {
    rinne_core::settings::read(&home()).unwrap_or_else(|_| json!({}))
}

/// Shells a plain terminal may use.
#[tauri::command(async)]
pub fn settings_shells() -> Vec<String> {
    rinne_core::settings::shells()
}

static SETTINGS: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// One key; null goes back to its default. Every other key in the file stays.
#[tauri::command(async)]
pub fn settings_set(key: String, value: Value, app: AppHandle) -> Result<(), String> {
    if key == "session_defaults" && !value.is_null() {
        crate::sessions::check_defaults(&value)?;
    }
    if key == "claude_tools_off" && !value.is_null() && !value.as_array().is_some_and(|a| a.iter().all(|k| k.as_str().is_some_and(valid_key))) {
        return Err("Tools switched off: each is a server name of letters, digits, - or _.".into());
    }
    {
        let _g = SETTINGS.lock().unwrap();
        rinne_core::settings::set(&home(), &key, value).map_err(e)?;
    }
    if key == "keys" {
        crate::native::reload_menu(&app)?;
    }
    Ok(())
}

/// The onboarding example: the same Harness job as "Try it with 20 sample issues" (the issues starting point and its
/// 20 invented issues, the newest 4 set aside), not practised yet. `name` and `job` come in the user's language. A
/// job that is already there is returned as it is.
#[tauri::command(async)]
pub fn example_add(name: String, job: String) -> Result<String, String> {
    let slug = rinne_core::bots::slugify(&name);
    if !slug.is_empty() && Workflow::open(&home(), &slug).is_ok() {
        return Ok(slug);
    }
    let tp = hx::templates().into_iter().find(|t| t.id == "issues").ok_or("The sample issues are missing from this build.")?;
    let d = Draft {
        name, job, template: tp.id, instructions: tp.instructions, answer_kind: tp.answer_kind, choices: tp.choices, examples: tp.sample.unwrap_or_default(), check: tp.check,
        practice: Practice { preset: "normal".into(), ask_each: true, model: None, coach_model: None }, from_session: None, from_chat: None, step: None,
    };
    hx::create(&home(), &crate::loops::vault_key()?, &d).map_err(e)
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Server {
    pub name: String,
    /// A command line (stdio server) or an http(s) URL.
    pub target: String,
    pub enabled: bool,
    /// Env var with the server's token, set in your own shell (e.g. GITHUB_TOKEN). Rinne never reads or stores it.
    #[serde(default)]
    pub token_env: String,
}

fn servers_path() -> PathBuf {
    home().join("connections.json")
}

pub fn servers() -> Vec<Server> {
    fs::read(servers_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

#[tauri::command]
pub fn connections_list() -> Vec<Server> {
    servers()
}

/// Add or replace a server.
#[tauri::command(async)]
pub fn connections_save(server: Server) -> Result<(), String> {
    if server.name.trim().is_empty() || !server.name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Name: letters, digits, - or _, like github.".into());
    }
    if server.name == "sessions" {
        return Err("Name: sessions is Rinne's own tool; pick another name.".into());
    }
    if server.target.trim().is_empty() {
        return Err("How to start it is empty. Give a command or a web address.".into());
    }
    let mut all = servers();
    all.retain(|s| s.name != server.name);
    if !server.token_env.is_empty() && !server.token_env.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_') {
        return Err("The key's name uses capitals, digits and _ only, like GITHUB_TOKEN.".into());
    }
    all.push(server.clone());
    fs::create_dir_all(home()).map_err(unsaved)?;
    rinne_core::bots::write_private(&servers_path(), &serde_json::to_vec_pretty(&all).unwrap()).map_err(unsaved)
}

fn unsaved(x: impl std::fmt::Display) -> String {
    format!("Could not save the list of tools ({x}). Check that Rinne's folder can be written, then try again.")
}

#[tauri::command(async)]
pub fn connections_remove(name: String) -> Result<(), String> {
    let mut all = servers();
    all.retain(|s| s.name != name);
    rinne_core::bots::write_private(&servers_path(), &serde_json::to_vec_pretty(&all).unwrap()).map_err(unsaved)
}

/// Enabled servers as mcp.json entries. A token is only ever a `${VAR}` reference that Claude Code expands from the
/// session's own environment (your login shell), so no token passes through Rinne or lands in a file.
pub fn mcp_servers() -> (serde_json::Map<String, Value>, HashMap<String, String>) {
    let mut m = serde_json::Map::new();
    for s in servers().into_iter().filter(|s| s.enabled) {
        let var = (!s.token_env.is_empty()).then(|| format!("${{{}}}", s.token_env));
        let v = if s.target.starts_with("http://") || s.target.starts_with("https://") {
            let headers = var.map(|v| json!({"Authorization": format!("Bearer {v}")})).unwrap_or_else(|| json!({}));
            json!({"type": "http", "url": s.target, "headers": headers})
        } else {
            let env = var.map(|v| json!({ s.token_env.clone(): v })).unwrap_or_else(|| json!({}));
            json!({"command": "/bin/zsh", "args": ["-ilc", format!("exec {}", s.target)], "env": env})
        };
        m.insert(s.name, v);
    }
    (m, HashMap::new())
}

/// Home's "Quick task": a one-shot answer, no tools, nothing written.
#[tauri::command]
pub async fn quick_task(prompt: String) -> Result<String, String> {
    let claude = which("claude").ok_or("Claude Code (`claude`) is not on your PATH.")?;
    let out = tokio::process::Command::new(claude)
        .arg("-p").arg(&prompt).args(["--no-session-persistence", "--strict-mcp-config", "--setting-sources", "", "--tools", ""])
        .current_dir(home_dir_or_tmp())
        .envs(crate::loops::login_path().map(|p| ("PATH", p)))
        .output().await.map_err(e)?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    if !out.status.success() || text.is_empty() {
        return Err(format!("Claude Code gave no answer: {}", String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("")));
    }
    Ok(text)
}

/// One tool server Claude Code itself has (from `claude mcp list`). `where_` is only a URL's host or a command's
/// program name: never a path, query string or argument, which can carry keys.
#[derive(Clone, Serialize, PartialEq, Debug)]
pub struct ClaudeTool {
    name: String,
    /// "claude.ai", "plugin" or "yours".
    source: &'static str,
    /// "ready", "sign_in", "failed" or "unknown".
    status: &'static str,
    #[serde(rename = "where")]
    where_: String,
    /// The name exactly as `claude mcp list` gives it ("claude.ai Google Drive", "plugin:x:y").
    raw: String,
    /// How Claude Code names this server in its tool names (`mcp__<key>__<tool>`): see `server_key`.
    key: String,
}

/// Claude Code's server key: the name with every character other than A-Z a-z 0-9 _ - made `_` ("claude.ai Google
/// Drive" -> claude_ai_Google_Drive, "plugin:context-mode:context-mode" -> plugin_context-mode_context-mode).
fn server_key(raw: &str) -> String {
    raw.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' }).collect()
}

fn valid_key(k: &str) -> bool {
    !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Claude Code tool servers switched off for Rinne's sessions and bots (Connections), as server keys.
pub fn tools_off() -> Vec<String> {
    settings_get()["claude_tools_off"].as_array().into_iter().flatten().filter_map(|k| k.as_str().filter(|k| valid_key(k)).map(str::to_owned)).collect()
}

#[derive(Clone, Serialize)]
pub struct ClaudeTools {
    /// false: `claude` is not on the PATH.
    found: bool,
    tools: Vec<ClaudeTool>,
    /// Seconds since Claude Code was asked (a kept answer is up to 10 minutes old): the page's "Checked N min ago".
    age_s: u64,
}

/// `claude mcp list` lines: `name: target - <status>`. Lines of another shape (its "Checking…" header) are skipped,
/// and so is everything from its "MCP config diagnostics" part on.
fn parse_mcp_list(text: &str) -> Vec<ClaudeTool> {
    text.lines().take_while(|l| !l.starts_with("MCP config diagnostics")).filter_map(|l| {
        let (raw, rest) = l.split_once(": ")?;
        let (target, status) = rest.split_once(" - ")?;
        let (source, name) = if let Some(n) = raw.strip_prefix("claude.ai ") {
            ("claude.ai", n)
        } else if let Some(rest) = raw.strip_prefix("plugin:") {
            ("plugin", rest.split_once(':').map_or(rest, |(_, n)| n))
        } else {
            ("yours", raw)
        };
        let target = target.trim().trim_end_matches("(HTTP)").trim_end_matches("(SSE)").trim();
        let where_ = match target.split_once("://") {
            Some((_, rest)) => rest.split(['/', '?', '#']).next().unwrap_or("").rsplit('@').next().unwrap_or("").to_owned(),
            None => target.split_whitespace().next().unwrap_or("").rsplit('/').next().unwrap_or("").to_owned(),
        };
        let s = status.to_lowercase();
        let status = if s.contains("connected") { "ready" } else if s.contains("auth") { "sign_in" } else if s.contains("fail") { "failed" } else { "unknown" };
        Some(ClaudeTool { name: name.trim().to_owned(), source, status, where_, raw: raw.to_owned(), key: server_key(raw) })
    }).collect()
}

static CLAUDE_TOOLS: tokio::sync::Mutex<Option<(std::time::Instant, ClaudeTools)>> = tokio::sync::Mutex::const_new(None);

/// The tool servers Claude Code has on its own (claude.ai connectors, plugins, the user's), which Rinne's sessions and
/// bots also load. `claude mcp list` takes about 20 s, so an answer is kept 10 minutes; `fresh` asks again.
#[tauri::command]
pub async fn connections_claude(fresh: bool) -> Result<ClaudeTools, String> {
    let asked = std::time::Instant::now();
    let mut cache = CLAUDE_TOOLS.lock().await; // one `claude mcp list` at a time
    if let Some((at, v)) = cache.as_ref() {
        // A fresh ask that waited for one already running takes its answer.
        if *at >= asked || (!fresh && at.elapsed() < std::time::Duration::from_secs(600)) {
            return Ok(ClaudeTools { age_s: at.elapsed().as_secs(), ..v.clone() });
        }
    }
    let Some(claude) = which("claude") else { return Ok(ClaudeTools { found: false, tools: vec![], age_s: 0 }) };
    let mut cmd = tokio::process::Command::new(claude);
    cmd.args(["mcp", "list"]).current_dir(home_dir_or_tmp()).envs(crate::loops::login_path().map(|p| ("PATH", p)));
    for k in ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID"] {
        cmd.env_remove(k);
    }
    cmd.stdin(std::process::Stdio::null()).kill_on_drop(true);
    let out = tokio::time::timeout(std::time::Duration::from_secs(45), cmd.output()).await.map_err(|_| "Claude Code did not answer within 45 seconds. Press Check again in a minute.")?.map_err(|x| format!("Could not start Claude Code ({x}). Check that claude runs in a terminal, then press Check again."))?;
    if !out.status.success() {
        return Err("Claude Code could not list its tools. Run claude mcp list in a terminal to see why.".into());
    }
    let v = ClaudeTools { found: true, tools: parse_mcp_list(&String::from_utf8_lossy(&out.stdout)), age_s: 0 };
    *cache = Some((std::time::Instant::now(), v.clone()));
    Ok(v)
}

fn home_dir_or_tmp() -> PathBuf {
    let h = home();
    if fs::create_dir_all(&h).is_ok() { h } else { Path::new("/tmp").to_path_buf() }
}

#[derive(Serialize)]
pub struct GitHub {
    installed: bool,
    signed_in: bool,
    /// "Logged in to github.com account <name>" lines from `gh auth status`; never the token.
    detail: String,
}

#[tauri::command(async)]
pub fn github_status() -> GitHub {
    let Some(_) = which("gh") else { return GitHub { installed: false, signed_in: false, detail: String::new() } };
    // gh prints its status on stderr and exits 1 when signed out, so read both and ignore the code.
    let mut c = std::process::Command::new("/bin/sh");
    c.args(["-c", "gh auth status 2>&1"]);
    if let Some(p) = crate::loops::login_path() { c.env("PATH", p); }
    let text = c.output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    let detail = gh_account(&text).map(|a| format!("Signed in as {a}")).unwrap_or_default();
    GitHub { installed: true, signed_in: text.contains("Logged in"), detail }
}

/// The account name from `gh auth status`: the active one when gh lists several ("Logged in to github.com account
/// NAME (keyring)", then "- Active account: true"; older gh says "as NAME").
fn gh_account(text: &str) -> Option<String> {
    let mut first = None;
    let mut last = None;
    for l in text.lines() {
        if let Some(i) = l.find("Logged in to") {
            let rest = &l[i..];
            last = rest.split_once(" account ").or_else(|| rest.split_once(" as ")).and_then(|(_, r)| r.split_whitespace().next()).map(str::to_owned);
            first = first.or(last.clone());
        } else if l.contains("Active account: true") && last.is_some() {
            return last;
        }
    }
    first
}

/// Opens `gh auth login` in a terminal the Connections screen shows; the GitHub CLI handles the sign-in.
#[tauri::command]
pub async fn github_login(st: tauri::State<'_, crate::AppState>) -> Result<String, String> {
    let hc = st.client().await?;
    let term = "rinne--github-login";
    let _ = hc.kill(term).await;
    let labels = HashMap::from([("app".to_string(), "rinne".to_string())]);
    hc.run(term, &["/bin/zsh".into(), "-ilc".into(), "gh auth login --web; echo; echo 'You can close this.'; sleep 600".into()], &home_dir_or_tmp(), &labels, &HashMap::new())
        .await
        .map_err(e)?;
    Ok(term.into())
}

/// Leaving Connections closes the GitHub sign-in terminal.
#[tauri::command]
pub async fn github_login_close(st: tauri::State<'_, crate::AppState>) -> Result<(), String> {
    let _ = st.client().await?.kill("rinne--github-login").await;
    Ok(())
}

const TOOLS_TERM: &str = "rinne--claude-tools";

/// Claude Code in a terminal the Connections page shows, to sign in (`mcp`: straight on its /mcp screen, where a
/// tool server is signed in to or its trouble shown). Started like every Claude Code Rinne starts: through
/// `start_claude`, so the gate hook sees each tool call. Runs in Rinne's folder; free writes only in an empty
/// scratch folder.
#[tauri::command]
pub async fn connections_term(mcp: bool, st: tauri::State<'_, crate::AppState>) -> Result<String, String> {
    let hc = st.client().await?;
    let _ = hc.kill(TOOLS_TERM).await;
    let dir = home().join("connections");
    let work = dir.join("work");
    fs::create_dir_all(&work).map_err(e)?;
    let env = HashMap::from([
        ("RINNE_HOME".to_string(), home().to_string_lossy().into_owned()),
        ("RINNE_SESSION".to_string(), "connections".to_string()),
        ("RINNE_SESSION_DIR".to_string(), work.to_string_lossy().into_owned()),
        ("RINNE_GATE_SOCK".to_string(), home().join("gate.sock").to_string_lossy().into_owned()),
    ]);
    let labels = HashMap::from([("app".to_string(), "rinne".to_string())]);
    crate::sessions::start_claude(&st, TOOLS_TERM, &dir, &home_dir_or_tmp(), env, labels, &[], mcp.then_some("/mcp")).await?;
    Ok(TOOLS_TERM.into())
}

/// Done: close that terminal.
#[tauri::command]
pub async fn connections_term_close(st: tauri::State<'_, crate::AppState>) -> Result<(), String> {
    let _ = st.client().await?.kill(TOOLS_TERM).await;
    Ok(())
}

#[derive(Serialize)]
pub struct Context {
    workspace: String,
    repo: String,
    files: Vec<String>,
    /// The repo's CLAUDE.md, whole path, when there is one (Library's Plans opens it by this).
    doc: Option<String>,
}

/// Project context per repo: the files every session reads at start (Claude Code loads CLAUDE.md itself). `repo` has
/// the home folder as `~`.
#[tauri::command(async)]
pub fn project_context() -> Vec<Context> {
    let user = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    rinne_core::workspace::Workspace::list(&home()).into_iter().map(|w| Context {
        files: ["CLAUDE.md", "AGENTS.md", "CONTRIBUTING.md", ".github/CONTRIBUTING.md"].iter().filter(|f| w.repo.join(f).exists()).map(|f| f.to_string()).collect(),
        repo: match w.repo.strip_prefix(&user) {
            Ok(r) if !user.as_os_str().is_empty() => Path::new("~").join(r).to_string_lossy().into_owned(),
            _ => w.repo.to_string_lossy().into_owned(),
        },
        doc: w.repo.join("CLAUDE.md").exists().then(|| w.repo.join("CLAUDE.md").to_string_lossy().into_owned()),
        workspace: w.slug,
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::{gh_account, parse_mcp_list, server_key, valid_key};

    #[test]
    fn server_keys_follow_claude_codes_tool_names() {
        assert_eq!(server_key("claude.ai Google Drive"), "claude_ai_Google_Drive");
        assert_eq!(server_key("claude.ai HyperFrames by HeyGen"), "claude_ai_HyperFrames_by_HeyGen");
        assert_eq!(server_key("plugin:context-mode:context-mode"), "plugin_context-mode_context-mode");
        assert_eq!(server_key("plugin:marketing:google calendar"), "plugin_marketing_google_calendar");
        assert_eq!(server_key("tokensave"), "tokensave");
        assert_eq!(server_key("my.tool/v2 (beta)!"), "my_tool_v2__beta__");
        assert_eq!(server_key("\u{e9}"), "_");
        assert!(valid_key("plugin_context-mode_context-mode") && !valid_key("a b") && !valid_key("") && !valid_key("x*"));
        let t = parse_mcp_list("claude.ai Google Drive: https://drive.example.com/mcp - \u{2714} Connected\n");
        assert_eq!((t[0].raw.as_str(), t[0].key.as_str(), t[0].name.as_str()), ("claude.ai Google Drive", "claude_ai_Google_Drive", "Google Drive"));
    }

    #[test]
    fn mcp_list_lines_become_names_sources_states_and_bare_places() {
        let text = "Checking MCP server health...\n\n\
            claude.ai Slack: https://mcp.slack.com/mcp - ✔ Connected\n\
            claude.ai Gmail: https://gmail.example.com/mcp?key=s3cret&x=1 - ! Needs authentication\n\
            plugin:context7:context7: npx -y @upstash/context7-mcp --api-key s3cret - ✔ Connected\n\
            local: /Users/kai/bin/tool serve --token s3cret - ✗ Failed to connect\n\
            old: node /x/y.js - ✘ Failed to connect\n\
            api: https://user:pw@api.example.com:8443/v1/mcp (HTTP) - ✔ Connected\n\
            my:odd: uvx thing - ⏸ Paused\n\
            plugin:work:google calendar:  (HTTP) - - Not configured\n\
            tokensave: /opt/bin/tokensave serve - ✘ Failed to connect — CONNECTION_CLOSED: Connection closed\n\n\
            MCP config diagnostics ⚠\n\
            Location: /Users/kai/.claude.json\n\
            ghost: [Warning] something - else\n";
        let got: Vec<_> = parse_mcp_list(text).into_iter().map(|t| (t.name, t.source, t.status, t.where_)).collect();
        let want = [
            ("Slack", "claude.ai", "ready", "mcp.slack.com"),
            ("Gmail", "claude.ai", "sign_in", "gmail.example.com"),
            ("context7", "plugin", "ready", "npx"),
            ("local", "yours", "failed", "tool"),
            ("old", "yours", "failed", "node"),
            ("api", "yours", "ready", "api.example.com:8443"),
            ("my:odd", "yours", "unknown", "uvx"),
            ("google calendar", "plugin", "unknown", ""),
            ("tokensave", "yours", "failed", "tokensave"),
        ];
        assert_eq!(got, want.map(|(a, b, c, d)| (a.to_string(), b, c, d.to_string())));
        assert!(!format!("{got:?}").contains("s3cret") && !format!("{got:?}").contains("pw"));
        assert!(parse_mcp_list("No MCP servers configured. Use `claude mcp add` to add a server.\n").is_empty());
    }

    #[test]
    fn gh_account_picks_the_active_name_and_drops_the_rest() {
        let one = "github.com\n  ✓ Logged in to github.com account kai (keyring)\n  - Active account: true\n  - Git operations protocol: https\n";
        assert_eq!(gh_account(one).as_deref(), Some("kai"));
        let two = "  ✓ Logged in to github.com account work (keyring)\n  - Active account: false\n  ✓ Logged in to github.com account kai (keyring)\n  - Active account: true\n";
        assert_eq!(gh_account(two).as_deref(), Some("kai"));
        assert_eq!(gh_account("  ✓ Logged in to github.com as old (oauth_token)\n").as_deref(), Some("old"));
        assert_eq!(gh_account("You are not logged into any GitHub hosts.\n"), None);
    }
}
