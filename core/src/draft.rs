//! Save a session as a workflow (M6, canvas W1): read the session's Claude Code transcript, propose a task, steps
//! and rules; the user names the inputs; render workflow.md; fill it back in for a hand run (W2).

use rinne_engine::gate::{classify, Verdict};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Step {
    pub text: String,
    /// Pauses for the user's review: true where the approval gate would hold the call.
    pub review: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Input {
    /// The literal value in this session (e.g. "#451").
    pub was: String,
    /// What it is called in the workflow (e.g. "Issue number").
    pub name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Draft {
    pub name: String,
    pub task: String,
    pub inputs: Vec<Input>,
    pub steps: Vec<Step>,
    pub rules: Vec<String>,
}

/// Where Claude Code keeps transcripts for sessions started in `cwd`. Claude Code names the folder after the real
/// path (/tmp is /private/tmp on macOS), so symlinks are resolved first.
pub fn project_dir(home: &Path, cwd: &Path) -> PathBuf {
    let cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let enc: String = cwd.to_string_lossy().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    home.join(".claude/projects").join(enc)
}

/// Newest transcript for `cwd`, if any.
pub fn latest_transcript(home: &Path, cwd: &Path) -> Option<PathBuf> {
    std::fs::read_dir(project_dir(home, cwd)).ok()?.flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
        .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok())
        .map(|e| e.path())
}

/// When Claude Code last wrote a transcript for `cwd` (ms since epoch): the session's last activity. One directory
/// listing and a stat per file, no file contents read, so it is cheap enough for the 4 s session poll.
pub fn last_activity_ms(home: &Path, cwd: &Path) -> Option<u128> {
    let t = std::fs::metadata(latest_transcript(home, cwd)?).ok()?.modified().ok()?;
    Some(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis())
}

/// Claude Code's title for the newest conversation in `cwd`: the user's /rename (`custom-title`), else its own
/// (`ai-title`).
// ponytail: tail 64 KiB only; Claude Code re-appends these lines so they stay near the end. Read more if one goes missing.
pub fn claude_title(home: &Path, cwd: &Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(latest_transcript(home, cwd)?).ok()?;
    let start = f.metadata().ok()?.len().saturating_sub(64 * 1024);
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = vec![];
    f.read_to_end(&mut buf).ok()?;
    let s = String::from_utf8_lossy(&buf);
    let (mut custom, mut ai) = (None, None);
    for l in s.lines().skip(usize::from(start > 0)).filter(|l| l.contains("-title\"")) {
        let Ok(v) = serde_json::from_str::<Value>(l) else { continue };
        let pick = |k: &str| v[k].as_str().map(str::trim).filter(|t| !t.is_empty()).map(str::to_owned);
        match v["type"].as_str() {
            Some("custom-title") => custom = pick("customTitle").or(custom),
            Some("ai-title") => ai = pick("aiTitle").or(ai),
            _ => {}
        }
    }
    custom.or(ai)
}

pub(crate) fn human_text(v: &Value) -> Option<String> {
    if v["type"] != "user" || v["origin"]["kind"] != "human" {
        return None;
    }
    match &v["message"]["content"] {
        Value::String(s) => Some(s.trim().to_owned()),
        Value::Array(a) => Some(a.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n").trim().to_owned()),
        _ => None,
    }
    .filter(|s| !s.is_empty())
}

pub(crate) fn step_text(tool: &str, input: &Value, copy: &Path) -> String {
    let rel = |p: &str| Path::new(p).strip_prefix(copy).map(|r| r.display().to_string()).unwrap_or_else(|_| p.to_owned());
    if let Some(d) = input["description"].as_str() {
        return d.to_owned();
    }
    match tool {
        "Read" => format!("Read {}", rel(input["file_path"].as_str().unwrap_or(""))),
        "Write" => format!("Write {}", rel(input["file_path"].as_str().unwrap_or(""))),
        "Edit" | "MultiEdit" => format!("Edit {}", rel(input["file_path"].as_str().unwrap_or(""))),
        "Grep" => format!("Search for “{}”", input["pattern"].as_str().unwrap_or("")),
        "Glob" => format!("Find files {}", input["pattern"].as_str().unwrap_or("")),
        "Bash" => format!("Run `{}`", input["command"].as_str().unwrap_or("")),
        "WebFetch" => format!("Fetch {}", input["url"].as_str().unwrap_or("")),
        t => t.strip_prefix("mcp__").map(|m| m.replace("__", ": ").replace('_', " ")).unwrap_or_else(|| t.to_owned()),
    }
}

/// One line of a bot's chat (B1–B7): what you said, what it said, what it did.
#[derive(Debug, Clone, serde::Serialize)]
pub struct Item {
    pub kind: String,
    pub text: String,
    pub at: String,
}

pub fn thread(jsonl: &str, copy: &Path) -> Vec<Item> {
    let mut out: Vec<Item> = vec![];
    for v in jsonl.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
        let at = v["timestamp"].as_str().unwrap_or("").to_owned();
        if let Some(text) = human_text(&v) {
            out.push(Item { kind: "user".into(), text, at });
            continue;
        }
        if v["type"] != "assistant" {
            continue;
        }
        for b in v["message"]["content"].as_array().into_iter().flatten() {
            let (kind, text) = match b["type"].as_str() {
                Some("text") => ("bot", b["text"].as_str().unwrap_or("").trim().to_owned()),
                Some("tool_use") if !["TodoWrite", "ToolSearch", "Skill"].contains(&b["name"].as_str().unwrap_or("")) => ("progress", step_text(b["name"].as_str().unwrap_or(""), &b["input"], copy)),
                _ => continue,
            };
            if text.is_empty() || out.last().is_some_and(|l| l.kind == kind && l.text == text) {
                continue;
            }
            out.push(Item { kind: kind.into(), text, at: at.clone() });
        }
    }
    out
}

pub fn from_transcript(jsonl: &str, copy: &Path, home: &Path) -> Draft {
    let mut d = Draft::default();
    for v in jsonl.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
        if let Some(t) = human_text(&v) {
            if d.task.is_empty() { d.task = t } else { d.rules.push(t) }
            continue;
        }
        if v["type"] != "assistant" {
            continue;
        }
        for b in v["message"]["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_use") {
            let tool = b["name"].as_str().unwrap_or("");
            if ["TodoWrite", "ToolSearch", "Skill"].contains(&tool) {
                continue;
            }
            let review = classify(tool, &b["input"], copy, copy, home, &home.join("Rinne")) == Verdict::Wait;
            let text = step_text(tool, &b["input"], copy);
            if d.steps.last().is_some_and(|s: &Step| s.text == text) {
                continue;
            }
            d.steps.push(Step { text, review });
        }
    }
    d
}

