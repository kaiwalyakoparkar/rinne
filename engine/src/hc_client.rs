//! Client for herdr-core (`hc`) in framed mode.
//!
//! Facts checked against hc 0.1.22 (2026-11-27):
//! - `hc connect --session <s>` starts the server if none is running.
//! - After `hello {"framed": true}` (one JSON line each way) everything is frames. RPC travels as DATA on channel 0.
//! - An attached channel gets a 256 KiB window, then stops until the client sends CREDIT (kind 1, payload u32 LE
//!   = bytes granted).
//! - `terminal.kill` returns once the program has ended, so `terminal.rm` can follow at once.

use crate::frame::{encode, resize_payload, Decoder, Frame, KIND_CLOSE, KIND_DATA, KIND_RESIZE};
use anyhow::{anyhow, bail, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, oneshot};

const KIND_CREDIT: u8 = 1;
const LOST: &str = "hc connection lost";

#[derive(Debug, Clone, Deserialize)]
pub struct Terminal {
    pub address: String,
    pub name: Option<String>,
    pub state: String,
    pub pid: Option<u32>,
    #[serde(default)]
    pub labels: HashMap<String, String>,
}

#[derive(Debug)]
pub enum StreamEvent {
    Data(Vec<u8>),
    Closed,
}

type Reply = oneshot::Sender<Result<Value>>;

#[derive(Default)]
struct State {
    dead: bool,
    pending: HashMap<u64, Reply>,
    /// Attach replies register their stream inside the reader, before any DATA for that channel is handled.
    attaching: HashMap<u64, oneshot::Sender<Result<(u32, mpsc::UnboundedReceiver<StreamEvent>)>>>,
    streams: HashMap<u32, mpsc::UnboundedSender<StreamEvent>>,
}

struct Inner {
    writer: tokio::sync::Mutex<ChildStdin>,
    state: Mutex<State>,
    next_id: AtomicU64,
    _child: Mutex<Child>,
    /// The viewer's colours (hc's `display`: fg, bg, cursor as `#rrggbb`), sent with every run and attach. hc answers a
    /// program's colour questions with them, so Claude Code's "auto" theme is light on a light terminal.
    display: Mutex<Option<Value>>,
}

#[derive(Clone)]
pub struct HcClient {
    inner: Arc<Inner>,
}

impl HcClient {
    // ponytail: stdio via `hc connect`; open the unix socket directly if the extra process shows up in the memory budget.
    pub async fn connect(hc_bin: &Path, session: &str) -> Result<HcClient> {
        let mut child = Command::new(hc_bin)
            .args(["connect", "--session", session])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .with_context(|| format!("cannot start {}", hc_bin.display()))?;
        let mut stdin = child.stdin.take().expect("piped");
        let mut stdout = BufReader::new(child.stdout.take().expect("piped"));

        stdin.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"hello\",\"params\":{\"framed\":true}}\n").await?;
        stdin.flush().await?;
        let mut line = String::new();
        stdout.read_line(&mut line).await.context("reading hello reply")?;
        let hello: Value = serde_json::from_str(&line).with_context(|| format!("bad hello reply: {line:?}"))?;
        if hello["result"]["framed"] != json!(true) {
            bail!("hc did not switch to framed mode: {line}");
        }

