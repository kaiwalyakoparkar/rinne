//! A bot's chat read from its Claude Code transcript, and Claude Code's question screens read as rows, so an answer can
//! check what is on screen before a key is pressed. Screens checked against Claude Code 2.1.333.

use crate::draft::{human_text, step_text};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone, Default, Serialize)]
pub struct Step {
    pub tool: String,
    pub input: String,
    pub output: String,
    /// From the call to its result (time waiting for your approval counts). None = still running.
    pub ms: Option<u64>,
    pub failed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Item {
    /// Stable across reloads: the transcript line's uuid plus the block's place in it.
    pub id: String,
    /// "user" | "bot" | "step"
    pub kind: String,
    pub text: String,
    pub at: String,
    pub step: Option<Step>,
    /// Your message: pictures Claude Code took out of its text (it leaves "[Image #n]"), from its note of where each
    /// came from.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
}

/// Claude Code's note after a message with a pasted picture: "[Image source: /p.png]" or
/// "[Image: source: /p.png, original 3024x1964, displayed at …]". Checked against Claude Code 2.1.334.
fn picture_source(note: &str) -> Option<&str> {
    let rest = note.strip_prefix("[Image source: ").or_else(|| note.strip_prefix("[Image: source: "))?;
    let end = rest.find(", original ").or_else(|| rest.rfind(']'))?;
    Some(&rest[..end]).filter(|p| p.starts_with('/'))
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Opt {
    pub label: String,
    pub description: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Q {
    pub question: String,
    pub header: String,
    #[serde(rename = "multiSelect")]
    pub multi: bool,
    pub options: Vec<Opt>,
}

/// Claude's open AskUserQuestion, or a plan it wants approved.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Asking {
    pub id: String,
    pub questions: Vec<Q>,
    pub plan: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Chat {
    pub items: Vec<Item>,
    pub model: String,
    pub used: u64,
    pub window: u64,
    pub asking: Option<Asking>,
    /// The usage-limit message, when it is the last thing that happened.
    pub limit: Option<String>,
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n { s.to_owned() } else { s.chars().take(n).collect::<String>() + "…" }
}

fn block_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// Milliseconds since 1970 of "2026-12-01T17:34:35.014Z" (UTC, as Claude Code writes it).
pub fn iso_ms(s: &str) -> Option<i64> {
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (h, mi, sec) = (n(11..13)?, n(14..16)?, n(17..19)?);
    let ms = if s.get(19..20) == Some(".") { n(20..23).unwrap_or(0) } else { 0 };
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    Some((((days * 24 + h) * 60 + mi) * 60 + sec) * 1000 + ms)
}

/// Context window of a model, from Anthropic's published sizes: 1M for 4.6 and later, 200k before that.
pub fn window(model: &str) -> u64 {
    let nums: Vec<u32> = model.split('-').filter_map(|p| p.parse().ok()).filter(|n| *n < 100).collect();
    match nums.as_slice() {
        [a, b, ..] if (*a, *b) >= (4, 6) => 1_000_000,
        [a] if *a >= 5 => 1_000_000,
        _ => 200_000,
    }
}

fn is_limit(text: &str) -> bool {
    let t = text.to_lowercase();
    t.contains("limit") && (t.contains("hit your") || t.contains("reached") || t.contains("resets"))
}

pub fn parse(jsonl: &str, copy: &Path) -> Chat {
    let mut c = Chat::default();
    let mut open: HashMap<String, (usize, i64)> = HashMap::new(); // tool_use id -> (item, started)
    let mut asks: Vec<Asking> = vec![];
    for v in jsonl.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
        if v["isSidechain"] == true {
            continue;
        }
        let at = v["timestamp"].as_str().unwrap_or("").to_owned();
        let uuid = v["uuid"].as_str().unwrap_or("");
        // A message typed while Claude worked is kept as an attachment, not as a user line.
        let queued = (v["type"] == "attachment" && v["attachment"]["type"] == "queued_command").then(|| block_text(&v["attachment"]["prompt"])).filter(|s| !s.trim().is_empty());
        if let Some(text) = queued.or_else(|| human_text(&v)) {
            c.limit = None;
            c.items.push(Item { id: uuid.into(), kind: "user".into(), text, at, step: None, files: vec![] });
            continue;
        }
        if v["type"] == "user" {
            let sources = v["message"]["content"].as_array().into_iter().flatten().filter_map(|b| picture_source(b["text"].as_str()?));
            if let Some(you) = c.items.last_mut().filter(|i| i.kind == "user") {
                you.files.extend(sources.map(str::to_owned));
            }
            for b in v["message"]["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_result") {
                let id = b["tool_use_id"].as_str().unwrap_or("");
                asks.retain(|a| a.id != id);
                if let Some((i, start)) = open.remove(id) {
                    if let Some(s) = c.items[i].step.as_mut() {
                        s.ms = Some(iso_ms(&at).map(|e| (e - start).max(0) as u64).unwrap_or(0));
                        s.failed = b["is_error"] == true;
                        s.output = clip(block_text(&b["content"]).trim(), 4000);
                    }
                }
            }
            continue;
        }
        if v["type"] != "assistant" {
            continue;
        }
        let m = &v["message"];
        if m["model"].as_str().is_some_and(|x| !x.starts_with('<')) {
            c.model = m["model"].as_str().unwrap_or("").to_owned();
            let u = &m["usage"];
            let n = |k: &str| u[k].as_u64().unwrap_or(0);
            let used = n("input_tokens") + n("cache_read_input_tokens") + n("cache_creation_input_tokens") + n("output_tokens");
            if used > 0 { c.used = used; }
        }
        for (i, b) in m["content"].as_array().into_iter().flatten().enumerate() {
            match b["type"].as_str() {
                Some("text") => {
                    let text = b["text"].as_str().unwrap_or("").trim().to_owned();
                    if text.is_empty() { continue; }
                    c.limit = (v["isApiErrorMessage"] == true && is_limit(&text)).then(|| text.clone());
                    c.items.push(Item { id: format!("{uuid}:{i}"), kind: "bot".into(), text, at: at.clone(), step: None, files: vec![] });
                }
                Some("tool_use") => {
                    let tool = b["name"].as_str().unwrap_or("").to_owned();
                    let id = b["id"].as_str().unwrap_or("").to_owned();
                    let input = &b["input"];
                    let text = match tool.as_str() {
                        "AskUserQuestion" => {
                            let questions: Vec<Q> = serde_json::from_value(input["questions"].clone()).unwrap_or_default();
                            let t = format!("Asked: {}", questions.first().map(|q| q.question.as_str()).unwrap_or("a question"));
                            asks.push(Asking { id: id.clone(), questions, plan: None });
                            t
                        }
                        "ExitPlanMode" => {
                            asks.push(Asking { id: id.clone(), questions: vec![], plan: Some(input["plan"].as_str().unwrap_or("").to_owned()) });
                            "Showed its plan".into()
                        }
                        t => step_text(t, input, copy),
                    };
                    open.insert(id, (c.items.len(), iso_ms(&at).unwrap_or(0)));
                    let full = input.as_object().map(|o| o.iter().map(|(k, v)| format!("{k}: {}", v.as_str().map(str::to_owned).unwrap_or_else(|| v.to_string()))).collect::<Vec<_>>().join("\n")).unwrap_or_default();
                    c.items.push(Item { id: format!("{uuid}:{i}"), kind: "step".into(), text, at: at.clone(), step: Some(Step { tool, input: clip(&full, 2000), ..Step::default() }), files: vec![] });
                }
                _ => {}
            }
        }
    }
    // A question you typed past (Esc, then a message) never gets a result line in some versions: only the last thing counts.
    let last = c.items.iter().rposition(|i| i.kind == "user").map(|i| c.items[i].at.clone()).unwrap_or_default();
    c.asking = asks.pop().filter(|a| open.get(&a.id).is_some_and(|(i, _)| c.items[*i].at >= last));
    c.window = window(&c.model).max(if c.used > 200_000 { 1_000_000 } else { 0 });
    c
}

/// A prompt a schedule sent (schedule::compose says so in it).
pub fn scheduled(text: &str) -> bool {
    schedule_of(text).is_some()
}

/// The id of the schedule that sent this prompt; "" for a prompt from before the note named it.
pub fn schedule_of(text: &str) -> Option<&str> {
    const NOTE: &str = "(Started by a Rinne schedule";
    let rest = &text[text.find(NOTE)? + NOTE.len()..];
    if rest.starts_with('.') {
        return Some("");
    }
    rest.strip_prefix(' ')?.split(['.', ' ', ')']).next().filter(|id| !id.is_empty())
}

/// How a schedule's run ended in a bot's chat, worked out from the chat (not stored).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RunEnd {
    /// working | replied | quiet
    pub outcome: &'static str,
    /// The reply, on one line, cut to about 200 characters.
    pub reply: Option<String>,
    pub took_ms: Option<i64>,
}

/// The run of schedule `id` at `at_ms` in this chat: its marker is the first prompt from that schedule at or after the
/// run (less two minutes: the run is logged once the prompt went out; while one run's prompt waits, the next is
/// skipped). Old prompts that do not name their schedule count too. `working`: this chat is running a turn now.
/// Returns (the marker's time, how it ended); None when the run is not in this chat or ended without a reply.
pub fn run_end(c: &Chat, id: &str, at_ms: i64, working: bool, now_ms: i64) -> Option<(i64, RunEnd)> {
    // ponytail: a legacy prompt (no id) can be another schedule's; only for chats from before ids were in the note.
    let (i, start) = c.items.iter().enumerate().find_map(|(n, it)| {
        let t = iso_ms(&it.at)?;
        (it.kind == "user" && t >= at_ms - 120_000 && schedule_of(&it.text).is_some_and(|s| s == id || s.is_empty())).then_some((n, t))
    })?;
    let end = c.items[i + 1..].iter().position(|x| x.kind == "user").map_or(c.items.len(), |n| i + 1 + n);
    let reply = c.items[i + 1..end].iter().rev().find(|x| x.kind == "bot");
    // A turn that has said nothing yet and is not ten minutes old is still on its way.
    if end == c.items.len() && (working || reply.is_none() && now_ms - start < 600_000) {
        return Some((start, RunEnd { outcome: "working", reply: None, took_ms: None }));
    }
    let r = reply?;
    let took_ms = iso_ms(&r.at).map(|t| t - start);
    if r.text.trim() == crate::schedule::NO_UPDATE {
        return Some((start, RunEnd { outcome: "quiet", reply: None, took_ms }));
    }
    let line = r.text.split_whitespace().collect::<Vec<_>>().join(" ");
    let reply = if line.chars().count() > 200 { format!("{}…", line.chars().take(200).collect::<String>().trim_end()) } else { line };
    Some((start, RunEnd { outcome: "replied", reply: Some(reply), took_ms }))
}

/// The newest reply that is news: a scheduled turn that ended in only [[no-update]], or is still working, is not.
pub fn last_news(c: &Chat, working: bool) -> Option<&Item> {
    let mut end = c.items.len();
    let mut last = true;
    while end > 0 {
        let start = c.items[..end].iter().rposition(|i| i.kind == "user").unwrap_or(0);
        let turn = &c.items[start..end];
        let reply = turn.iter().rev().find(|i| i.kind == "bot");
        let quiet = turn[0].kind == "user" && scheduled(&turn[0].text) && ((last && working) || reply.is_some_and(|r| r.text.trim() == crate::schedule::NO_UPDATE));
        if let Some(r) = reply.filter(|_| !quiet) {
            return Some(r);
        }
        (end, last) = (start, false);
    }
    None
}

/// Some menu is up (resume an old chat, pick an option): its key hints are the last thing on screen. Typing there would
/// answer it.
pub fn menu_up(screen: &str) -> bool {
    screen.lines().rev().filter(|l| !l.trim().is_empty()).take(3).any(|l| ["Enter to confirm", "Enter to select", "Esc to cancel", "Esc to exit"].iter().any(|h| l.contains(h)))
}

/// Which transcript is the running chat: the newest one written since the bot was started (covers /clear in its
/// terminal), else the one it was started with, else (nothing written yet) none. Before chat.json: the newest.
pub fn current_of(files: &[(String, u64)], current: &str, since: u64) -> Option<usize> {
    let newest = files.iter().enumerate().max_by_key(|(_, f)| f.1);
    if current.is_empty() {
        return newest.map(|(i, _)| i);
    }
    newest.filter(|(_, f)| f.1 >= since).map(|(i, _)| i).or_else(|| files.iter().position(|f| f.0 == current))
}

/// The bot's answer to the user line that contains `marker`: every text after it, up to the next user line.
pub fn reply_after(c: &Chat, marker: &str) -> Option<String> {
    let i = c.items.iter().rposition(|x| x.kind == "user" && x.text.contains(marker))?;
    let t: Vec<&str> = c.items[i + 1..].iter().take_while(|x| x.kind != "user").filter(|x| x.kind == "bot").map(|x| x.text.as_str()).collect();
    t.last().map(|s| s.to_string())
}

// ---- screens ----

fn squash(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub cursor: bool,
    pub label: String,
    pub checked: Option<bool>,
}

/// Lines of the dialog that starts with `head` (it may wrap over lines). The last one on screen wins.
fn dialog<'a>(lines: &[&'a str], head: &str) -> Option<Vec<&'a str>> {
    let head = squash(head);
    if head.is_empty() {
        return None;
    }
    let start = (0..lines.len()).rev().find(|&i| !lines[i].trim().is_empty() && {
        let mut got = String::new();
        for l in &lines[i..] {
            if l.trim().is_empty() { break; }
            got = squash(&format!("{got} {l}"));
            if got.len() >= head.len() { break; }
        }
        got == head
    })?;
    let mut n = start;
    let mut got = String::new();
    while squash(&got) != head {
        got = format!("{got} {}", lines[n]);
        n += 1;
    }
    Some(lines[n..].to_vec())
}