pub fn render(d: &Draft) -> String {
    let mut task = d.task.clone();
    for i in &d.inputs {
        if !i.was.is_empty() {
            task = task.replace(&i.was, &format!("{{{{{}}}}}", i.name));
        }
    }
    let mut s = format!("# {}\n\nInputs: {}\n\n## Task\n{}\n\n## Steps\n", d.name, d.inputs.iter().map(|i| format!("{{{{{}}}}}", i.name)).collect::<Vec<_>>().join(", "), task.trim());
    for (n, st) in d.steps.iter().enumerate() {
        s += &format!("{}. {}{}\n", n + 1, st.text, if st.review { " (review stop)" } else { "" });
    }
    s += "\n## Rules\n";
    for r in &d.rules {
        s += &format!("- {r}\n");
    }
    s
}

pub struct Doc {
    pub inputs: Vec<String>,
    pub body: String,
}

pub fn parse(md: &str) -> Doc {
    let inputs = md.lines().find_map(|l| l.strip_prefix("Inputs:")).map(|l| {
        l.split(',').filter_map(|x| x.trim().strip_prefix("{{").and_then(|x| x.strip_suffix("}}")).map(str::to_owned)).collect()
    }).unwrap_or_default();
    Doc { inputs, body: md.to_owned() }
}

