//! M7: environment checks, example workflow, app settings, Connections (MCP servers + Keychain tokens), quick task.

use crate::loops::{home, which};
use rinne_core::workflow::{CaseRow, Workflow};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

fn e<E: std::fmt::Display>(x: E) -> String {
    format!("{x:#}")
}

fn shell(cmd: &str) -> Option<String> {
    let o = std::process::Command::new("/bin/zsh").args(["-ilc", cmd]).output().ok()?;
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

fn settings_path() -> PathBuf {
    home().join("settings.json")
}

#[tauri::command]
pub fn settings_get() -> Value {
    fs::read(settings_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_else(|| json!({}))
}

#[tauri::command]
pub fn settings_set(key: String, value: Value) -> Result<(), String> {
    let mut s = settings_get();
    s[key] = value;
    fs::create_dir_all(home()).map_err(e)?;
    fs::write(settings_path(), serde_json::to_vec_pretty(&s).unwrap()).map_err(e)
}

const EXAMPLE_WORKFLOW: &str = "# Issue triage\n\nInputs: {{Issue}}\n\n## Task\nSuggest labels for this issue on example/lantern:\n\n{{Issue}}\n\n## Steps\n1. Read the issue\n2. Pick labels from the repo's list\n\n## Rules\n";

/// Copy the bundled example (60 invented issues, 20 sealed as holdout) into ~/Rinne/workflows/issue-triage.
#[tauri::command(async)]
pub fn example_add(app: AppHandle) -> Result<String, String> {
    let src = app.path().resource_dir().map_err(e)?.join("defaults/issue-triage");
    let read = |f: &str| fs::read_to_string(src.join(f)).map_err(|x| format!("Example file {f} is missing: {x}"));
    let rows: Vec<CaseRow> = read("cases.jsonl")?.lines().filter(|l| !l.trim().is_empty()).map(serde_json::from_str).collect::<Result<_, _>>().map_err(e)?;
    let wf = Workflow::scaffold(&home(), "issue-triage", &read("instructions.md")?, EXAMPLE_WORKFLOW).map_err(e)?;
    wf.add_cases(&read("score.py")?, &rows, 20, &crate::loops::vault_key()?).map_err(e)?;
    Ok("issue-triage".into())
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Server {
    pub name: String,
    /// A command line (stdio server) or an http(s) URL.
    pub target: String,
    pub enabled: bool,
    /// Env var the server reads its token from; the token itself lives in the Keychain (service Rinne).
    #[serde(default)]
    pub token_env: String,
    #[serde(default)]
    pub has_token: bool,
}

fn servers_path() -> PathBuf {
    home().join("connections.json")
}

pub fn servers() -> Vec<Server> {
    fs::read(servers_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn token_entry(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("Rinne", &format!("mcp:{name}")).map_err(e)
}

#[tauri::command(async)]
pub fn connections_list() -> Vec<Server> {
    servers().into_iter().map(|mut s| { s.has_token = token_entry(&s.name).and_then(|t| t.get_password().map_err(e)).is_ok(); s }).collect()
}

/// Add or replace a server. `token`, when given, goes to the Keychain and is never written to disk.
#[tauri::command(async)]
pub fn connections_save(server: Server, token: Option<String>) -> Result<(), String> {
    if server.name.trim().is_empty() || !server.name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Name: letters, digits, - or _, like github.".into());
    }
    if server.name == "sessions" {
        return Err("sessions is Rinne's own server; pick another name.".into());
    }
    if server.target.trim().is_empty() {
        return Err("Command or URL is empty.".into());
    }
    let mut all = servers();
    all.retain(|s| s.name != server.name);
    all.push(Server { has_token: false, ..server.clone() });
    fs::create_dir_all(home()).map_err(e)?;
    fs::write(servers_path(), serde_json::to_vec_pretty(&all).unwrap()).map_err(e)?;
    if let Some(t) = token.filter(|t| !t.trim().is_empty()) {
        token_entry(&server.name)?.set_password(t.trim()).map_err(e)?;
    }
    Ok(())
}

#[tauri::command]
pub fn connections_remove(name: String) -> Result<(), String> {
    let mut all = servers();
    all.retain(|s| s.name != name);
    fs::write(servers_path(), serde_json::to_vec_pretty(&all).unwrap()).map_err(e)?;
    let _ = token_entry(&name).and_then(|t| t.delete_credential().map_err(e));
    Ok(())
}

/// Enabled servers as mcp.json entries, plus the token values to put in the session's environment. The file only
/// holds `${RINNE_T_<NAME>}` references (Claude Code expands them; verified), so no token is ever written to disk.
pub fn mcp_servers() -> (serde_json::Map<String, Value>, HashMap<String, String>) {
    let mut m = serde_json::Map::new();
    let mut secrets = HashMap::new();
    for s in servers().into_iter().filter(|s| s.enabled) {
        let var = format!("RINNE_T_{}", s.name.to_uppercase().replace('-', "_"));
        let token = token_entry(&s.name).and_then(|t| t.get_password().map_err(e)).ok();
        if let Some(t) = token.clone() {
            secrets.insert(var.clone(), t);
        }
        let v = if s.target.starts_with("http://") || s.target.starts_with("https://") {
            let headers = if token.is_some() { json!({"Authorization": format!("Bearer ${{{var}}}")}) } else { json!({}) };
            json!({"type": "http", "url": s.target, "headers": headers})
        } else {
            let env = if token.is_some() && !s.token_env.is_empty() { json!({ s.token_env.clone(): format!("${{{var}}}") }) } else { json!({}) };
            json!({"command": "/bin/zsh", "args": ["-ilc", format!("exec {}", s.target)], "env": env})
        };
        m.insert(s.name, v);
    }
    (m, secrets)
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
    let o = std::process::Command::new("/bin/zsh").args(["-ilc", "gh auth status 2>&1"]).output();
    let text = o.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    let detail = text.lines().filter(|l| l.contains("Logged in") || l.contains("account")).map(|l| l.trim().trim_start_matches('✓').trim().to_owned()).collect::<Vec<_>>().join("\n");
    GitHub { installed: true, signed_in: text.contains("Logged in"), detail }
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

#[derive(Serialize)]
pub struct Context {
    workspace: String,
    repo: String,
    files: Vec<String>,
}

/// Project context per repo: the files every session reads at start (Claude Code loads CLAUDE.md itself).
#[tauri::command(async)]
pub fn project_context() -> Vec<Context> {
    rinne_core::workspace::Workspace::list(&home()).into_iter().map(|w| Context {
        files: ["CLAUDE.md", "AGENTS.md", "CONTRIBUTING.md", ".github/CONTRIBUTING.md"].iter().filter(|f| w.repo.join(f).exists()).map(|f| f.to_string()).collect(),
        workspace: w.slug, repo: w.repo.to_string_lossy().into_owned(),
    }).collect()
}
