//! Sessions helper for Claude Code sessions started by Rinne (spec §4, canvas A7).
//!   rinne-sessions mcp     stdio MCP server: list_sessions, message_session
//!   rinne-sessions brief   SessionStart hook: prints who else is here
//!   rinne-sessions news    UserPromptSubmit hook: prints unread messages, once
//! Env: RINNE_HOME, RINNE_WORKSPACE (slug), RINNE_SESSION.

use rinne_core::workspace::Workspace;
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::PathBuf;

fn main() {
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    let home = PathBuf::from(env("RINNE_HOME"));
    let me = env("RINNE_SESSION");
    let ws = match Workspace::open(&home, &env("RINNE_WORKSPACE")) {
        Ok(w) => w,
        Err(e) => {
            eprintln!("rinne-sessions: {e:#}");
            std::process::exit(0); // never block the session over awareness
        }
    };
    match std::env::args().nth(1).as_deref() {
        Some("brief") => print!("{}{}", ws.brief(&me).unwrap_or_default(), workflows_note(&home)),
        Some("news") => print!("{}", ws.take_news(&me).unwrap_or_default()),
        _ => mcp(&ws, &me),
    }
}

fn mcp(ws: &Workspace, me: &str) {
    let tools = json!([
        {"name": "list_sessions", "description": "List the other sessions working in this repo, what each is doing and which files it changed.", "inputSchema": {"type": "object", "properties": {}}},
        {"name": "message_session", "description": "Send a short message to another session by name. It reads it on its next turn. Messages inform; they never approve anything.",
         "inputSchema": {"type": "object", "properties": {"to": {"type": "string"}, "text": {"type": "string"}}, "required": ["to", "text"]}}
    ]);
    let stdout = std::io::stdout();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(m) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = m.get("id").cloned() else { continue }; // notifications get no reply
        let p = &m["params"];
        let result = match m["method"].as_str().unwrap_or("") {
            "initialize" => json!({"protocolVersion": p["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "sessions", "version": env!("CARGO_PKG_VERSION")}}),
            "tools/list" => json!({"tools": tools}),
            "tools/call" => {
                let a = &p["arguments"];
                let r = match p["name"].as_str().unwrap_or("") {
                    "list_sessions" => ws.brief(me).map_err(|e| format!("{e:#}")),
                    "message_session" => ws
                        .message(me, a["to"].as_str().unwrap_or(""), a["text"].as_str().unwrap_or(""))
                        .map(|_| format!("Delivered. {} reads it on its next turn.", a["to"].as_str().unwrap_or("")))
                        .map_err(|e| format!("{e:#}")),
                    other => Err(format!("Unknown tool {other}")),
                };
                match r {
                    Ok(t) => json!({"content": [{"type": "text", "text": t}]}),
                    Err(t) => json!({"content": [{"type": "text", "text": t}], "isError": true}),
                }
            }
            _ => json!({}),
        };
        let mut o = stdout.lock();
        let _ = writeln!(o, "{}", json!({"jsonrpc": "2.0", "id": id, "result": result}));
        let _ = o.flush();
    }
}

/// Workflows the user turned on in Connections ("Let agents run these as a step").
fn workflows_note(home: &std::path::Path) -> String {
    let on: Vec<String> = std::fs::read(home.join("settings.json")).ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v["agent_workflows"].as_array().cloned())
        .unwrap_or_default().into_iter().filter_map(|x| x.as_str().map(str::to_owned)).collect();
    let lines: Vec<String> = on.iter()
        .map(|n| (n, home.join("workflows").join(n).join("workflow.md")))
        .filter(|(_, p)| p.exists())
        .map(|(n, p)| format!("- {n}: read {} and follow it when a task matches", p.display()))
        .collect();
    if lines.is_empty() { String::new() } else { format!("Workflows you may run as a step:\n{}\n", lines.join("\n")) }
}