/// The first prompt of a hand run: the whole workflow with inputs filled in.
pub fn fill(doc: &Doc, values: &[(String, String)]) -> String {
    let mut s = doc.body.clone();
    for (k, v) in values {
        s = s.replace(&format!("{{{{{k}}}}}"), v);
    }
    format!("Run this workflow. Follow the steps in order and the rules always. Steps marked (review stop) need the user's approval in Rinne. Before you start each step, write `Step N:` (its number) on its own line, so Rinne can show progress. End with your result.\n\n{s}")
}

/// The numbered steps of a workflow.md.
pub fn steps(doc: &Doc) -> Vec<String> {
    let mut on = false;
    let mut out = Vec::new();
    for l in doc.body.lines() {
        if l.starts_with("## ") { on = l.trim() == "## Steps"; continue; }
        if on {
            if let Some((n, rest)) = l.split_once(". ") {
                if n.trim().parse::<u32>().is_ok() { out.push(rest.trim().to_owned()); }
            }
        }
    }
    out
}

#[derive(Debug, Default, Serialize)]
pub struct Progress {
    /// Highest `Step N:` the run has announced (0 = not started).
    pub step: usize,
    /// The run's latest text: its result once it is done.
    pub last: String,
}

pub fn progress(jsonl: &str) -> Progress {
    let mut p = Progress::default();
    for v in jsonl.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter(|v| v["type"] == "assistant") {
        for t in v["message"]["content"].as_array().into_iter().flatten().filter_map(|b| b["text"].as_str()) {
            for l in t.lines() {
                if let Some(n) = l.trim().strip_prefix("Step ").and_then(|r| r.split(':').next()).and_then(|n| n.trim().parse::<usize>().ok()) {
                    p.step = p.step.max(n);
                }
            }
            if !t.trim().is_empty() { p.last = t.trim().to_owned(); }
        }
    }
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = r#"{"type":"user","origin":{"kind":"human"},"message":{"role":"user","content":"Triage issue #451 in example/lantern"}}
{"type":"assistant","message":{"content":[{"type":"text","text":"Reading"},{"type":"tool_use","name":"Read","input":{"file_path":"/c/issues/451.md"}}]}}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"..."}]}}
{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"gh issue comment 451 --body hi","description":"Post a comment on issue 451"}}]}}
{"type":"user","origin":{"kind":"human"},"message":{"role":"user","content":"Crashes are P1, even with a workaround"}}
"#;

    #[test]
    fn transcript_becomes_a_chat_thread() {
        let t = thread(T, Path::new("/c"));
        let k: Vec<(&str, &str)> = t.iter().map(|i| (i.kind.as_str(), i.text.as_str())).collect();
        assert_eq!(k, [
            ("user", "Triage issue #451 in example/lantern"),
            ("bot", "Reading"),
            ("progress", "Read issues/451.md"),
            ("progress", "Post a comment on issue 451"),
            ("user", "Crashes are P1, even with a workaround"),
        ]);
    }

    #[test]
    fn transcript_becomes_a_draft() {
        let d = from_transcript(T, Path::new("/c"), Path::new("/Users/me"));
        assert_eq!(d.task, "Triage issue #451 in example/lantern");
        assert_eq!(d.steps.len(), 2);
        assert_eq!(d.steps[0].text, "Read issues/451.md");
        assert!(!d.steps[0].review);
        assert_eq!(d.steps[1].text, "Post a comment on issue 451");
        assert!(d.steps[1].review, "a call the gate would hold is a review stop");
        assert_eq!(d.rules, ["Crashes are P1, even with a workaround"]);
    }

    #[test]
    fn inputs_become_placeholders_and_fill_back() {
        let mut d = from_transcript(T, Path::new("/c"), Path::new("/Users/me"));
        d.inputs = vec![Input { was: "#451".into(), name: "Issue number".into() }, Input { was: "example/lantern".into(), name: "Repository".into() }];
        let md = render(&d);
        assert!(md.contains("Triage issue {{Issue number}} in {{Repository}}"));
        assert!(md.contains("(review stop)"));
        let doc = parse(&md);
        assert_eq!(doc.inputs, ["Issue number", "Repository"]);
        let p = fill(&doc, &[("Issue number".into(), "#452".into()), ("Repository".into(), "acme/x".into())]);
        assert!(p.contains("Triage issue #452 in acme/x"));
        assert!(p.contains("Crashes are P1"));
    }

    #[test]
    fn progress_reads_step_markers_and_the_last_answer() {
        let t = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Step 1: reading"}]}}
{"type":"assistant","message":{"content":[{"type":"text","text":"Done reading.\nStep 2: picking labels"}]}}
{"type":"assistant","message":{"content":[{"type":"text","text":"LABELS: bug"}]}}
"#;
        let p = progress(t);
        assert_eq!(p.step, 2);
        assert_eq!(p.last, "LABELS: bug");
        let doc = parse("# X\n\nInputs: \n\n## Task\nDo it\n\n## Steps\n1. Read\n2. Pick (review stop)\n\n## Rules\n");
        assert_eq!(steps(&doc), ["Read", "Pick (review stop)"]);
        assert!(fill(&doc, &[]).contains("Step N:"));
    }

    #[test]
    fn project_dir_encoding() {
        assert_eq!(project_dir(Path::new("/h"), Path::new("/Users/me/Rinne/workspaces/lantern/sessions/t-1/copy")), Path::new("/h/.claude/projects/-Users-me-Rinne-workspaces-lantern-sessions-t-1-copy"));
        let real = std::env::temp_dir().canonicalize().unwrap();
        let link = std::env::temp_dir().join("rinne-project-dir-link"); // reused across runs
        let _ = std::os::unix::fs::symlink(&real, &link);
        assert_eq!(project_dir(Path::new("/h"), &link), project_dir(Path::new("/h"), &real), "symlinked cwd resolves like Claude Code");
    }

    #[test]
    fn last_activity_is_the_newest_transcript_time() {
        let h = tempfile::tempdir().unwrap();
        let cwd = Path::new("/no/such/copy");
        assert_eq!(last_activity_ms(h.path(), cwd), None, "no transcript yet");
        let dir = project_dir(h.path(), cwd);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("notes.txt"), "").unwrap();
        assert_eq!(last_activity_ms(h.path(), cwd), None, "only .jsonl files count");
        let before = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
        std::fs::write(dir.join("a.jsonl"), "{}\n").unwrap();
        let t = last_activity_ms(h.path(), cwd).unwrap();
        assert!(t + 2000 >= before && t <= before + 60_000, "{t} vs {before}");
    }

    #[test]
    fn claude_title_prefers_rename_over_its_own() {
        let h = tempfile::tempdir().unwrap();
        let cwd = Path::new("/no/such/copy");
        let dir = project_dir(h.path(), cwd);
        std::fs::create_dir_all(&dir).unwrap();
        let ai = r#"{"type":"ai-title","aiTitle":"Fix the login bug","sessionId":"s"}"#;
        std::fs::write(dir.join("a.jsonl"), format!("{{}}\n{ai}\n")).unwrap();
        assert_eq!(claude_title(h.path(), cwd).as_deref(), Some("Fix the login bug"));
        let custom = r#"{"type":"custom-title","customTitle":" Login work ","sessionId":"s"}"#;
        std::fs::write(dir.join("a.jsonl"), format!("{ai}\n{custom}\n{ai}\n")).unwrap();
        assert_eq!(claude_title(h.path(), cwd).as_deref(), Some("Login work"), "/rename wins, even before a later ai-title");
    }
}