/// Rows you can move to: "❯ 1. Label", "  2. [ ] Label", and the unnumbered Submit of a several-choice question.
fn rows(lines: &[&str]) -> Vec<Row> {
    let mut out = vec![];
    let mut next = 1;
    for l in lines {
        let t = l.trim_start();
        let (cursor, t) = match t.strip_prefix('❯') { Some(r) => (true, r.trim_start()), None => (false, t) };
        let t = t.trim_end();
        if let Some(r) = t.strip_prefix(&format!("{next}.")).filter(|r| r.starts_with(' ')) {
            let r = r.trim_start();
            let (checked, label) = if let Some(x) = r.strip_prefix("[ ]") { (Some(false), x) } else if r.starts_with('[') && r.chars().nth(2) == Some(']') { (Some(true), r.split_once(']').map_or("", |(_, x)| x)) } else { (None, r) };
            out.push(Row { cursor, label: squash(label), checked });
            next += 1;
        } else if (t == "Submit" || t == "Next") && next > 1 {
            out.push(Row { cursor, label: t.into(), checked: None });
        }
    }
    out
}

/// The rows of question `q`, only if that very question with those very options is what the screen shows.
pub fn question_rows(screen: &str, q: &Q) -> Option<Vec<Row>> {
    let lines: Vec<&str> = screen.lines().collect();
    let d = dialog(&lines, &q.question)?;
    if !d.iter().any(|l| l.contains("Esc to cancel")) || !d.iter().any(|l| l.contains("Enter to select")) {
        return None;
    }
    let r = rows(&d);
    let labels_match = q.options.iter().enumerate().all(|(i, o)| r.get(i).is_some_and(|x| !x.label.is_empty() && squash(&o.label).starts_with(&x.label) && x.checked.is_some() == q.multi));
    (labels_match && r.len() > q.options.len() && r.iter().filter(|x| x.cursor).count() == 1 && (!q.multi || r.iter().any(|x| x.label == "Submit" || x.label == "Next"))).then_some(r)
}

