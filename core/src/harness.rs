//! Harness: the plain-words front of workflows (spec4). Pure logic only; the commands are in src-tauri harness.rs.
//! UI word ↔ code word: job = workflow, example = case, right answer = label, set aside = holdout, check = scorer,
//! coach = tuner, practice round = loop round. The loop engine, vault, walls and statistics are unchanged; this file
//! turns a Draft into what they already read (worker/CLAUDE.md, cases, sealed labels/holdout/score code).

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Example {
    pub id: String,
    pub input: String,
    /// string[] for labels, string for choice/text/yesno, {field: value} for fields. null = not known (set aside).
    #[serde(default)]
    pub answer: Value,
    #[serde(default)]
    pub aside: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckKind {
    Exact,
    Labels,
    Contains,
    Number,
    Fields,
    Claude,
    Python,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Check {
    pub kind: CheckKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignore_case: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub must_not: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tolerance: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fields: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rubric: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl Check {
    pub fn new(kind: CheckKind) -> Check {
        Check { kind, ignore_case: None, allowed: None, words: None, must_not: None, tolerance: None, fields: None, rubric: None, code: None }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Practice {
    /// quick | normal | thorough
    pub preset: String,
    #[serde(default)]
    pub ask_each: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coach_model: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FromSession {
    pub slug: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Draft {
    pub name: String,
    #[serde(default)]
    pub job: String,
    #[serde(default)]
    pub template: String,
    #[serde(default)]
    pub instructions: String,
    /// labels | choice | fields | text | yesno
    pub answer_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choices: Option<Vec<String>>,
    #[serde(default)]
    pub examples: Vec<Example>,
    pub check: Check,
    pub practice: Practice,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_session: Option<FromSession>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Template {
    pub id: String,
    pub title: String,
    pub blurb: String,
    pub instructions: String,
    pub answer_kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub choices: Option<Vec<String>>,
    pub check: Check,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample: Option<Vec<Example>>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TryResult {
    pub score: f64,
    pub right: bool,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Estimate {
    pub runs: usize,
    pub coach_calls: usize,
    pub judge_calls: usize,
    pub minutes: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Count {
    pub right: usize,
    pub of: usize,
    /// 0–100
    pub pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HistoryPoint {
    pub round: usize,
    pub pct: f64,
    pub verdict: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Learned {
    pub round: usize,
    /// kept | undone | blocked
    pub verdict: String,
    pub reason: String,
    pub predicted: String,
    pub diff: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Miss {
    pub id: String,
    pub input: String,
    pub said: String,
    pub expected: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Final {
    pub right: usize,
    pub of: usize,
    pub before_right: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Overview {
    pub job: String,
    pub answer_kind: String,
    pub binary: bool,
    pub now: Count,
    pub before: Option<Count>,
    pub history: Vec<HistoryPoint>,
    pub learned: Vec<Learned>,
    pub misses: Vec<Miss>,
    pub examples: Vec<Example>,
    pub aside_count: usize,
    pub check: Check,
    #[serde(rename = "final")]
    pub final_: Option<Final>,
    pub running: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoryLine {
    pub at_ms: u64,
    /// trying | result | idea | ask | kept | undone | blocked | final | stopped | error
    pub kind: String,
    pub text_key: String,
    pub vars: serde_json::Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UseResult {
    pub answer: String,
    pub run_id: String,
}
