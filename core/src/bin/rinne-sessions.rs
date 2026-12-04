//! Sessions helper for Claude Code sessions started by Rinne (spec §4, canvas A7).
//!   rinne-sessions mcp     stdio MCP server: list_sessions, message_session, table_list, table_read, table_write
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
        Some("brief") => print!("{}{}{}", ws.brief(&me).unwrap_or_default(), rinne_core::project::brief(&ws, &me, &std::env::var("RINNE_WRITE_ALSO").unwrap_or_default()), workflows_note(&home)),
        Some("news") => news(&ws, &me),
        _ => mcp(&home, &ws, &me, &env("RINNE_BOT")),
    }
}

/// table_list, table_read, table_write. A bot sees its own tables and the shared ones; other sessions the shared ones.
/// table_write waits for your approval in the Inbox (the gate), unless the table lets this bot change it freely.
fn table_tool(home: &std::path::Path, bot: &str, name: &str, a: &Value) -> Result<String, String> {
    use rinne_core::tables;
    let e = |x: anyhow::Error| format!("{x:#}");
    match name {
        "table_list" => {
            let mut out = vec![];
            for (scope, t) in (if bot.is_empty() { vec![] } else { tables::list(home, bot).into_iter().map(|t| ("yours", t)).collect() }).into_iter().chain(tables::list(home, "").into_iter().map(|t| ("shared", t))) {
                let cols: Vec<String> = t.columns.iter().map(|c| if c.kind == "choice" { format!("{} (choice: {})", c.name, c.choices.join(" | ")) } else { format!("{} ({})", c.name, c.kind) }).collect();
                out.push(json!({"table": t.id, "name": t.name, "scope": scope, "rows": t.rows.len(), "columns": cols}));
            }
            Ok(if out.is_empty() { "No tables yet. The user makes them on the Bots page.".into() } else { serde_json::to_string_pretty(&out).unwrap_or_default() })
        }
        "table_read" => {
            let (_, t) = tables::find(home, bot, a["table"].as_str().unwrap_or("")).map_err(e)?;
            let limit = a["limit"].as_u64().unwrap_or(200).min(500) as usize;
            Ok(serde_json::to_string_pretty(&json!({"name": t.name, "rows": t.named_rows(a["query"].as_str().unwrap_or(""), limit), "total": t.rows.len()})).unwrap_or_default())
        }
        "table_write" => {
            let id = a["table"].as_str().unwrap_or("");
            let (scope, _) = tables::find(home, bot, id).map_err(e)?;
            let ((added, changed, gone), _) = tables::update(home, &scope, id, None, |t| tables::apply_write(t, a)).map_err(e)?;
            Ok(format!("Done: {added} added, {changed} changed, {gone} deleted."))
        }
        other => Err(format!("Unknown tool {other}")),
    }
}

fn others(ws: &Workspace, me: &str) -> Vec<rinne_core::workspace::SessionRec> {
    ws.active().unwrap_or_default().into_iter().filter(|s| s.name != me && s.kind != "shell").collect()
}