        let inner = Arc::new(Inner {
            writer: tokio::sync::Mutex::new(stdin),
            state: Mutex::new(State::default()),
            next_id: AtomicU64::new(1),
            _child: Mutex::new(child),
            display: Mutex::new(None),
        });
        tokio::spawn(read_loop(Arc::clone(&inner), stdout));
        Ok(HcClient { inner })
    }

    /// True once the `hc connect` child has gone away; callers reconnect instead of failing once.
    pub fn is_dead(&self) -> bool {
        self.inner.state.lock().unwrap().dead
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let mut st = self.inner.state.lock().unwrap();
            if st.dead {
                bail!(LOST);
            }
            st.pending.insert(id, tx);
        }
        self.send_rpc(id, method, params).await?;
        rx.await.map_err(|_| anyhow!(LOST))?
    }

    pub async fn run(
        &self,
        name: &str,
        argv: &[String],
        cwd: &Path,
        labels: &HashMap<String, String>,
        env: &HashMap<String, String>,
    ) -> Result<Terminal> {
        let mut p = json!({"name": name, "argv": argv, "cwd": cwd, "labels": labels, "env": env, "keep": true});
        if let Some(d) = self.display() {
            p["display"] = d;
        }
        let v = self.call("terminal.run", p).await?;
        Ok(serde_json::from_value(v)?)
    }

    /// Set the colours sent with later runs and attaches (see `Inner::display`).
    pub fn set_display(&self, display: Option<Value>) {
        *self.inner.display.lock().unwrap() = display;
    }

    fn display(&self) -> Option<Value> {
        self.inner.display.lock().unwrap().clone()
    }

    pub async fn list(&self) -> Result<Vec<Terminal>> {
        let v = self.call("terminal.list", json!({})).await?;
        Ok(serde_json::from_value(v["terminals"].clone())?)
    }

    pub async fn attach(&self, terminal: &str, cols: u16, rows: u16) -> Result<(u32, mpsc::UnboundedReceiver<StreamEvent>)> {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let mut st = self.inner.state.lock().unwrap();
            if st.dead {
                bail!(LOST);
            }
            st.attaching.insert(id, tx);
        }
        let mut p = json!({"terminal": terminal, "cols": cols, "rows": rows});
        if let Some(d) = self.display() {
            p["display"] = d;
        }
        self.send_rpc(id, "terminal.attach", p).await?;
        rx.await.map_err(|_| anyhow!(LOST))?
    }

    pub async fn write(&self, channel: u32, bytes: &[u8]) -> Result<()> {
        self.send_frame(Frame { channel, kind: KIND_DATA, payload: bytes.to_vec() }).await
    }

    pub async fn resize(&self, channel: u32, cols: u16, rows: u16) -> Result<()> {
        self.send_frame(Frame { channel, kind: KIND_RESIZE, payload: resize_payload(cols, rows) }).await
    }

    pub async fn detach(&self, channel: u32) -> Result<()> {
        self.inner.state.lock().unwrap().streams.remove(&channel);
        self.send_frame(Frame { channel, kind: KIND_CLOSE, payload: vec![] }).await
    }

    pub async fn kill(&self, terminal: &str) -> Result<()> {
        self.call("terminal.kill", json!({"terminal": terminal})).await?;
        self.call("terminal.rm", json!({"terminal": terminal})).await?;
        Ok(())
    }

    /// Stop the hc server of this session and every program in it. The connection ends with it.
    pub async fn stop_server(&self) -> Result<()> {
        match self.call("server.stop", json!({})).await {
            Err(e) if e.to_string() != LOST => Err(e),
            _ => Ok(()),
        }
    }

    async fn send_rpc(&self, id: u64, method: &str, params: Value) -> Result<()> {
        let msg = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        self.send_frame(Frame { channel: 0, kind: KIND_DATA, payload: serde_json::to_vec(&msg)? }).await
    }

    async fn send_frame(&self, f: Frame) -> Result<()> {
        send(&self.inner, &f).await
    }
}

async fn send(inner: &Inner, f: &Frame) -> Result<()> {
    let mut w = inner.writer.lock().await;
    w.write_all(&encode(f)).await.map_err(|_| anyhow!(LOST))?;
    w.flush().await.map_err(|_| anyhow!(LOST))
}

async fn read_loop(inner: Arc<Inner>, mut stdout: BufReader<tokio::process::ChildStdout>) {
    let mut dec = Decoder::default();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = match stdout.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        for f in dec.push(&buf[..n]) {
            if f.channel == 0 {
                if f.kind == KIND_DATA {
                    handle_rpc(&inner, &f.payload);
                }
                continue;
            }
            match f.kind {
                KIND_DATA => {
                    let len = f.payload.len() as u32;
                    let tx = inner.state.lock().unwrap().streams.get(&f.channel).cloned();
                    if let Some(tx) = tx {
                        let _ = tx.send(StreamEvent::Data(f.payload));
                    }
                    // ponytail: credit on receipt, so a slow viewer buffers in memory; credit on consumption if that bites.
                    let credit = Frame { channel: f.channel, kind: KIND_CREDIT, payload: len.to_le_bytes().to_vec() };
                    let _ = send(&inner, &credit).await;
                }
                KIND_CLOSE => {
                    if let Some(tx) = inner.state.lock().unwrap().streams.remove(&f.channel) {
                        let _ = tx.send(StreamEvent::Closed);
                    }
                }
                _ => {} // RESIZE, FOCUS, FACTS, AUTOMATIC_INPUT and unknown kinds: not used in M1.
            }
        }
    }
    let mut st = inner.state.lock().unwrap();
    st.dead = true;
    for (_, tx) in st.pending.drain() {
        let _ = tx.send(Err(anyhow!(LOST)));
    }
    for (_, tx) in st.attaching.drain() {
        let _ = tx.send(Err(anyhow!(LOST)));
    }
    for (_, tx) in st.streams.drain() {
        let _ = tx.send(StreamEvent::Closed);
    }
}

fn handle_rpc(inner: &Inner, payload: &[u8]) {
    let Ok(msg) = serde_json::from_slice::<Value>(payload) else { return };
    let Some(id) = msg["id"].as_u64() else { return }; // notifications: not used in M1
    let result = match msg.get("error") {
        Some(e) => Err(anyhow!("hc error: {}", e["message"].as_str().unwrap_or(&e.to_string()))),
        None => Ok(msg["result"].clone()),
    };
    let mut st = inner.state.lock().unwrap();
    if let Some(tx) = st.pending.remove(&id) {
        let _ = tx.send(result);
    } else if let Some(tx) = st.attaching.remove(&id) {
        let attached = result.and_then(|v| {
            let ch = v["channel"].as_u64().ok_or_else(|| anyhow!("attach reply has no channel: {v}"))? as u32;
            let (stx, srx) = mpsc::unbounded_channel();
            st.streams.insert(ch, stx);
            Ok((ch, srx))
        });
        let _ = tx.send(attached);
    }
}