/// "Review your answers" with the cursor on "Submit answers", listing every one of these questions.
pub fn review_ready(screen: &str, qs: &[Q]) -> bool {
    let lines: Vec<&str> = screen.lines().collect();
    let Some(d) = dialog(&lines, "Review your answers") else { return false };
    let flat = squash(&d.join(" "));
    qs.iter().all(|q| flat.contains(&squash(&q.question))) && rows(&d).first().is_some_and(|r| r.cursor && r.label == "Submit answers")
}

/// Plan approval on screen: (rows, the row that approves and asks before edits, the row that says no).
pub fn plan_rows(screen: &str) -> Option<(Vec<Row>, Option<usize>, Option<usize>)> {
    let lines: Vec<&str> = screen.lines().collect();
    let start = lines.iter().rposition(|l| { let t = squash(l); t.ends_with("Exit plan mode?") || t.ends_with("Would you like to proceed?") })?;
    let r = rows(&lines[start + 1..]);
    if r.iter().filter(|x| x.cursor).count() != 1 {
        return None;
    }
    // Never the rows that also switch off asking: those belong to the terminal, where you see what they say.
    let soft = |l: &str| { let l = l.to_lowercase(); l.starts_with("yes") && !l.contains("auto") && !l.contains("bypass") && !l.contains("skip") && (l.contains("manual") || l.contains("ask each time")) };
    let yes = r.iter().position(|x| soft(&x.label));
    let no = r.iter().position(|x| x.label.to_lowercase().starts_with("no"));
    Some((r, yes, no))
}

