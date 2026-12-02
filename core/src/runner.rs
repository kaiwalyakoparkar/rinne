//! One-shot `claude -p` runs (spec §7, canvas A23) and the Python scorer (A8).

use anyhow::{anyhow, bail, Context, Result};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

pub struct Call<'a> {
    pub claude: &'a Path,
    pub cwd: &'a Path,
    pub prompt: &'a str,
    pub system_append: Option<&'a str>,
    pub settings: Option<&'a Path>,
    pub model: &'a str,
    pub tools: &'a str,
    /// Permission rules pre-approved under dontAsk. File writes are scoped with Edit(...) rules (verified: a
    /// Write(...) rule does not allow the Write tool). Anything else is refused.
    pub allow: &'a str,
    pub env: &'a [(String, String)],
    pub timeout: Duration,
}

pub struct CallResult {
    /// Final answer, from the stream's `result` event. None = no usable answer (unscored, never 0).
    pub text: Option<String>,
    /// Raw stream-json: this is the run's trace.
    pub trace: Vec<u8>,
    /// Every path a tool call named (file_path, path, notebook_path).
    pub paths: Vec<String>,
}

pub async fn call(c: &Call<'_>) -> Result<CallResult> {
    let mut cmd = Command::new(c.claude);
    // The prompt goes last, after `--`: --tools/--allowedTools take several values, and an input that starts with
    // "-" must not be read as an option.
    cmd.arg("-p").args([
        "--model", c.model, "--output-format", "stream-json", "--verbose", "--setting-sources", "",
        "--strict-mcp-config", "--permission-mode", "dontAsk", "--no-session-persistence",
    ]);
    if let Some(s) = c.settings {
        cmd.arg("--settings").arg(s);
    }
    if let Some(s) = c.system_append {
        cmd.arg("--append-system-prompt").arg(s);
    }
    // dontAsk refuses anything not pre-approved, so these scoped rules are what limit where a run can write.
    // The walls and the reach-out check then catch anything that still slips through.
    cmd.arg("--tools").arg(c.tools);
    if !c.allow.trim().is_empty() {
        cmd.arg("--allowedTools").args(c.allow.split_whitespace());
    }
    cmd.arg("--").arg(c.prompt);
    cmd.current_dir(c.cwd).envs(c.env.iter().cloned()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    let out = tokio::time::timeout(c.timeout, cmd.output())
        .await
        .map_err(|_| anyhow!("run timed out after {:?}", c.timeout))?
        .with_context(|| format!("cannot start {}", c.claude.display()))?;
    Ok(parse_trace(out.stdout))
}

pub fn parse_trace(trace: Vec<u8>) -> CallResult {
    let mut text = None;
    let mut paths = Vec::new();
    for line in trace.split(|b| *b == b'\n') {
        let Ok(v) = serde_json::from_slice::<Value>(line) else { continue };
        match v["type"].as_str() {
            Some("result") if v["is_error"] != Value::Bool(true) => text = v["result"].as_str().map(str::to_owned),
            Some("assistant") => {
                for block in v["message"]["content"].as_array().into_iter().flatten() {
                    if block["type"] == "tool_use" {
                        for k in ["file_path", "path", "notebook_path"] {
                            if let Some(p) = block["input"][k].as_str() {
                                paths.push(p.to_owned());
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    CallResult { text, trace, paths }
}

/// True if any path leaves `root` or names the vault (spec §7: thrown away, marked unscored).
pub fn reached_out(paths: &[String], root: &Path) -> bool {
    let canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    paths.iter().any(|p| {
        let pb = PathBuf::from(p);
        p.contains("/vault/") || pb.components().any(|c| c == std::path::Component::ParentDir)
            || (pb.is_absolute() && !pb.starts_with(root) && !pb.starts_with(&canon))
    })
}

const HARNESS: &str = "import json,sys\nd=json.load(sys.stdin)\ng={}\nexec(d['code'],g)\nr=g['score'](d['output'],d['label'])\nprint(json.dumps(r))\n";

/// Run the score code on one output. Returns (score 0–1, names of failed checks). Never sees a label it returns.
pub async fn score(python: &Path, code: &str, output: &str, label: &Value) -> Result<(f64, Vec<String>)> {
    let v = score_value(python, code, output, label).await?;
    let s = v["score"].as_f64().ok_or_else(|| anyhow!("score code returned no number"))?;
    let failed = v["failed"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_owned)).collect();
    Ok((s.clamp(0.0, 1.0), failed))
}

/// What the score code printed, whole (Harness "Try the check" also shows its `reason`, which never reaches the tuner).
pub async fn score_value(python: &Path, code: &str, output: &str, label: &Value) -> Result<Value> {
    let mut child = Command::new(python)
        .args(["-I", "-c", HARNESS])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("cannot start {} (Python 3.10+ is needed for score code)", python.display()))?;
    let input = serde_json::to_vec(&serde_json::json!({"code": code, "output": output, "label": label}))?;
    let mut stdin = child.stdin.take().expect("piped");
    stdin.write_all(&input).await?;
    drop(stdin);
    let out = tokio::time::timeout(Duration::from_secs(30), child.wait_with_output()).await.map_err(|_| anyhow!("score code timed out"))??;
    if !out.status.success() {
        bail!("score code failed: {}", String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or(""));
    }
    serde_json::from_slice(&out.stdout).context("score code must print {score, failed}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trace_gives_result_and_tool_paths() {
        let t = br#"{"type":"system"}
{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/x/vault/a"}}]}}
{"type":"result","is_error":false,"result":"ANSWER"}
"#;
        let r = parse_trace(t.to_vec());
        assert_eq!(r.text.as_deref(), Some("ANSWER"));
        assert_eq!(r.paths, ["/x/vault/a"]);
    }

    #[test]
    fn error_result_is_no_answer() {
        assert!(parse_trace(br#"{"type":"result","is_error":true,"result":"boom"}"#.to_vec()).text.is_none());
    }

    #[test]
    fn reach_out_rules() {
        let root = Path::new("/w/runs/1/c1.0");
        assert!(!reached_out(&["notes.md".into(), "/w/runs/1/c1.0/cache/a".into()], root));
        assert!(reached_out(&["../tuner/journal.md".into()], root));
        assert!(reached_out(&["/etc/passwd".into()], root));
        assert!(reached_out(&["/w/runs/1/c1.0/vault/x".into()], root));
    }

    #[tokio::test]
    async fn python_score_code_runs() {
        let code = "def score(o, l):\n    return {'score': 1.0 if o == l else 0.0, 'failed': [] if o == l else ['match']}\n";
        let py = Path::new("python3");
        assert_eq!(score(py, code, "A", &serde_json::json!("A")).await.unwrap(), (1.0, vec![]));
        assert_eq!(score(py, code, "B", &serde_json::json!("A")).await.unwrap(), (0.0, vec!["match".to_string()]));
        assert!(score(py, "def nope(): pass", "A", &serde_json::json!("A")).await.is_err());
    }
}
