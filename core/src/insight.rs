//! Reading what Claude Code and Rinne already keep on disk: transcripts, token usage, files, plans. Everything under
//! `~/.claude` is only ever read.
//!
//! Reusable for other features (transcript viewer, full-text search, export):
//! - [`places`]: every Rinne session and bot with the folder of its transcripts (finished and discarded ones too).
//! - [`transcripts`]: the transcript files of a place, newest first.
//! - [`entries`]: one transcript as ordered [`Entry`] values: who spoke, the text, tool name/input/result, time, token
//!   usage and model. A tool's result is joined to its call; usage sits on the first entry of each reply, once.
//! - [`Words`]: "all these words, any case" matching plus a snippet around the hit.

use crate::workspace::Workspace;
use crate::{bots, channels, draft};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

// ---------------------------------------------------------------------------------------------- transcripts

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    /// Cache writes kept for 5 minutes and for 1 hour: they cost different amounts.
    pub write_5m: u64,
    pub write_1h: u64,
    #[serde(default)]
    pub fast: bool,
}

impl Usage {
    fn from(v: &Value) -> Option<Usage> {
        v.as_object()?;
        let n = |k: &str| v[k].as_u64().unwrap_or(0);
        let total_write = n("cache_creation_input_tokens");
        let (w5, w1) = (v["cache_creation"]["ephemeral_5m_input_tokens"].as_u64(), v["cache_creation"]["ephemeral_1h_input_tokens"].as_u64());
        let write_1h = w1.unwrap_or(0);
        Some(Usage {
            input: n("input_tokens"),
            output: n("output_tokens"),
            cache_read: n("cache_read_input_tokens"),
            write_5m: w5.unwrap_or_else(|| total_write.saturating_sub(write_1h)),
            write_1h,
            fast: v["speed"] == "fast",
        })
    }
    pub fn total(&self) -> u64 {
        self.input + self.output + self.cache_read + self.write_5m + self.write_1h
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Tool {
    pub id: String,
    pub name: String,
    pub input: Value,
    /// None while the call has not come back.
    pub result: Option<String>,
    pub failed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    /// "user" (you typed it) | "assistant" | "thinking" | "tool" | "note" (added by Claude Code, not by a person)
    pub role: String,
    pub text: String,
    pub tool: Option<Tool>,
    pub time: String,
    pub at_ms: i64,
    pub usage: Option<Usage>,
    pub model: String,
}

/// "2026-11-30T12:34:56.789Z" (always UTC in transcripts) as ms since 1970; 0 when it is not a time.
pub fn parse_time(s: &str) -> i64 {
    fn go(s: &str) -> Option<i64> {
        let n = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
        let (y, m, d, h, mi, sec) = (n(0, 4)?, n(5, 7)?, n(8, 10)?, n(11, 13)?, n(14, 16)?, n(17, 19)?);
        if !s.ends_with('Z') || !(1..=12).contains(&m) {
            return None;
        }
        let ms = s.get(19..).and_then(|f| f.strip_prefix('.')).and_then(|f| f.get(..3)).and_then(|f| f.parse::<i64>().ok()).unwrap_or(0);
        // Days since 1970-01-01, counting years from March (Hinnant's days_from_civil).
        let y = if m <= 2 { y - 1 } else { y };
        let (era, yoe) = (y.div_euclid(400), y.rem_euclid(400));
        let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
        let days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
        Some((((days * 24 + h) * 60 + mi) * 60 + sec) * 1000 + ms)
    }
    go(s).unwrap_or(0)
}

fn text_of(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().filter_map(|b| b["text"].as_str().or(b["content"].as_str())).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// One reply is written as several lines (one per block) that repeat its id: the key to count it once.
fn reply_id(v: &Value) -> String {
    v["message"]["id"].as_str().or(v["uuid"].as_str()).unwrap_or("").to_owned()
}

/// A transcript as ordered entries. Lines that are not JSON or not part of the talk are skipped.
pub fn entries(jsonl: &str) -> Vec<Entry> {
    let mut out: Vec<Entry> = vec![];
    let mut calls: HashMap<String, usize> = HashMap::new(); // tool id -> its entry
    let mut first: HashMap<String, usize> = HashMap::new(); // reply id -> its first entry
    for v in jsonl.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
        let time = v["timestamp"].as_str().unwrap_or("").to_owned();
        let at_ms = parse_time(&time);
        let msg = &v["message"];
        let model = msg["model"].as_str().unwrap_or("").to_owned();
        let new = |role: &str, text: String, tool: Option<Tool>| Entry { role: role.into(), text, tool, time: time.clone(), at_ms, usage: None, model: model.clone() };
        match v["type"].as_str() {
            Some("user") => {
                for b in msg["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_result") {
                    if let Some(t) = b["tool_use_id"].as_str().and_then(|id| calls.get(id)).and_then(|&i| out[i].tool.as_mut()) {
                        t.result = Some(text_of(&b["content"]));
                        t.failed = b["is_error"] == true;
                    }
                }
                let text = match &msg["content"] {
                    Value::String(s) => s.trim().to_owned(),
                    Value::Array(a) => a.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n").trim().to_owned(),
                    _ => String::new(),
                };
                if text.is_empty() {
                    continue;
                }
                let added = v["isMeta"] == true || v["isCompactSummary"] == true || v["origin"]["kind"].as_str().is_some_and(|k| k != "human")
                    || text.starts_with("<command-") || text.starts_with("<local-command") || text.starts_with("<task-notification");
                out.push(new(if added { "note" } else { "user" }, text, None));
            }
            Some("assistant") => {
                let start = out.len();
                for b in msg["content"].as_array().into_iter().flatten() {
                    match b["type"].as_str() {
                        Some("text") if !b["text"].as_str().unwrap_or("").trim().is_empty() => out.push(new("assistant", b["text"].as_str().unwrap().trim().to_owned(), None)),
                        Some("thinking") if !b["thinking"].as_str().unwrap_or("").trim().is_empty() => out.push(new("thinking", b["thinking"].as_str().unwrap().trim().to_owned(), None)),
                        Some("tool_use") => {
                            let t = Tool { id: b["id"].as_str().unwrap_or("").to_owned(), name: b["name"].as_str().unwrap_or("").to_owned(), input: b["input"].clone(), result: None, failed: false };
                            calls.insert(t.id.clone(), out.len());
                            out.push(new("tool", String::new(), Some(t)));
                        }
                        _ => {}
                    }
                }
                if let Some(u) = Usage::from(&msg["usage"]) {
                    // The last line of a reply has the final count; it goes on the reply's first entry.
                    let i = *first.entry(reply_id(&v)).or_insert(start);
                    if let Some(e) = out.get_mut(i) {
                        e.usage = Some(u);
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Who a transcript belongs to: one Rinne session, or one run of a bot.
#[derive(Debug, Clone, Serialize)]
pub struct Place {
    /// "session" | "bot"
    pub kind: String,
    pub project: String,
    pub name: String,
    pub title: String,
    /// "active" | "merged" | "discarded"
    pub status: String,
    pub terminal: String,
    pub bot: Option<String>,
    pub created_ms: i64,
    pub copy: PathBuf,
    /// Rinne's folder for this session.
    pub dir: PathBuf,
    /// Claude Code's folder of transcripts for the copy.
    pub talks: PathBuf,
}

/// Every session and bot of this Rinne, finished and discarded ones included (their transcripts stay).
pub fn places(home: &Path, user_home: &Path) -> Vec<Place> {
    let bots = bots::list(home);
    let mut out = vec![];
    for ws in Workspace::list(home) {
        let Ok(reg) = ws.registry() else { continue };
        // A discarded copy no longer exists, so resolve the part of its path that does.
        let root = ws.dir.canonicalize().unwrap_or_else(|_| ws.dir.clone());
        for s in reg.sessions {
            let dir = root.join("sessions").join(&s.name);
            let copy = dir.join("copy");
            let bot = bot_of(&bots, &ws.slug, &s.name);
            out.push(Place {
                kind: if bot.is_some() { "bot" } else { "session" }.into(),
                title: bot.map(|b| b.name.clone()).unwrap_or_else(|| s.task.lines().next().unwrap_or("").trim().to_owned()),
                bot: bot.map(|b| b.slug.clone()),
                project: ws.slug.clone(),
                terminal: format!("{}--{}", ws.slug, s.name),
                status: s.status,
                created_ms: s.created_ms as i64,
                talks: draft::project_dir(user_home, &copy),
                name: s.name,
                copy,
                dir,
            });
        }
    }
    out
}

/// The bot whose session this is (also under names an older Rinne gave).
/// Is this session one of a bot's? Bots live in project copies too, but a project's folders and notes rules are not theirs.
pub fn is_bot(home: &Path, ws: &str, session: &str) -> bool {
    bot_of(&bots::list(home), ws, session).is_some()
}

fn bot_of<'a>(bots: &'a [bots::Bot], ws: &str, session: &str) -> Option<&'a bots::Bot> {
    let all: Vec<String> = bots.iter().map(|b| b.slug.clone()).collect();
    bots.iter().find(|b| bots::owns(ws, &b.slug, &all, session))
}

pub(crate) fn modified_ms(m: &fs::Metadata) -> i64 {
    m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64)
}

/// Transcripts in a place's folder, newest first. `helpers` adds those of subagents, kept in folders below it.
pub fn transcripts(talks: &Path, helpers: bool) -> Vec<PathBuf> {
    fn walk(dir: &Path, depth: usize, out: &mut Vec<(i64, PathBuf)>) {
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let Ok(t) = e.file_type() else { continue }; // does not follow links: a linked folder is not walked
            if t.is_dir() && depth > 0 {
                walk(&e.path(), depth - 1, out);
            } else if t.is_file() && e.path().extension().is_some_and(|x| x == "jsonl") {
                out.push((e.metadata().map(|m| modified_ms(&m)).unwrap_or(0), e.path()));
            }
        }
    }
    let mut v = vec![];
    walk(talks, if helpers { 4 } else { 0 }, &mut v);
    v.sort_by(|a, b| b.cmp(a));
    v.into_iter().map(|(_, p)| p).collect()
}

/// A transcript the page asked for, if it is one of this Rinne's.
pub fn own_transcript(home: &Path, user_home: &Path, path: &Path) -> Result<PathBuf> {
    let p = path.canonicalize().context("That conversation is not on this Mac any more.")?;
    let ok = p.extension().is_some_and(|x| x == "jsonl")
        && places(home, user_home).iter().any(|pl| pl.talks.canonicalize().is_ok_and(|t| p.starts_with(t)));
    if !ok {
        bail!("That file is not a conversation of one of your Rinne sessions or bots.");
    }
    Ok(p)
}

// ---------------------------------------------------------------------------------------------------- usage

/// US dollars per million tokens at Anthropic's first-party list prices, read 2026-11-03: (model, input, output,
/// cache read). Cache writes cost 1.25x input (5 minutes) or 2x input (1 hour). A model not listed has no price here;
/// so does fast mode, and any model id of another provider (Bedrock, Vertex), which set their own prices.
pub const PRICES: &[(&str, f64, f64, f64)] = &[
    ("claude-fable-5-2", 8.0, 40.0, 0.20),
    ("claude-mythos-5-2", 8.0, 40.0, 0.20),
    ("claude-fable-5-1", 10.0, 50.0, 0.25),
    ("claude-mythos-5-1", 10.0, 50.0, 0.25),
    ("claude-fable-5", 10.0, 50.0, 1.0),
    ("claude-mythos-5", 10.0, 50.0, 1.0),
    ("claude-opus-5-5", 4.0, 20.0, 0.20),
    ("claude-opus-5", 5.0, 25.0, 0.50),
    ("claude-opus-4-8", 5.0, 25.0, 0.50),
    ("claude-opus-4-7", 5.0, 25.0, 0.50),
    ("claude-opus-4-6", 5.0, 25.0, 0.50),
    ("claude-sonnet-5-5", 2.0, 10.0, 0.10),
    ("claude-sonnet-5", 2.0, 10.0, 0.20),
    ("claude-sonnet-4-6", 3.0, 15.0, 0.30),
    ("claude-haiku-5-5", 0.10, 0.50, 0.01),
    ("claude-haiku-4-5", 1.0, 5.0, 0.10),
];
pub const PRICES_READ: &str = "2026-11-03";

/// The model without Claude Code's "[1m]" mark or a "-20251001" date.
fn base_model(m: &str) -> &str {
    let m = m.strip_suffix("[1m]").unwrap_or(m);
    match m.rsplit_once('-') {
        Some((b, d)) if d.len() == 8 && d.bytes().all(|c| c.is_ascii_digit()) => b,
        _ => m,
    }
}

/// Estimated dollars for one reply; None = no price known.
pub fn cost(model: &str, u: &Usage) -> Option<f64> {
    if u.fast {
        return None;
    }
    let m = base_model(model);
    let &(_, mut inp, mut out, mut read) = PRICES.iter().find(|p| p.0 == m)?;
    // Haiku 5.5 costs five times as much once the prompt is over 100K tokens.
    if m == "claude-haiku-5-5" && u.input + u.cache_read + u.write_5m + u.write_1h > 100_000 {
        (inp, out, read) = (0.50, 2.50, 0.05);
    }
    Some((u.input as f64 * inp + u.output as f64 * out + u.cache_read as f64 * read + u.write_5m as f64 * inp * 1.25 + u.write_1h as f64 * inp * 2.0) / 1e6)
}

/// One reply's tokens, as kept in the cache.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Reply {
    id: String,
    at: i64,
    model: String,
    usage: Usage,
}

/// What one transcript says, so an unchanged file is never read twice.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Scan {
    size: u64,
    mtime: i64,
    replies: Vec<Reply>,
    /// Files its Write/Edit calls named (absolute paths).
    files: Vec<String>,
}

pub fn scan(jsonl: &str) -> Scan {
    let mut s = Scan::default();
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut files = HashSet::new();
    for l in jsonl.lines().filter(|l| l.contains("\"assistant\"")) {
        let Ok(v) = serde_json::from_str::<Value>(l) else { continue };
        if v["type"] != "assistant" {
            continue;
        }
        for b in v["message"]["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_use") {
            if ["Write", "Edit", "MultiEdit", "NotebookEdit"].contains(&b["name"].as_str().unwrap_or("")) {
                if let Some(p) = b["input"]["file_path"].as_str().or(b["input"]["notebook_path"].as_str()) {
                    if files.insert(p.to_owned()) {
                        s.files.push(p.to_owned());
                    }
                }
            }
        }
        let model = v["message"]["model"].as_str().unwrap_or("");
        let Some(usage) = Usage::from(&v["message"]["usage"]) else { continue };
        if model == "<synthetic>" || usage.total() == 0 {
            continue; // Claude Code's own notices
        }
        let id = reply_id(&v);
        match at.get(&id) {
            Some(&i) if !id.is_empty() => s.replies[i].usage = usage,
            _ => {
                at.insert(id.clone(), s.replies.len());
                s.replies.push(Reply { id, at: parse_time(v["timestamp"].as_str().unwrap_or("")), model: model.to_owned(), usage });
            }
        }
    }
    s
}

pub type Cache = BTreeMap<String, Scan>;

fn cache_path(home: &Path) -> PathBuf {
    home.join("cache/insight.json")
}

/// Scan every transcript of `places`, reading only files whose size or time changed since last time.
/// Returns (path, scan) per place and how many files were read.
// ponytail: a file that grew is read whole again; keep a byte offset per file if one transcript ever gets huge.
pub fn scan_all(home: &Path, places: &[Place]) -> (Vec<Vec<Scan>>, usize) {
    let mut old: Cache = fs::read(cache_path(home)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let (before, mut read) = (old.len(), 0);
    let mut new = Cache::new();
    let mut out = vec![];
    for p in places {
        let mut list = vec![];
        for f in transcripts(&p.talks, true) {
            let Ok(m) = fs::metadata(&f) else { continue };
            let key = f.to_string_lossy().into_owned();
            if new.contains_key(&key) {
                continue;
            }
            let s = match old.remove(&key) {
                Some(s) if s.size == m.len() && s.mtime == modified_ms(&m) => s,
                _ => {
                    let Ok(b) = fs::read(&f) else { continue };
                    read += 1;
                    Scan { size: m.len(), mtime: modified_ms(&m), ..scan(&String::from_utf8_lossy(&b)) }
                }
            };
            list.push(s.clone());
            new.insert(key, s);
        }
        out.push(list);
    }
    if read > 0 || new.len() != before {
        // Only a cache: if it cannot be written, the next refresh is slower and nothing else.
        let _ = fs::create_dir_all(home.join("cache"));
        let _ = write_private(&cache_path(home), &serde_json::to_vec(&new).unwrap_or_default());
    }
    (out, read)
}

/// Tokens of one model in one session or bot on one day.
#[derive(Debug, Clone, Serialize)]
pub struct UseRow {
    /// Index into the `starts` the caller passed.
    pub day: usize,
    pub project: String,
    pub kind: String,
    pub name: String,
    pub title: String,
    pub terminal: String,
    pub bot: Option<String>,
    pub status: String,
    pub model: String,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub replies: u64,
    pub cost: Option<f64>,
}

/// `starts`: the first moment (ms) of each day, oldest first. The page computes them in local time, so days are right
/// across clock changes. Replies before the first day are left out. A reply seen in two transcripts counts once.
pub fn usage(home: &Path, user_home: &Path, starts: &[i64]) -> Vec<UseRow> {
    let places = places(home, user_home);
    let (scans, _) = scan_all(home, &places);
    let mut seen = HashSet::new();
    let mut rows: BTreeMap<(usize, String, String, String), UseRow> = BTreeMap::new();
    for (p, list) in places.iter().zip(&scans) {
        for r in list.iter().flat_map(|s| &s.replies) {
            let day = starts.partition_point(|s| *s <= r.at);
            if day == 0 || (!r.id.is_empty() && !seen.insert(r.id.clone())) {
                continue;
            }
            let model = if r.usage.fast { format!("{} (fast)", base_model(&r.model)) } else { base_model(&r.model).to_owned() };
            let row = rows.entry((day, p.project.clone(), p.name.clone(), model.clone())).or_insert_with(|| UseRow {
                day: day - 1, project: p.project.clone(), kind: p.kind.clone(), name: p.name.clone(), title: p.title.clone(), terminal: p.terminal.clone(),
                bot: p.bot.clone(), status: p.status.clone(), model, input: 0, output: 0, cache_read: 0, cache_write: 0, replies: 0, cost: Some(0.0),
            });
            row.input += r.usage.input;
            row.output += r.usage.output;
            row.cache_read += r.usage.cache_read;
            row.cache_write += r.usage.write_5m + r.usage.write_1h;
            row.replies += 1;
            row.cost = row.cost.zip(cost(&r.model, &r.usage)).map(|(a, b)| a + b);
        }
    }
    rows.into_values().collect()
}

// -------------------------------------------------------------------------------------------------- library

#[derive(Debug, Clone, Serialize)]
pub struct LibFile {
    pub path: String,
    pub name: String,
    /// Where it is inside its copy or folder.
    pub rel: String,
    /// "image" | "document" | "code" | "sheet" | "media" | "other"
    pub kind: String,
    pub size: u64,
    pub at_ms: i64,
    /// "changed" | "attachment" | "scratch"
    pub origin: String,
    pub project: String,
    pub owner: String,
    pub owner_kind: String,
    pub terminal: String,
    pub bot: Option<String>,
    pub favourite: bool,
    pub folder: String,
}

/// Type filter groups, by file ending.
pub fn file_kind(name: &str) -> &'static str {
    match name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).as_deref().unwrap_or("") {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "heic" | "bmp" | "tiff" | "ico" | "avif" => "image",
        "md" | "markdown" | "txt" | "pdf" | "doc" | "docx" | "rtf" | "odt" | "pages" | "ppt" | "pptx" | "key" | "tex" | "log" => "document",
        "csv" | "tsv" | "xls" | "xlsx" | "ods" | "numbers" => "sheet",
        "mp3" | "wav" | "m4a" | "aac" | "flac" | "ogg" | "mp4" | "mov" | "m4v" | "webm" | "mkv" => "media",
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "rb" | "go" | "java" | "kt" | "swift" | "c" | "h" | "cc" | "cpp" | "hpp" | "m" | "cs" | "php" | "sh"
        | "zsh" | "bash" | "fish" | "sql" | "html" | "htm" | "css" | "scss" | "json" | "jsonl" | "yaml" | "yml" | "toml" | "xml" | "lua" | "pl" | "r" | "scala" | "vue" | "svelte"
        | "ipynb" | "ini" | "cfg" | "conf" | "diff" | "patch" | "graphql" | "proto" | "dockerfile" | "gradle" | "lock" => "code",
        _ if ["Makefile", "Dockerfile", "Gemfile", "Procfile", "LICENSE", ".gitignore"].contains(&name) => "code",
        _ => "other",
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Marks {
    #[serde(default)]
    pub folders: Vec<String>,
    /// path -> (favourite, folder)
    #[serde(default)]
    pub files: BTreeMap<String, (bool, String)>,
}

fn marks_path(home: &Path) -> PathBuf {
    home.join("library.json")
}

/// An unreadable file is an error, never "no marks": saving over it would lose every favourite and folder.
pub fn marks(home: &Path) -> Result<Marks> {
    match fs::read(marks_path(home)) {
        Ok(b) => serde_json::from_slice(&b).with_context(|| format!("{} cannot be read. Fix it or move it away", marks_path(home).display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Marks::default()),
        Err(e) => Err(e.into()),
    }
}

pub fn save_marks(home: &Path, m: &Marks) -> Result<()> {
    write_private(&marks_path(home), &serde_json::to_vec_pretty(m)?)
}

/// Favourite (or not) and folder ("" = none) of one file.
pub fn mark(home: &Path, path: &Path, favourite: bool, folder: &str) -> Result<()> {
    let p = library_path(home, path)?.to_string_lossy().into_owned();
    let mut m = marks(home)?;
    if !folder.is_empty() && !m.folders.iter().any(|f| f == folder) {
        bail!("There is no folder named {folder}.");
    }
    if !favourite && folder.is_empty() { m.files.remove(&p); } else { m.files.insert(p, (favourite, folder.to_owned())); }
    save_marks(home, &m)
}

/// Library folders are labels: the files stay where they are. from "" = make `to`; to "" = remove `from`.
pub fn folder(home: &Path, from: &str, to: &str) -> Result<()> {
    let (from, to) = (from.trim(), to.trim());
    let mut m = marks(home)?;
    if to.chars().count() > 60 {
        bail!("Use a folder name of 60 letters or fewer.");
    }
    if !to.is_empty() && m.folders.iter().any(|f| f == to) {
        bail!("There is already a folder named {to}.");
    }
    if from.is_empty() && to.is_empty() {
        bail!("Give the folder a name.");
    }
    if from.is_empty() {
        m.folders.push(to.into());
    } else {
        let Some(i) = m.folders.iter().position(|f| f == from) else { bail!("There is no folder named {from}.") };
        if to.is_empty() { m.folders.remove(i); } else { m.folders[i] = to.into(); }
        for v in m.files.values_mut().filter(|v| v.1 == from) {
            v.1 = to.into();
        }
        m.files.retain(|_, v| v.0 || !v.1.is_empty());
    }
    m.folders.sort_by_key(|f| f.to_lowercase());
    save_marks(home, &m)
}

/// Folders whose files the library shows: each copy, and the attachments and scratch folders beside it. Only real
/// folders inside Rinne's own (a copy swapped for a link elsewhere is left out).
fn roots(home: &Path, place: &Place) -> Vec<(&'static str, PathBuf)> {
    let mut v = vec![("changed", place.copy.clone())];
    for o in ["attachments", "scratch"] {
        v.push((if o == "scratch" { "scratch" } else { "attachment" }, place.dir.join(o)));
    }
    inside(home, v)
}

fn bot_roots(home: &Path, slug: &str) -> Vec<(&'static str, PathBuf)> {
    let d = bots::dir(home, slug);
    inside(home, vec![("attachment", d.join("attachments"))])
}

fn inside(home: &Path, v: Vec<(&'static str, PathBuf)>) -> Vec<(&'static str, PathBuf)> {
    let Ok(h) = home.canonicalize() else { return vec![] };
    v.into_iter().filter_map(|(o, p)| {
        let real = p.canonicalize().ok()?;
        (real.is_dir() && (real.starts_with(h.join("workspaces")) || real.starts_with(h.join("bots"))) && real.strip_prefix(&h).ok()?.components().count() >= 3).then_some((o, real))
    }).collect()
}

/// A library file the page asked for: real path, a plain file, inside one of the folders the library shows.
pub fn library_path(home: &Path, path: &Path) -> Result<PathBuf> {
    let p = path.canonicalize().context("That file is not there any more.")?;
    let all = places(home, home).into_iter().flat_map(|pl| roots(home, &pl)).chain(bots::list(home).into_iter().flat_map(|b| bot_roots(home, &b.slug)));
    if !p.is_file() || !all.into_iter().any(|(_, r)| p.starts_with(r)) {
        bail!("Rinne only opens files that belong to your sessions and bots.");
    }
    Ok(p)
}

const LIBRARY_LIMIT: usize = 5000;

/// Every file made or attached by sessions and bots, newest first.
pub fn library(home: &Path, user_home: &Path) -> Result<Vec<LibFile>> {
    let m = marks(home)?;
    let places = places(home, user_home);
    let (scans, _) = scan_all(home, &places);
    let mut seen = HashSet::new();
    let mut out: Vec<LibFile> = vec![];
    let mut add = |origin: &str, root: &Path, path: &Path, pl: (&str, &str, &str, &str, Option<String>)| {
        // Real path inside the root and a plain file: links out of the copy are not shown.
        let Ok(p) = path.canonicalize() else { return };
        let Ok(rel) = p.strip_prefix(root) else { return };
        let Ok(md) = fs::metadata(&p) else { return };
        if !md.is_file() || rel.components().any(|c| c.as_os_str() == ".git") || !seen.insert(p.clone()) {
            return;
        }
        let (path, name) = (p.to_string_lossy().into_owned(), p.file_name().unwrap_or_default().to_string_lossy().into_owned());
        let (favourite, folder) = m.files.get(&path).cloned().unwrap_or_default();
        out.push(LibFile {
            kind: file_kind(&name).into(), rel: rel.to_string_lossy().into_owned(), size: md.len(), at_ms: modified_ms(&md), origin: origin.into(),
            project: pl.0.into(), owner: pl.1.into(), owner_kind: pl.2.into(), terminal: pl.3.into(), bot: pl.4, favourite, folder, path, name,
        });
    };
    let spaces: HashMap<String, Workspace> = Workspace::list(home).into_iter().map(|w| (w.slug.clone(), w)).collect();
    for (p, scans) in places.iter().zip(&scans) {
        let who = || (p.project.as_str(), if p.kind == "bot" { p.title.as_str() } else { p.name.as_str() }, p.kind.as_str(), p.terminal.as_str(), p.bot.clone());
        for (origin, root) in roots(home, p) {
            if origin == "changed" {
                // What git says changed, plus what its transcripts wrote (a merged session's changes are in the base).
                for f in spaces.get(&p.project).and_then(|w| w.changes(&p.name).ok()).unwrap_or_default() {
                    add(origin, &root, &root.join(f), who());
                }
                for f in scans.iter().flat_map(|s| &s.files) {
                    add(origin, &root, Path::new(f), who());
                }
            } else {
                for f in walk(&root) { add(origin, &root, &f, who()); }
            }
        }
    }
    for b in bots::list(home) {
        for (origin, root) in bot_roots(home, &b.slug) {
            for f in walk(&root) { add(origin, &root, &f, ("", &b.name, "bot", "", Some(b.slug.clone()))); }
        }
    }
    out.sort_by_key(|f| std::cmp::Reverse(f.at_ms));
    out.truncate(LIBRARY_LIMIT);
    Ok(out)
}

/// Plain files below `root`, links not followed.
pub(crate) fn walk(root: &Path) -> Vec<PathBuf> {
    let (mut out, mut todo) = (vec![], vec![(root.to_path_buf(), 8)]);
    while let Some((d, depth)) = todo.pop() {
        for e in fs::read_dir(d).into_iter().flatten().flatten() {
            let Ok(t) = e.file_type() else { continue };
            if e.file_name().to_string_lossy().starts_with('.') { continue; }
            if t.is_dir() && depth > 0 { todo.push((e.path(), depth - 1)); } else if t.is_file() { out.push(e.path()); }
            if out.len() >= LIBRARY_LIMIT { return out; }
        }
    }
    out
}

/// How a file may be opened. Agents make these files, so nothing that macOS would run is ever handed to `open`.
#[derive(Debug, PartialEq)]
pub enum OpenAs { App, TextEditor, No }

pub fn open_as(name: &str) -> OpenAs {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "md" | "markdown" | "txt" | "log" | "tex" | "svg" => OpenAs::TextEditor,
        _ => match file_kind(name) {
            "image" | "media" | "sheet" | "document" => OpenAs::App,
            "code" => OpenAs::TextEditor, // `open -t` shows the text; it never runs it
            _ => OpenAs::No,
        },
    }
}

// --------------------------------------------------------------------------------------- plans and agent files

#[derive(Debug, Clone, Serialize)]
pub struct Doc {
    pub path: String,
    pub name: String,
    /// "plan" | "project" | "memory" | "you"
    pub group: String,
    /// Project or bot it belongs to; "" for your own.
    pub owner: String,
    pub size: u64,
    pub at_ms: i64,
    /// Only a project's own files. Everything under ~/.claude is read-only here.
    pub editable: bool,
}

/// Claude Code's plans, each project's agent instructions, and memory files.
pub fn docs(home: &Path, user_home: &Path) -> Vec<Doc> {
    let mut out: Vec<Doc> = vec![];
    // `root`: the real file must be inside it.
    let mut add = |group: &str, owner: &str, name: String, root: &Path, path: PathBuf, editable: bool| {
        let (Ok(p), Ok(root)) = (path.canonicalize(), root.canonicalize()) else { return };
        let Ok(m) = fs::metadata(&p) else { return };
        let path = p.to_string_lossy().into_owned();
        if !m.is_file() || !p.starts_with(root) || out.iter().any(|d| d.path == path) {
            return;
        }
        out.push(Doc { path, name, group: group.into(), owner: owner.into(), size: m.len(), at_ms: modified_ms(&m), editable });
    };
    let mds = |d: &Path| -> Vec<PathBuf> { fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "md")).collect() };
    let file = |p: &Path| p.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let claude = user_home.join(".claude");
    for p in mds(&claude.join("plans")) {
        add("plan", "", file(&p), &claude, p, false);
    }
    add("you", "", "CLAUDE.md".into(), &claude, claude.join("CLAUDE.md"), false);
    for w in Workspace::list(home) {
        for f in ["CLAUDE.md", "AGENTS.md", "CLAUDE.local.md", ".claude/CLAUDE.md"] {
            add("project", &w.slug, f.into(), &w.repo, w.repo.join(f), true);
        }
        for p in mds(&draft::project_dir(user_home, &w.repo).join("memory")) {
            add("memory", &w.slug, file(&p), &claude, p, false);
        }
    }
    for p in places(home, user_home) {
        for f in mds(&p.talks.join("memory")) {
            add("memory", if p.kind == "bot" { &p.title } else { &p.name }, file(&f), &claude, f, false);
        }
    }
    for b in bots::list(home) {
        let d = bots::dir(home, &b.slug);
        add("memory", &b.name, "memory.md".into(), &d, d.join("memory.md"), false);
    }
    for c in channels::list(home) {
        let d = channels::dir(home, &c.slug);
        add("memory", &format!("#{}", c.name), "memory.md".into(), &d, d.join("memory.md"), false);
    }
    out.retain(|d| d.size > 0 || d.group == "project");
    out.sort_by_key(|d| std::cmp::Reverse(d.at_ms));
    out
}

const DOC_LIMIT: u64 = 1024 * 1024;

fn own_doc(home: &Path, user_home: &Path, path: &str) -> Result<Doc> {
    let p = Path::new(path).canonicalize().context("That file is not there any more.")?;
    let d = docs(home, user_home).into_iter().find(|d| Path::new(&d.path) == p).context("Rinne only opens plans and agent files it lists.")?;
    if d.size > DOC_LIMIT {
        bail!("{} is larger than 1 MB. Open it in your editor.", d.name);
    }
    Ok(d)
}

pub fn doc_read(home: &Path, user_home: &Path, path: &str) -> Result<String> {
    Ok(fs::read_to_string(own_doc(home, user_home, path)?.path)?)
}

/// `base` is the text the edit started from: if the file changed since, nothing is written.
pub fn doc_save(home: &Path, user_home: &Path, path: &str, base: &str, text: &str) -> Result<()> {
    let d = own_doc(home, user_home, path)?;
    if !d.editable {
        bail!("{} is read-only in Rinne.", d.name);
    }
    if text.len() as u64 > DOC_LIMIT {
        bail!("That is over 1 MB. Make it shorter.");
    }
    let p = Path::new(&d.path);
    if fs::read_to_string(p)? != base {
        bail!("{} changed on disk since you opened it. Your edit is still in the box: copy it, open the file again and redo it.", d.name);
    }
    use std::os::unix::fs::PermissionsExt;
    let mode = fs::metadata(p)?.permissions().mode() & 0o777;
    write_atomic(p, text.as_bytes(), mode)
}

fn write_private(p: &Path, bytes: &[u8]) -> Result<()> {
    write_atomic(p, bytes, 0o600)
}

pub(crate) fn write_atomic(p: &Path, bytes: &[u8], mode: u32) -> Result<()> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let name = p.file_name().context("not a file")?.to_string_lossy().into_owned();
    let tmp = p.with_file_name(format!(".{name}.{}-{}.tmp", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    // create_new: never writes through a link someone left at that name
    let mut f = fs::OpenOptions::new().write(true).create_new(true).mode(mode).open(&tmp)?;
    let done = f.write_all(bytes).and_then(|_| f.set_permissions(fs::Permissions::from_mode(mode))).and_then(|_| f.sync_all()).and_then(|_| fs::rename(&tmp, p));
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    Ok(done?)
}

// --------------------------------------------------------------------------------------------------- search

/// "All of these words, any case."
pub struct Words(Vec<String>);

impl Words {
    pub fn new(q: &str) -> Words {
        Words(q.to_lowercase().split_whitespace().map(str::to_owned).collect())
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub fn hit(&self, text: &str) -> bool {
        let t = text.to_lowercase();
        !self.0.is_empty() && self.0.iter().all(|w| t.contains(w.as_str()))
    }
    /// Cheap check on a raw transcript, before it is parsed: each word as JSON writes it.
    fn maybe(&self, raw: &str) -> bool {
        let t = raw.to_lowercase();
        self.0.iter().all(|w| {
            let j = serde_json::to_string(w).unwrap_or_default();
            t.contains(&j[1..j.len() - 1])
        })
    }
    /// About 160 letters around the first word found, on one line.
    pub fn snippet(&self, text: &str) -> String {
        let low = text.to_lowercase();
        // Lower case can change the length of a few letters; then the place is unknown and the start is shown.
        let at = if low.len() == text.len() { self.0.iter().filter_map(|w| low.find(w.as_str())).min().unwrap_or(0) } else { 0 };
        let mut from = at.saturating_sub(60);
        while !text.is_char_boundary(from) { from -= 1; }
        let part: String = text[from..].chars().take(160).collect();
        let cut = from + part.len() < text.len();
        format!("{}{}{}", if from > 0 { "…" } else { "" }, part.split_whitespace().collect::<Vec<_>>().join(" "), if cut { "…" } else { "" })
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Hit {
    /// "project" | "session" | "bot" | "channel" | "message" | "file" | "plan" | "schedule" | "workflow"
    pub kind: String,
    pub title: String,
    pub sub: String,
    pub snippet: String,
    pub at_ms: i64,
    pub project: String,
    pub terminal: String,
    pub bot: Option<String>,
    /// A post in this channel, or the channel itself.
    pub channel: Option<String>,
    /// A file, a plan, or (kind "message") the transcript.
    pub path: String,
    /// Which entry of the transcript (see [`entries`]).
    pub entry: Option<usize>,
    /// Merged or discarded.
    pub archived: bool,
    pub discarded: bool,
    /// More hits in the same conversation that are not listed.
    pub more: usize,
}

const PER_TALK: usize = 3;
const HIT_LIMIT: usize = 200;

/// Titles first (projects, sessions, bots, workflows, schedules, plans, files), then, unless `titles_only`, the full
/// text of every conversation, newest first. `alive` turns false when a newer search replaced this one.
// ponytail: reads the transcripts on every search; build a text index when that takes more than a second or two.
pub fn search(home: &Path, user_home: &Path, q: &str, titles_only: bool, files: &[LibFile], alive: &dyn Fn() -> bool) -> Vec<Hit> {
    let w = Words::new(q);
    let mut out: Vec<Hit> = vec![];
    if w.is_empty() {
        return out;
    }
    let hit = |kind: &str, title: &str, sub: String| Hit { kind: kind.into(), title: title.into(), sub, ..Default::default() };
    for ws in Workspace::list(home) {
        if w.hit(&ws.slug) {
            // The Sessions page opens a project through one of its sessions: its newest.
            let terminal = ws.registry().ok().and_then(|r| r.sessions.iter().rev().find(|s| s.status != "discarded").map(|s| format!("{}--{}", ws.slug, s.name))).unwrap_or_default();
            out.push(Hit { project: ws.slug.clone(), terminal, ..hit("project", &ws.slug, ws.repo.to_string_lossy().into_owned()) });
        }
    }
    let mut places = places(home, user_home);
    places.sort_by_key(|p| std::cmp::Reverse(p.created_ms));
    let from = |p: &Place| Hit { project: p.project.clone(), terminal: p.terminal.clone(), bot: p.bot.clone(), archived: p.status != "active", discarded: p.status == "discarded", at_ms: p.created_ms, ..Default::default() };
    for p in places.iter().filter(|p| p.kind == "session" && w.hit(&format!("{} {} {}", p.project, p.name, p.title))) {
        out.push(Hit { kind: "session".into(), title: p.name.clone(), sub: if p.title.is_empty() { p.project.clone() } else { format!("{} · {}", p.project, p.title) }, ..from(p) });
    }
    for b in bots::list(home).into_iter().filter(|b| w.hit(&format!("{} {}", b.name, b.role))) {
        out.push(Hit { bot: Some(b.slug.clone()), ..hit("bot", &b.name, b.role) });
    }
    for c in channels::list(home).into_iter().filter(|c| w.hit(&c.name)) {
        out.push(Hit { channel: Some(c.slug.clone()), ..hit("channel", &format!("#{}", c.name), c.bots.join(", ")) });
    }
    for e in fs::read_dir(home.join("workflows")).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if e.path().join("workflow.md").is_file() && w.hit(&n) {
            out.push(hit("workflow", &n, "Workflow".into()));
        }
    }
    for (name, prompt) in schedules(home) {
        if w.hit(&format!("{name} {}", if titles_only { "" } else { &prompt })) {
            out.push(Hit { snippet: w.snippet(&prompt), ..hit("schedule", &name, "Schedule".into()) });
        }
    }
    for d in docs(home, user_home) {
        let in_title = w.hit(&format!("{} {}", d.owner, d.name));
        let text = if titles_only || in_title || d.size > DOC_LIMIT { String::new() } else { fs::read_to_string(&d.path).unwrap_or_default() };
        if in_title || w.hit(&text) {
            out.push(Hit { path: d.path, at_ms: d.at_ms, snippet: w.snippet(&text), ..hit("plan", &d.name, if d.owner.is_empty() { "Your own".into() } else { d.owner }) });
        }
    }
    for f in files.iter().filter(|f| w.hit(&format!("{} {}", f.owner, f.rel))).take(50) {
        out.push(Hit { path: f.path.clone(), at_ms: f.at_ms, project: f.project.clone(), terminal: f.terminal.clone(), bot: f.bot.clone(), ..hit("file", &f.name, format!("{} · {}", f.owner, f.rel)) });
    }
    if titles_only {
        return out;
    }
    let mut talks: Vec<(i64, &Place, PathBuf)> = places.iter().flat_map(|p| transcripts(&p.talks, false).into_iter().map(move |t| (fs::metadata(&t).map(|m| modified_ms(&m)).unwrap_or(0), p, t))).collect();
    talks.sort_by_key(|t| std::cmp::Reverse(t.0));
    for (_, p, t) in talks {
        if !alive() || out.len() >= HIT_LIMIT {
            return out;
        }
        let raw = fs::read(&t).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        if !w.maybe(&raw) {
            continue;
        }
        let found: Vec<(usize, Entry)> = entries(&raw).into_iter().enumerate().filter(|(_, e)| ["user", "assistant"].contains(&e.role.as_str()) && w.hit(&e.text)).collect();
        let n = found.len();
        for (i, e) in found.into_iter().rev().take(PER_TALK) {
            let who = if e.role == "user" { "You" } else if p.kind == "bot" { &p.title } else { "Claude" };
            out.push(Hit {
                kind: "message".into(), title: if p.kind == "bot" { p.title.clone() } else { p.name.clone() }, sub: format!("{} · {who}", p.project), snippet: w.snippet(&e.text),
                at_ms: e.at_ms, path: t.to_string_lossy().into_owned(), entry: Some(i), more: n.saturating_sub(PER_TALK), ..from(p)
            });
        }
    }
    // Messages between sessions.
    let boxes = Workspace::list(home).into_iter().map(|w| (w.slug.clone(), w.dir.join("messages.jsonl"))).collect::<Vec<_>>();
    for (name, path) in boxes {
        for v in fs::read_to_string(path).unwrap_or_default().lines().rev().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
            let text = v["text"].as_str().unwrap_or("");
            if out.len() < HIT_LIMIT && w.hit(text) {
                let sub = match v["to"].as_str() { Some(to) => format!("{name} · {} to {to}", v["from"].as_str().unwrap_or("?")), None => format!("{name} · {}", v["from"].as_str().unwrap_or("channel")) };
                let terminal = v["to"].as_str().map(|to| format!("{name}--{to}")).unwrap_or_default();
                out.push(Hit { snippet: w.snippet(text), at_ms: v["at_ms"].as_i64().unwrap_or(0), project: name.clone(), terminal, ..hit("message", "Message", sub) });
            }
        }
    }
    for c in channels::list(home) {
        for m in channels::messages(home, &c.slug).into_iter().rev().filter(|m| !m.from.is_empty() && w.hit(&m.text)) {
            if out.len() < HIT_LIMIT {
                let who = if m.from == "you" { "You".to_owned() } else { format!("@{}", m.from) };
                out.push(Hit { snippet: w.snippet(&m.text), at_ms: m.at_ms as i64, channel: Some(c.slug.clone()), ..hit("message", &format!("#{}", c.name), format!("Channel · {who}")) });
            }
        }
    }
    out
}

/// (name, prompt) of every schedule; never its webhook token. An unreadable file only means no schedule hits.
fn schedules(home: &Path) -> Vec<(String, String)> {
    crate::schedule::Store::new(home).load().unwrap_or_default().into_iter().map(|r| (r.s.name, r.s.prompt)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = r#"{"type":"user","timestamp":"2026-11-30T10:00:00.000Z","message":{"role":"user","content":"Fix the Upload crash"}}
not json
{"type":"user","isMeta":true,"timestamp":"2026-11-30T10:00:00.100Z","message":{"role":"user","content":"added by Claude Code"}}
{"type":"assistant","timestamp":"2026-11-30T10:00:01.500Z","message":{"id":"m1","model":"claude-opus-5-5","content":[{"type":"text","text":"Looking."}],"usage":{"input_tokens":10,"output_tokens":1,"cache_read_input_tokens":1000,"cache_creation_input_tokens":300,"cache_creation":{"ephemeral_5m_input_tokens":100,"ephemeral_1h_input_tokens":200}}}}
{"type":"assistant","timestamp":"2026-11-30T10:00:02.000Z","message":{"id":"m1","model":"claude-opus-5-5","content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"/c/a.rs"}}],"usage":{"input_tokens":10,"output_tokens":50,"cache_read_input_tokens":1000,"cache_creation_input_tokens":300,"cache_creation":{"ephemeral_5m_input_tokens":100,"ephemeral_1h_input_tokens":200}}}}
{"type":"user","timestamp":"2026-11-30T10:00:03.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":[{"type":"text","text":"no such file"}]}]}}
{"type":"assistant","timestamp":"2026-11-30T10:00:04.000Z","message":{"id":"m2","model":"mystery-1","content":[{"type":"text","text":"Done: \"café\" fixed"}],"usage":{"input_tokens":5,"output_tokens":5}}}
{"type":"assistant","timestamp":"2026-11-30T10:00:05.000Z","message":{"id":"m3","model":"<synthetic>","content":[{"type":"text","text":"API error"}],"usage":{"input_tokens":0,"output_tokens":0}}}
"#;

    #[test]
    fn a_transcript_becomes_ordered_entries() {
        let e = entries(T);
        let roles: Vec<&str> = e.iter().map(|e| e.role.as_str()).collect();
        assert_eq!(roles, ["user", "note", "assistant", "tool", "assistant", "assistant"]);
        let t = e[3].tool.as_ref().unwrap();
        assert_eq!((t.name.as_str(), t.result.as_deref(), t.failed), ("Edit", Some("no such file"), true));
        assert_eq!(e[2].usage.unwrap().output, 50, "the reply's final count, once, on its first entry");
        assert!(e[3].usage.is_none());
        assert_eq!(e[2].model, "claude-opus-5-5");
        assert_eq!(e[2].at_ms - e[0].at_ms, 1500);
    }

    #[test]
    fn times_parse_without_a_date_library() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), 0);
        assert_eq!(parse_time("2024-02-29T12:00:00.250Z"), 1_709_208_000_250);
        assert_eq!(parse_time("2026-12-01T00:00:00.000Z"), 1_796_083_200_000);
        for bad in ["", "yesterday", "2026-13-01T00:00:00Z", "2026-12-01T00:00:00+05:30", "é026-12-01T00:00:00Z"] {
            assert_eq!(parse_time(bad), 0, "{bad}");
        }
    }

    #[test]
    fn a_reply_counts_once_and_priced_by_the_table() {
        let s = scan(T);
        assert_eq!(s.replies.len(), 2, "m1 once, m2; Claude Code's own notice is not a reply");
        assert_eq!(s.files, ["/c/a.rs"]);
        let u = s.replies[0].usage;
        assert_eq!(u, Usage { input: 10, output: 50, cache_read: 1000, write_5m: 100, write_1h: 200, fast: false });
        let want = (10.0 * 4.0 + 50.0 * 20.0 + 1000.0 * 0.20 + 100.0 * 5.0 + 200.0 * 8.0) / 1e6;
        assert!((cost("claude-opus-5-5", &u).unwrap() - want).abs() < 1e-12);
        assert_eq!(cost("mystery-1", &u), None);
        assert_eq!(cost("claude-opus-5-5", &Usage { fast: true, ..u }), None);
        assert!(cost("claude-haiku-4-5-20251001", &u).is_some() && cost("claude-opus-5-5[1m]", &u).is_some());
        assert_eq!(cost("us.anthropic.claude-opus-5-5", &u), None);
        let small = Usage { input: 100_000, ..Default::default() };
        let big = Usage { input: 100_001, ..Default::default() };
        assert!((cost("claude-haiku-5-5", &small).unwrap() - 0.01).abs() < 1e-9);
        assert!(cost("claude-haiku-5-5", &big).unwrap() > 0.05);
        // Older transcripts only have the cache-write total.
        let v: Value = serde_json::from_str(r#"{"input_tokens":1,"output_tokens":2,"cache_creation_input_tokens":7}"#).unwrap();
        assert_eq!(Usage::from(&v).unwrap().write_5m, 7);
    }

    /// A Rinne home with one repo, one session, one bot run, and their transcripts in a separate fake user home.
    struct Fix { _t: tempfile::TempDir, home: PathBuf, user: PathBuf, repo: PathBuf }

    fn fix() -> Fix {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().canonicalize().unwrap();
        let (home, user, repo) = (root.join("rinne"), root.join("user"), root.join("lantern"));
        for d in [&home, &user, &repo] { fs::create_dir_all(d).unwrap(); }
        fs::write(repo.join("CLAUDE.md"), "Use tabs.\n").unwrap();
        crate::workspace::init_repo(&repo).unwrap();
        let ws = Workspace::open_or_create(&home, &repo).unwrap();
        ws.new_session("upload-bug", "Crash when the cache is missing").unwrap();
        ws.new_session("bot-triage", "job").unwrap();
        let b = bots::Bot { slug: "triage".into(), name: "Triage".into(), role: "Sorts issues".into(), colour: "gold".into(), repo: repo.to_string_lossy().into(), job: "Sort".into(), ..Default::default() };
        bots::save(&home, &b, Some("remember labels"), true).unwrap();
        let f = Fix { home, user, repo, _t: t };
        for p in places(&f.home, &f.user) { fs::create_dir_all(&p.talks).unwrap(); }
        f
    }
    impl Fix {
        fn place(&self, name: &str) -> Place { places(&self.home, &self.user).into_iter().find(|p| p.name == name).unwrap() }
    }

    #[test]
    fn usage_groups_by_day_place_and_model_and_caches() {
        let f = fix();
        let s = f.place("upload-bug");
        assert_eq!((s.kind.as_str(), f.place("bot-triage").kind.as_str()), ("session", "bot"));
        fs::write(s.talks.join("a.jsonl"), T).unwrap();
        fs::write(s.talks.join("resumed.jsonl"), T).unwrap(); // same replies again: must not count twice
        let helper = s.talks.join("a/subagents");
        fs::create_dir_all(&helper).unwrap();
        fs::write(helper.join("agent-1.jsonl"), T.replace("\"m1\"", "\"h1\"").replace("\"m2\"", "\"h2\"")).unwrap();
        let day = 86_400_000;
        let d30 = parse_time("2026-11-30T00:00:00Z");
        let rows = usage(&f.home, &f.user, &[d30 - day, d30, d30 + day]);
        assert_eq!(rows.len(), 2, "{rows:?}");
        let opus = rows.iter().find(|r| r.model == "claude-opus-5-5").unwrap();
        assert_eq!((opus.day, opus.replies, opus.output, opus.cache_write), (1, 2, 100, 600), "its own reply and its helper's");
        assert!(opus.cost.unwrap() > 0.0);
        assert_eq!(rows.iter().find(|r| r.model == "mystery-1").unwrap().cost, None);
        assert!(usage(&f.home, &f.user, &[d30 + day]).is_empty(), "before the first day");

        let pl = places(&f.home, &f.user);
        assert_eq!(scan_all(&f.home, &pl).1, 0, "nothing changed, nothing read");
        fs::write(s.talks.join("a.jsonl"), format!("{T}\n")).unwrap();
        assert_eq!(scan_all(&f.home, &pl).1, 1, "only the changed file");
        fs::write(cache_path(&f.home), "broken").unwrap();
        assert_eq!(scan_all(&f.home, &pl).1, 3, "a broken cache is rebuilt");
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(cache_path(&f.home)).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn discarded_sessions_keep_their_usage() {
        let f = fix();
        fs::write(f.place("upload-bug").talks.join("a.jsonl"), T).unwrap();
        Workspace::open(&f.home, "lantern").unwrap().discard("upload-bug").unwrap();
        assert_eq!(f.place("upload-bug").status, "discarded");
        assert_eq!(usage(&f.home, &f.user, &[0]).len(), 2);
    }

    #[test]
    fn library_lists_own_files_and_refuses_the_rest() {
        let f = fix();
        let s = f.place("upload-bug");
        fs::write(s.copy.join("notes.md"), "hi").unwrap();
        fs::write(s.copy.join("CLAUDE.md"), "committed later").unwrap();
        fs::create_dir_all(s.dir.join("attachments")).unwrap();
        fs::write(s.dir.join("attachments/shot.png"), "x").unwrap();
        fs::write(s.dir.join("settings.json"), "{}").unwrap();
        let outside = f.repo.parent().unwrap().join("secret.txt");
        fs::write(&outside, "s").unwrap();
        std::os::unix::fs::symlink(&outside, s.copy.join("link.txt")).unwrap();
        let bd = f.home.join("bots/triage/attachments");
        fs::create_dir_all(&bd).unwrap();
        fs::write(bd.join("data.csv"), "a,b").unwrap();

        let l = library(&f.home, &f.user).unwrap();
        let mut names: Vec<(&str, &str, &str)> = l.iter().map(|x| (x.name.as_str(), x.kind.as_str(), x.origin.as_str())).collect();
        names.sort();
        assert_eq!(names, [("CLAUDE.md", "document", "changed"), ("data.csv", "sheet", "attachment"), ("notes.md", "document", "changed"), ("shot.png", "image", "attachment")]);

        assert!(library_path(&f.home, &s.copy.join("notes.md")).is_ok());
        for bad in [s.copy.join("link.txt"), outside.clone(), s.copy.join("../settings.json"), f.home.join("bots/triage/bot.md"), s.copy.clone(), PathBuf::from("/etc/hosts")] {
            assert!(library_path(&f.home, &bad).is_err(), "{}", bad.display());
        }

        folder(&f.home, "", "Reports").unwrap();
        assert!(folder(&f.home, "", "Reports").is_err() && folder(&f.home, "", " ").is_err());
        let notes = s.copy.join("notes.md");
        mark(&f.home, &notes, true, "Reports").unwrap();
        assert!(mark(&f.home, &notes, true, "Nope").is_err() && mark(&f.home, &outside, true, "").is_err());
        folder(&f.home, "Reports", "Weekly").unwrap();
        let x = library(&f.home, &f.user).unwrap().into_iter().find(|x| x.name == "notes.md").unwrap();
        assert!(x.favourite && x.folder == "Weekly");
        folder(&f.home, "Weekly", "").unwrap();
        assert_eq!(marks(&f.home).unwrap().files.values().next().unwrap(), &(true, String::new()), "the file stays a favourite");
        fs::write(marks_path(&f.home), "{").unwrap();
        assert!(mark(&f.home, &notes, false, "").is_err(), "never overwrites marks it could not read");
    }

    #[test]
    fn a_merged_sessions_files_stay_in_the_library() {
        let f = fix();
        let s = f.place("upload-bug");
        fs::write(s.copy.join("fix.rs"), "fn x() {}").unwrap();
        let line = serde_json::json!({"type": "assistant", "message": {"id": "w", "content": [
            {"type": "tool_use", "name": "Write", "input": {"file_path": s.copy.join("fix.rs")}},
            {"type": "tool_use", "name": "Write", "input": {"file_path": "/etc/hosts"}}]}});
        fs::write(s.talks.join("a.jsonl"), line.to_string()).unwrap();
        Workspace::open(&f.home, "lantern").unwrap().merge("upload-bug").unwrap();
        assert_eq!(library(&f.home, &f.user).unwrap().iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["fix.rs"]);
    }

    #[test]
    fn a_copy_swapped_for_a_link_is_not_a_library_folder() {
        let f = fix();
        let s = f.place("bot-triage");
        fs::rename(&s.copy, s.dir.join("real")).unwrap();
        std::os::unix::fs::symlink(&f.repo, &s.copy).unwrap();
        assert!(library_path(&f.home, &s.copy.join("CLAUDE.md")).is_err());
        assert!(library_path(&f.home, &f.repo.join("CLAUDE.md")).is_err());
    }

    #[test]
    fn nothing_that_macos_would_run_is_opened() {
        for n in ["run.command", "x.app", "a.terminal", "b.pkg", "c.webloc", "noext", "d.scpt", "e.docm", "f.jar", "g.workflow"] {
            assert_eq!(open_as(n), OpenAs::No, "{n}");
        }
        for n in ["a.sh", "a.py", "a.html", "README.md", "a.svg"] { assert_eq!(open_as(n), OpenAs::TextEditor, "{n}"); }
        for n in ["a.png", "a.PDF", "a.csv", "a.mp4"] { assert_eq!(open_as(n), OpenAs::App, "{n}"); }
    }

    #[test]
    fn plans_are_read_only_and_project_files_are_editable() {
        let f = fix();
        let plans = f.user.join(".claude/plans");
        fs::create_dir_all(&plans).unwrap();
        fs::write(plans.join("big-plan.md"), "# Plan").unwrap();
        fs::write(f.user.join("private.md"), "no").unwrap();
        std::os::unix::fs::symlink(f.user.join("private.md"), f.repo.join("AGENTS.md")).unwrap(); // leaves the repo
        let d = docs(&f.home, &f.user);
        let mut got: Vec<(&str, &str, bool)> = d.iter().map(|d| (d.group.as_str(), d.name.as_str(), d.editable)).collect();
        got.sort();
        assert_eq!(got, [("memory", "memory.md", false), ("plan", "big-plan.md", false), ("project", "CLAUDE.md", true)]);

        let c = f.repo.join("CLAUDE.md");
        let cs = c.to_string_lossy().into_owned();
        assert_eq!(doc_read(&f.home, &f.user, &cs).unwrap(), "Use tabs.\n");
        assert!(doc_save(&f.home, &f.user, &cs, "stale", "x").unwrap_err().to_string().contains("changed on disk"));
        doc_save(&f.home, &f.user, &cs, "Use tabs.\n", "Use spaces.\n").unwrap();
        assert_eq!(fs::read_to_string(&c).unwrap(), "Use spaces.\n");
        assert!(!fs::read_dir(&f.repo).unwrap().flatten().any(|e| e.file_name().to_string_lossy().ends_with(".tmp")));
        let p = plans.join("big-plan.md").to_string_lossy().into_owned();
        assert!(doc_save(&f.home, &f.user, &p, "# Plan", "x").unwrap_err().to_string().contains("read-only"));
        for bad in [f.user.join("private.md"), f.repo.join("AGENTS.md"), PathBuf::from("/etc/hosts"), plans.join("../../private.md")] {
            assert!(doc_read(&f.home, &f.user, &bad.to_string_lossy()).is_err(), "{}", bad.display());
        }
    }

    #[test]
    fn search_finds_titles_and_conversation_text_even_when_discarded() {
        let f = fix();
        let s = f.place("upload-bug");
        fs::write(s.talks.join("a.jsonl"), T).unwrap();
        let sched: crate::schedule::Record = serde_json::from_str(r#"{"id":"s1","name":"Morning upload check","prompt":"look","target":{"kind":"project","slug":"lantern","track":""},"when":{"kind":"daily","time":540},"on":true,"missed":"skip","clock":{"cursor":0},"token":"deadbeef"}"#).unwrap();
        crate::schedule::Store::new(&f.home).save(&[sched]).unwrap();
        assert!(search(&f.home, &f.user, "deadbeef", false, &[], &|| true).is_empty(), "a webhook token is never searchable");
        let ws = Workspace::open(&f.home, "lantern").unwrap();
        ws.message("bot-triage", "upload-bug", "please look at the gauge").unwrap();
        ws.discard("upload-bug").unwrap();
        let go = |q: &str, titles: bool| search(&f.home, &f.user, q, titles, &[], &|| true);
        let kinds = |h: &[Hit]| h.iter().map(|x| x.kind.clone()).collect::<Vec<_>>();
        assert_eq!(kinds(&go("upload", true)), ["session", "schedule"]);
        let h = go("UPLOAD crash", false);
        assert_eq!(kinds(&h), ["session", "message"], "all words, any case: {h:?}");
        assert!(h[1].archived && h[1].entry == Some(0) && h[1].snippet.contains("Fix the Upload crash"));
        assert_eq!(entries(T)[h[1].entry.unwrap()].text, "Fix the Upload crash");
        assert_eq!(go("\"café\"", false).len(), 1, "quotes and letters with accents, as JSON writes them");
        assert_eq!(go("added by claude", false).len(), 0, "text Claude Code added is not the talk");
        assert_eq!(kinds(&go("gauge", false)), ["message"]);
        assert_eq!(kinds(&go("tabs", false)), ["plan"], "inside agent files too");
        assert_eq!(kinds(&go("lantern", true)), ["project", "session", "plan"]);
        assert!(go("   ", false).is_empty());
        assert!(search(&f.home, &f.user, "crash fix", false, &[], &|| false).is_empty(), "a newer search stops this one");
        let t = s.talks.join("a.jsonl");
        assert!(own_transcript(&f.home, &f.user, &t).is_ok());
        fs::write(f.user.join(".claude/other.jsonl"), T).unwrap();
        assert!(own_transcript(&f.home, &f.user, &f.user.join(".claude/other.jsonl")).is_err());
    }

    #[test]
    fn bots_channels_and_their_files_are_found() {
        let f = fix();
        let ws = Workspace::open(&f.home, "lantern").unwrap();
        let long = bots::Bot { name: "A bot with quite a long name to fit".into(), repo: f.repo.to_string_lossy().into(), job: "j".into(), ..Default::default() };
        let slug = bots::save(&f.home, &long, None, true).unwrap();
        ws.new_session(&bots::session_base("lantern", &slug), "job").unwrap();
        let p = f.place(&bots::session_base("lantern", &slug));
        assert_eq!((p.kind.as_str(), p.bot.as_deref()), ("bot", Some(slug.as_str())), "a name cut to fit the terminal engine");
        let c = channels::Channel { name: "Release room".into(), bots: vec!["triage".into()], ..Default::default() };
        channels::save(&f.home, &c).unwrap();
        let post = |from: &str, text: &str| channels::append(&f.home, "release-room", &channels::Message { from: from.into(), text: text.into(), at_ms: 5, ..Default::default() }).unwrap();
        post("you", "is the gasket ready?");
        post("triage", "the gasket is ready");
        post("", "gasket note from Rinne");
        let h = search(&f.home, &f.user, "gasket", false, &[], &|| true);
        assert_eq!(h.iter().map(|x| (x.kind.as_str(), x.title.as_str(), x.channel.as_deref())).collect::<Vec<_>>(), [("message", "#Release room", Some("release-room")); 2]);
        assert_eq!(search(&f.home, &f.user, "release", true, &[], &|| true)[0].kind, "channel");
        let src = f.user.join("log.txt");
        fs::write(&src, "x").unwrap();
        let a = bots::attach(&f.home, &slug, &src).unwrap();
        assert!(library(&f.home, &f.user).unwrap().iter().any(|l| l.name == "log.txt" && l.bot.as_deref() == Some(slug.as_str())));
        assert!(library_path(&f.home, &a).is_ok());
    }

    #[test]
    fn snippets_never_split_a_letter() {
        let w = Words::new("needle");
        let long = format!("{}needle{}", "é".repeat(200), "ü".repeat(300));
        let s = w.snippet(&long);
        assert!(s.starts_with('…') && s.ends_with('…') && s.contains("needle"));
        w.snippet("İİİ needle"); // lower case is longer than the text
        assert_eq!(w.snippet(""), "");
    }
}
