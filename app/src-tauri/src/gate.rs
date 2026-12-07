//! Gate server (M3): the hooks of interactive sessions connect to ~/Rinne/gate.sock and wait here until the user
//! decides in the Inbox. Only the user approves: no bot or peer session can call `gate_decide`.

use rinne_engine::gate::{Reply, Request};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixListener;
use tokio::sync::oneshot;

#[derive(Clone, Serialize)]
pub struct Pending {
    id: u64,
    pub(crate) session: String,
    tool_name: String,
    tool_input: Value,
    cwd: String,
    since_ms: u128,
}

impl Pending {
    pub fn session(&self) -> &str {
        &self.session
    }
}

#[derive(Default)]
pub struct Gate {
    pending: Mutex<HashMap<u64, (Pending, Option<oneshot::Sender<Reply>>)>>,
    /// (session, tool, input) the user wrote in an Edit: the agent's exact re-send passes once (A6).
    edits: Mutex<Vec<(String, String, Value)>>,
    next: AtomicU64,
}

impl Gate {
    fn take_edit(&self, r: &Request) -> bool {
        let mut e = self.edits.lock().unwrap();
        match e.iter().position(|(s, t, i)| *s == r.session && *t == r.tool_name && *i == r.tool_input) {
            Some(i) => { e.remove(i); true }
            None => false,
        }
    }
}

pub fn serve(app: AppHandle, gate: Arc<Gate>, sock: &Path) -> std::io::Result<()> {
    // A socket that still answers belongs to another Rinne on this home: leave it working. Otherwise it is stale.
    if std::os::unix::net::UnixStream::connect(sock).is_ok() {
        return Err(std::io::Error::new(std::io::ErrorKind::AddrInUse, format!("another Rinne already serves {}", sock.display())));
    }
    let _ = std::fs::remove_file(sock);
    if let Some(d) = sock.parent() {
        std::fs::create_dir_all(d)?;
    }
    let std_listener = std::os::unix::net::UnixListener::bind(sock)?;
    std_listener.set_nonblocking(true)?;
    tauri::async_runtime::spawn(async move {
        let listener = UnixListener::from_std(std_listener).expect("gate socket");
        while let Ok((stream, _)) = listener.accept().await {
            let (app, gate) = (app.clone(), Arc::clone(&gate));
            tauri::async_runtime::spawn(async move {
                let (rd, mut wr) = stream.into_split();
                let mut rd = BufReader::new(rd);
                let mut line = String::new();
                if rd.read_line(&mut line).await.is_err() {
                    return;
                }
                let Ok(req) = serde_json::from_str::<Request>(&line) else { return };
                let reply = if gate.take_edit(&req) {
                    crate::activity::approval(&req.session, &req.tool_name, &req.tool_input, "allowed", "Matches the edit you made.", None);
                    Reply { decision: "allow".into(), reason: "Matches the edit you made in Rinne.".into() }
                } else {
                    let id = gate.next.fetch_add(1, Ordering::Relaxed) + 1;
                    let (tx, rx) = oneshot::channel();
                    let since_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
                    let p = Pending { id, session: req.session, tool_name: req.tool_name, tool_input: req.tool_input, cwd: req.cwd, since_ms };
                    gate.pending.lock().unwrap().insert(id, (p, Some(tx)));
                    let _ = app.emit("gate", ());
                    let mut probe = [0u8; 1];
                    let r = tokio::select! {
                        r = rx => r.ok(),
                        _ = rd.read(&mut probe) => None, // hook went away (session ended or hook timeout)
                    };
                    gate.pending.lock().unwrap().remove(&id);
                    let _ = app.emit("gate", ());
                    match r { Some(r) => r, None => return }
                };
                let _ = wr.write_all(format!("{}\n", serde_json::to_string(&reply).unwrap()).as_bytes()).await;
            });
        }
    });
    Ok(())
}

/// Why approvals are off, when the gate could not start (shown as a banner that stays).
pub struct GateStatus(pub Option<String>);

#[tauri::command]
pub fn gate_status(s: State<'_, GateStatus>) -> Option<String> {
    s.0.clone()
}

#[tauri::command]
pub fn gate_list(gate: State<'_, Arc<Gate>>) -> Vec<Pending> {
    let mut v: Vec<_> = gate.pending.lock().unwrap().values().map(|(p, _)| p.clone()).collect();
    v.sort_by_key(|p| p.id);
    v
}

/// action: "allow" | "deny" | "edit". For "edit", `input` is the call the user wants instead (A6).
#[tauri::command]
pub fn gate_decide(id: u64, action: String, input: Option<Value>, reason: Option<String>, gate: State<'_, Arc<Gate>>) -> Result<(), String> {
    if !["allow", "deny", "edit"].contains(&action.as_str()) {
        return Err(format!("Unknown action {action}"));
    }
    if action == "edit" && input.is_none() {
        return Err("Edit needs the edited call.".into());
    }
    let edited = if action == "edit" { input.clone() } else { None };
    let (p, tx) = {
        let mut map = gate.pending.lock().unwrap();
        let (p, tx) = map.get_mut(&id).ok_or("This request is no longer waiting.")?;
        (p.clone(), tx.take().ok_or("Already decided.")?)
    };
    let reply = match action.as_str() {
        "allow" => Reply { decision: "allow".into(), reason: "Approved in Rinne.".into() },
        "deny" => Reply { decision: "deny".into(), reason: reason.filter(|r| !r.trim().is_empty()).unwrap_or_else(|| "Denied in Rinne.".into()) },
        "edit" => {
            let input = input.expect("checked above");
            gate.edits.lock().unwrap().push((p.session.clone(), p.tool_name.clone(), input.clone()));
            Reply {
                decision: "deny".into(),
                reason: format!("The user edited this call in Rinne. Make exactly this call instead, with no changes: {} {}", p.tool_name, input),
            }
        }
        _ => return Err(format!("Unknown action {action}")),
    };
    let note = if action == "deny" { reply.reason.clone() } else { String::new() };
    tx.send(reply).map_err(|_| "The session stopped waiting.".to_string())?;
    crate::activity::approval(&p.session, &p.tool_name, &p.tool_input, match action.as_str() { "allow" => "allowed", "deny" => "denied", _ => "edited" }, &note, edited.as_ref());
    Ok(())
}