/// Claude Code asks before it works with an allowed folder it has not seen: (the folder, is the cursor on "Yes, add it").
pub fn folder_ask(screen: &str) -> Option<(String, bool)> {
    let lines: Vec<&str> = screen.lines().collect();
    let i = lines.iter().rposition(|l| l.contains("Adding a new directory"))?;
    let folder = lines[i + 1..].iter().map(|l| l.trim()).find(|l| !l.is_empty()).filter(|l| l.starts_with('/'))?;
    if !lines[i..].iter().any(|l| l.contains("Yes, add it")) {
        return None;
    }
    let cursor = lines[i..].iter().find(|l| l.contains('❯') && (l.contains("No, exit") || l.contains("Yes, add it")))?;
    Some((folder.to_owned(), cursor.contains("Yes, add it")))
}

/// Arrow keys from the cursor to row `to`.
pub fn moves(rows: &[Row], to: usize) -> Vec<&'static str> {
    let from = rows.iter().position(|r| r.cursor).unwrap_or(to);
    if to >= from { vec!["down"; to - from] } else { vec!["up"; from - to] }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = r#"{"type":"user","uuid":"u1","timestamp":"2026-12-01T10:00:00.000Z","origin":{"kind":"human"},"message":{"content":"Check it"}}
{"type":"assistant","uuid":"a1","timestamp":"2026-12-01T10:00:01.000Z","message":{"model":"claude-opus-5-5","usage":{"input_tokens":1200,"cache_read_input_tokens":30000,"cache_creation_input_tokens":500,"output_tokens":20},"content":[{"type":"text","text":"Reading"},{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"/c/a.md"}}]}}
{"type":"user","uuid":"r1","timestamp":"2026-12-01T10:00:03.500Z","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":"no such file"}]}}
{"type":"assistant","uuid":"s1","isSidechain":true,"timestamp":"2026-12-01T10:00:03.600Z","message":{"content":[{"type":"text","text":"helper"}]}}
{"type":"attachment","uuid":"q1","timestamp":"2026-12-01T10:00:03.700Z","attachment":{"type":"queued_command","prompt":"also this"}}
{"type":"assistant","uuid":"a2","timestamp":"2026-12-01T10:00:04.000Z","message":{"model":"claude-opus-5-5","usage":{"input_tokens":40000},"content":[{"type":"tool_use","id":"t2","name":"AskUserQuestion","input":{"questions":[{"question":"Which label fits issue 451?","header":"Label","multiSelect":false,"options":[{"label":"Bug","description":"Something is broken"},{"label":"Docs","description":"Text only"}]}]}}]}}
"#;

    #[test]
    fn transcript_becomes_messages_steps_meter_and_an_open_question() {
        let c = parse(T, Path::new("/c"));
        let k: Vec<(&str, &str)> = c.items.iter().map(|i| (i.kind.as_str(), i.text.as_str())).collect();
        assert_eq!(k, [("user", "Check it"), ("bot", "Reading"), ("step", "Read a.md"), ("user", "also this"), ("step", "Asked: Which label fits issue 451?")]);
        let s = c.items[2].step.as_ref().unwrap();
        assert_eq!((s.ms, s.failed, s.output.as_str(), s.tool.as_str()), (Some(2500), true, "no such file", "Read"));
        assert_eq!(c.items[2].id, "a1:1");
        assert_eq!((c.used, c.window, c.model.as_str()), (40000, 1_000_000, "claude-opus-5-5"));
        let a = c.asking.unwrap();
        assert_eq!((a.id.as_str(), a.questions[0].options.len()), ("t2", 2));
        let answered = format!("{T}{}\n", r#"{"type":"user","timestamp":"2026-12-01T10:00:09.000Z","message":{"content":[{"type":"tool_result","tool_use_id":"t2","content":"ok"}]}}"#);
        assert!(parse(&answered, Path::new("/c")).asking.is_none());
        let moved_on = format!("{T}{}\n", r#"{"type":"user","uuid":"u9","timestamp":"2026-12-01T10:00:09.000Z","origin":{"kind":"human"},"message":{"content":"never mind"}}"#);
        assert!(parse(&moved_on, Path::new("/c")).asking.is_none());
    }

    #[test]
    fn a_pasted_picture_keeps_its_file() {
        // Claude Code 2.1.334: the path became "[Image #3]"; a meta line after the message says where it came from.
        let t = r#"{"type":"user","uuid":"u1","timestamp":"2026-12-01T10:00:00.000Z","origin":{"kind":"human"},"message":{"content":[{"type":"text","text":"[Image #3]what is this?\n\nAttached files:\n"},{"type":"image","source":{"type":"base64","data":"x"}}]}}
{"type":"user","uuid":"m1","isMeta":true,"timestamp":"2026-12-01T10:00:00.001Z","message":{"content":[{"type":"text","text":"[Image: source: /r/attachments/Shot 1.png, original 3024x1964, displayed at 1512x982. Multiply coordinates by 2.00 to map to original image.]"},{"type":"text","text":"[Image source: /r/attachments/b.jpg]"}]}}
{"type":"assistant","uuid":"a1","timestamp":"2026-12-01T10:00:01.000Z","message":{"content":[{"type":"text","text":"A chart"}]}}
{"type":"user","uuid":"m2","isMeta":true,"timestamp":"2026-12-01T10:00:02.000Z","message":{"content":[{"type":"text","text":"[Image source: /r/late.png]"}]}}
"#;
        let c = parse(t, Path::new("/c"));
        assert_eq!(c.items[0].text, "[Image #3]what is this?\n\nAttached files:");
        assert_eq!(c.items[0].files, ["/r/attachments/Shot 1.png", "/r/attachments/b.jpg"]);
        assert!(c.items[1].files.is_empty(), "a note after the reply is not the message's");
        assert_eq!(picture_source("[Image: source: relative.png]"), None);
    }

    #[test]
    fn a_limit_message_counts_only_while_it_is_last() {
        let l = r#"{"type":"assistant","uuid":"x","isApiErrorMessage":true,"timestamp":"2026-12-01T10:00:04.000Z","message":{"model":"<synthetic>","content":[{"type":"text","text":"You've hit your session limit · resets 3pm"}]}}"#;
        assert!(parse(l, Path::new("/c")).limit.is_some());
        let after = format!("{l}\n{}", r#"{"type":"user","uuid":"u","timestamp":"2026-12-01T10:01:04.000Z","origin":{"kind":"human"},"message":{"content":"go on"}}"#);
        assert!(parse(&after, Path::new("/c")).limit.is_none());
        let said = r#"{"type":"assistant","uuid":"x","message":{"model":"m","content":[{"type":"text","text":"I reached the rate limit code"}]}}"#;
        assert!(parse(said, Path::new("/c")).limit.is_none(), "the bot talking about limits is not a limit");
    }

    #[test]
    fn replies_follow_their_marker() {
        let t = r#"{"type":"user","uuid":"u","origin":{"kind":"human"},"message":{"content":"[#team p1] hi"}}
{"type":"assistant","uuid":"a","message":{"content":[{"type":"text","text":"looking"}]}}
{"type":"assistant","uuid":"b","message":{"content":[{"type":"text","text":"done @x"}]}}
{"type":"user","uuid":"v","origin":{"kind":"human"},"message":{"content":"other"}}
{"type":"assistant","uuid":"c","message":{"content":[{"type":"text","text":"no"}]}}"#;
        let c = parse(t, Path::new("/c"));
        assert_eq!(reply_after(&c, "[#team p1]").as_deref(), Some("done @x"));
        assert_eq!(reply_after(&c, "[#team p2]"), None);
    }

    #[test]
    fn the_running_chat_is_found() {
        let f = [("a".to_string(), 10), ("b".to_string(), 20)];
        assert_eq!(current_of(&f, "", 0), Some(1));
        assert_eq!(current_of(&f, "a", 30), Some(0), "resumed, nothing written yet");
        assert_eq!(current_of(&f, "new", 30), None, "a new chat before its first message is empty");
        assert_eq!(current_of(&f, "a", 15), Some(1), "cleared in the terminal: the newer file");
        assert_eq!(current_of(&[], "", 0), None);
    }

    #[test]
    fn a_quiet_scheduled_turn_is_no_news() {
        let i = |id: &str, kind: &str, text: &str| Item { id: id.into(), kind: kind.into(), text: text.into(), at: id.into(), step: None, files: vec![] };
        let sched = crate::schedule::compose("check", "a1", None);
        let mut c = Chat { items: vec![i("1", "user", "hi"), i("2", "bot", "hello"), i("3", "user", &sched), i("4", "bot", "Looking."), i("5", "bot", "[[no-update]]")], ..Chat::default() };
        assert_eq!(last_news(&c, false).unwrap().id, "2", "also not the words on the way to it");
        c.items.push(i("6", "user", &sched));
        c.items.push(i("7", "bot", "Looking."));
        assert_eq!(last_news(&c, true).unwrap().id, "2", "not while it works");
        assert_eq!(last_news(&c, false).unwrap().id, "7");
        c.items.push(i("8", "user", "mine"));
        c.items.push(i("9", "bot", "Reading"));
        assert_eq!(last_news(&c, true).unwrap().id, "9", "your own turn counts at once");
        assert!(last_news(&Chat::default(), false).is_none());
    }

    #[test]
    fn a_schedules_run_is_found_by_its_id() {
        assert_eq!(schedule_of(&crate::schedule::compose("check", "3fa9c01b", None)), Some("3fa9c01b"));
        assert_eq!(schedule_of("check\n\n(Started by a Rinne schedule. If there is nothing to tell the user, reply with only [[no-update]])"), Some(""), "old prompts");
        assert_eq!(schedule_of("hi"), None);
        let i = |id: &str, kind: &str, text: &str, at: &str| Item { id: id.into(), kind: kind.into(), text: text.into(), at: at.into(), step: None, files: vec![] };
        let (a, b) = (crate::schedule::compose("check", "a1", None), crate::schedule::compose("check", "b2", None));
        let at = |s: &str| iso_ms(&format!("2026-12-01T09:{s}.000Z")).unwrap();
        let mut c = Chat { items: vec![
            i("1", "user", &a, "2026-12-01T09:00:00.000Z"), i("2", "bot", "Looking.", "2026-12-01T09:00:02.000Z"), i("3", "bot", "All   fine\nhere", "2026-12-01T09:00:06.000Z"),
            i("4", "user", &b, "2026-12-01T09:10:00.000Z"), i("5", "bot", "[[no-update]]", "2026-12-01T09:10:03.000Z"),
            i("6", "user", &a, "2026-12-01T09:20:00.000Z"), i("7", "bot", "Reading", "2026-12-01T09:20:01.000Z"),
        ], ..Chat::default() };
        let end = |c: &Chat, id: &str, t: &str, w: bool| run_end(c, id, at(t), w, at("59:00")).map(|x| x.1);
        assert_eq!(end(&c, "a1", "00:01", false), Some(RunEnd { outcome: "replied", reply: Some("All fine here".into()), took_ms: Some(6000) }), "a minute late in the log");
        assert_eq!(end(&c, "b2", "10:00", false).unwrap().outcome, "quiet");
        assert_eq!(end(&c, "a1", "20:00", true).unwrap().outcome, "working");
        assert_eq!(end(&c, "a1", "20:00", false).unwrap().outcome, "replied", "ended");
        assert_eq!(end(&c, "a1", "30:00", false), None, "not in this chat");
        c.items.push(i("8", "user", &a, "2026-12-01T09:58:00.000Z"));
        assert_eq!(end(&c, "a1", "58:00", false).unwrap().outcome, "working", "nothing said yet");
    }

    #[test]
    fn menus_are_not_typed_into() {
        assert!(menu_up(" ❯ 1. Resume from summary\n   2. Resume full\n\n Enter to confirm · Esc to cancel\n\n"));
        assert!(!menu_up("he said Esc to cancel\n\nmore\n────\n❯ \n────\n  auto mode on (shift+tab to cycle)\n"));
    }

    #[test]
    fn times_and_windows() {
        assert_eq!(iso_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(iso_ms("2026-12-01T17:34:35.014Z"), Some(1796146475014));
        assert_eq!(iso_ms("2024-02-29T00:00:00Z"), Some(1709164800000));
        assert_eq!(iso_ms("nope"), None);
        assert_eq!(window("claude-haiku-4-5-20251001"), 200_000);
        assert_eq!(window("claude-sonnet-5"), 1_000_000);
        assert_eq!(window("claude-opus-4-6"), 1_000_000);
    }

    // Screens below were read from Claude Code 2.1.333 through hc.
    const ONE: &str = "❯ please ask me\n\n────────────────\n ☐ Label\n\nWhich label fits issue 451?\n\n  1. Bug\n     Something is broken\n❯ 2. Docs\n     Text only\n  3. Type something.\n────────────────\n  4. Chat about this\n\nEnter to select · ↑/↓ to navigate · Esc to cancel\n";
    const MULTI: &str = "────────────────\n←  ☒ Areas  ✔ Submit  →\n\nWhich areas should I check first in this\nrepository today?\n\n❯ 1. [✔] Upload\n         src/upload\n  2. [ ] Docs\n         docs\n  3. [ ] Type something\n     Submit\n────────────────\n  4. Chat about this\n\nEnter to select · ↑/↓ to navigate · Esc to cancel\n";
    fn q(text: &str, multi: bool, o: &[&str]) -> Q {
        Q { question: text.into(), multi, options: o.iter().map(|l| Opt { label: l.to_string(), ..Opt::default() }).collect(), ..Q::default() }
    }

    #[test]
    fn a_question_is_answered_only_on_its_own_screen() {
        let one = q("Which label fits issue 451?", false, &["Bug", "Docs"]);
        let r = question_rows(ONE, &one).unwrap();
        assert_eq!(r.iter().map(|x| x.label.as_str()).collect::<Vec<_>>(), ["Bug", "Docs", "Type something.", "Chat about this"]);
        assert_eq!(moves(&r, 0), ["up"]);
        assert_eq!(moves(&r, 2), ["down"]);
        assert!(moves(&r, 1).is_empty());
        assert!(question_rows(ONE, &q("Which label fits issue 452?", false, &["Bug", "Docs"])).is_none(), "another question");
        assert!(question_rows(ONE, &q("Which label fits issue 451?", false, &["Yes", "No"])).is_none(), "other options");
        assert!(question_rows(" Do you want to proceed?\n ❯ 1. Yes\n   2. No\n", &one).is_none(), "a permission dialog");
        assert!(question_rows(&ONE.replace("Esc to cancel", ""), &one).is_none(), "the question quoted in the scrollback, no dialog");
    }

    #[test]
    fn several_choice_rows_know_what_is_ticked() {
        let m = q("Which areas should I check first in this repository today?", true, &["Upload", "Docs"]);
        let r = question_rows(MULTI, &m).unwrap();
        assert_eq!(r.iter().map(|x| (x.label.as_str(), x.checked)).collect::<Vec<_>>(), [("Upload", Some(true)), ("Docs", Some(false)), ("Type something", Some(false)), ("Submit", None), ("Chat about this", None)]);
        assert_eq!(moves(&r, 3).len(), 3);
        assert!(question_rows(MULTI, &Q { multi: false, ..m }).is_none());
    }

    #[test]
    fn the_folder_question_is_known_by_its_own_words() {
        let s = " Adding a new directory:\n\n /Users/me/data x\n\n Security guide\n\n ❯ No, exit\n   Yes, add it\n\n Enter to confirm · Esc to cancel\n";
        assert_eq!(folder_ask(s), Some(("/Users/me/data x".into(), false)));
        assert_eq!(folder_ask(&s.replace("❯ No", "  No").replace("  Yes", "❯ Yes")), Some(("/Users/me/data x".into(), true)));
        assert_eq!(folder_ask(" ❯ No, exit\n   Yes, I trust this folder\n"), None);
    }

    #[test]
    fn review_and_plan_screens() {
        let s = "Review your answers\n\n ● Which label fits issue 451?\n   → Bug\n\n❯ 1. Submit answers\n  2. Cancel\n";
        let one = q("Which label fits issue 451?", false, &["Bug"]);
        assert!(review_ready(s, std::slice::from_ref(&one)));
        assert!(!review_ready(s, &[q("Other?", false, &[])]));
        assert!(!review_ready(&s.replace("❯ 1. Submit", "  1. Submit"), &[one]));
        let (r, yes, no) = plan_rows("   Exit plan mode?\n\n   Claude wants to exit plan mode\n\n   ❯ 1. Yes, and switch to default (ask each time) for this session\n     2. No\n").unwrap();
        assert_eq!((r.len(), yes, no), (2, Some(0), Some(1)));
        let (_, yes, no) = plan_rows(" Would you like to proceed?\n\n ❯ 1. Yes, and use auto mode\n   2. Yes, manually approve edits\n   3. No, keep planning\n").unwrap();
        assert_eq!((yes, no), (Some(1), Some(2)));
        assert!(plan_rows("Do you want to make this edit?\n ❯ 1. Yes\n   2. No\n").is_none());
    }
}