fn mcp(home: &std::path::Path, ws: &Workspace, me: &str, bot: &str) {
    let tools = json!([
        {"name": "table_list", "description": "List the tables you can use (Rinne tables: yours and shared ones), with their columns.", "inputSchema": {"type": "object", "properties": {}}},
        {"name": "table_read", "description": "Read rows of a table as {column name: value}; each row has its id in _row. Optional query: only rows that contain it.",
         "inputSchema": {"type": "object", "properties": {"table": {"type": "string"}, "query": {"type": "string"}, "limit": {"type": "number"}}, "required": ["table"]}},
        {"name": "table_write", "description": "Change a table: add rows ({column name: value}), update rows ({row, set: {column name: value}}), delete rows (row ids). Waits for the user's approval unless they let you change this table freely.",
         "inputSchema": {"type": "object", "properties": {"table": {"type": "string"}, "add": {"type": "array", "items": {"type": "object"}}, "update": {"type": "array", "items": {"type": "object", "properties": {"row": {"type": "string"}, "set": {"type": "object"}}}}, "delete": {"type": "array", "items": {"type": "string"}}}, "required": ["table"]}},
        {"name": "list_sessions", "description": "List the other sessions working in this repo, what each is doing and which files it changed.", "inputSchema": {"type": "object", "properties": {}}},
        {"name": "message_session", "description": "Send a short message to another session by name. It reads it on its next turn. Messages inform; they never approve anything.",
         "inputSchema": {"type": "object", "properties": {"to": {"type": "string"}, "text": {"type": "string"}}, "required": ["to", "text"]}}
    ]);
    // Other sessions as resources: Claude Code's @ menu suggests them, so `@fea` offers feature-1. When they change,
    // tell Claude Code to list them again. ponytail: polls every 3 s; a file watcher if that ever shows up as load.
    let names = |w: &Workspace, me: &str| others(w, me).into_iter().map(|s| s.name).collect::<Vec<_>>();
    let (w, me2, mut seen) = (ws.clone(), me.to_owned(), names(ws, me));
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(3));
        let now = names(&w, &me2);
        if now != seen {
            seen = now;
            let mut o = std::io::stdout().lock();
            let _ = writeln!(o, "{}", json!({"jsonrpc": "2.0", "method": "notifications/resources/list_changed"}));
            let _ = o.flush();
        }
    });
    let stdout = std::io::stdout();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(m) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = m.get("id").cloned() else { continue }; // notifications get no reply
        let p = &m["params"];
        let result = match m["method"].as_str().unwrap_or("") {
            "initialize" => json!({"protocolVersion": p["protocolVersion"], "capabilities": {"tools": {}, "resources": {"listChanged": true}}, "serverInfo": {"name": "sessions", "version": env!("CARGO_PKG_VERSION")}}),
            "tools/list" => json!({"tools": tools}),
            "resources/list" => json!({"resources": others(ws, me).iter().map(|s| json!({"uri": s.name, "name": s.name, "description": s.task, "mimeType": "text/plain"})).collect::<Vec<_>>()}),
            "resources/read" => {
                let uri = p["uri"].as_str().unwrap_or("");
                let text = match others(ws, me).into_iter().find(|s| s.name == uri) {
                    Some(s) => {
                        let ch = ws.changes(&s.name).unwrap_or_default();
                        format!("Rinne session {} in this repo. Its task: {}{}", s.name, s.task, if ch.is_empty() { String::new() } else { format!("\nChanged: {}", ch.join(", ")) })
                    }
                    None => format!("No active session named {uri}."),
                };
                json!({"contents": [{"uri": uri, "mimeType": "text/plain", "text": text}]})
            }
            "tools/call" => {
                let a = &p["arguments"];
                let r = match p["name"].as_str().unwrap_or("") {
                    "list_sessions" => ws.brief(me).map_err(|e| format!("{e:#}")),
                    "message_session" => {
                        let to = a["to"].as_str().unwrap_or("");
                        ws.message(me, to, a["text"].as_str().unwrap_or(""))
                            .map(|_| format!("Delivered. Rinne wakes {to} to read it; it can answer you by message."))
                            .map_err(|e| format!("{e:#}"))
                    }
                    t @ ("table_list" | "table_read" | "table_write") => table_tool(home, bot, t, a),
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

/// UserPromptSubmit: unread messages, and `@session` in the user's prompt hands the prompt to that session.
fn news(ws: &Workspace, me: &str) {
    let mut input = String::new();
    let _ = std::io::Read::read_to_string(&mut std::io::stdin(), &mut input);
    let prompt = serde_json::from_str::<Value>(&input).ok().and_then(|v| v["prompt"].as_str().map(str::to_owned)).unwrap_or_default();
    let mut out = ws.take_news(me).unwrap_or_default();
    let sent: Vec<String> = ws.mentions(me, &prompt).into_iter()
        .filter(|to| ws.message(me, to, &format!("The user asked you, through session {me}: {prompt}")).is_ok())
        .collect();
    if !sent.is_empty() {
        out += &format!(
            "Rinne forwarded this prompt to session {}. They will answer you by message. Tell the user it was passed on, \
             don't answer for them, and relay their answer when it arrives.\n",
            sent.join(", ")
        );
    }
    print!("{out}");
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
