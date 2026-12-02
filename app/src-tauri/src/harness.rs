//! Harness commands (spec4 "Contract"): the plain-words setup, page and story of a job (= workflow).
//! Stubs first so the screens can be built against the exact names and shapes.

use rinne_core::harness::{Check, Draft, Estimate, Example, Overview, Practice, StoryLine, Template, TryResult, UseResult};
use serde_json::Value;

const TODO: &str = "Not built yet.";

#[tauri::command(async)]
pub fn harness_templates() -> Vec<Template> {
    vec![]
}

#[tauri::command(async)]
pub fn harness_draft_get(name: String) -> Result<Option<Draft>, String> {
    let _ = name;
    Ok(None)
}

#[tauri::command(async)]
pub fn harness_draft_save(draft: Draft) -> Result<(), String> {
    let _ = draft;
    Err(TODO.into())
}

#[tauri::command(async)]
pub fn harness_import_file() -> Result<Vec<Example>, String> {
    Err(TODO.into())
}

#[tauri::command]
pub async fn harness_import_github(repo: String, kind: String, state: String, limit: usize, take_labels: bool) -> Result<Vec<Example>, String> {
    let _ = (repo, kind, state, limit, take_labels);
    Err(TODO.into())
}

#[tauri::command]
pub async fn harness_check_try(check: Check, input: String, expected: Value, answer: String) -> Result<TryResult, String> {
    let _ = (check, input, expected, answer);
    Err(TODO.into())
}

#[tauri::command(async)]
pub fn harness_estimate(draft: Draft) -> Result<Estimate, String> {
    let _ = draft;
    Err(TODO.into())
}

#[tauri::command(async)]
pub fn harness_create(draft: Draft, start: bool) -> Result<String, String> {
    let _ = (draft, start);
    Err(TODO.into())
}

#[tauri::command(async)]
pub fn harness_overview(name: String) -> Result<Overview, String> {
    let _ = name;
    Err(TODO.into())
}

#[tauri::command(async)]
pub fn harness_story(name: String) -> Result<Vec<StoryLine>, String> {
    let _ = name;
    Ok(vec![])
}

#[tauri::command(async)]
pub fn harness_answer_idea(name: String, keep: bool) -> Result<(), String> {
    let _ = (name, keep);
    Err(TODO.into())
}

#[tauri::command(async)]
pub fn harness_practise(name: String, practice: Practice) -> Result<(), String> {
    let _ = (name, practice);
    Err(TODO.into())
}

#[tauri::command(async)]
pub fn harness_undo(name: String, round: usize) -> Result<(), String> {
    let _ = (name, round);
    Err(TODO.into())
}

#[tauri::command(async)]
pub fn harness_fix_answer(name: String, id: String, answer: Value) -> Result<(), String> {
    let _ = (name, id, answer);
    Err(TODO.into())
}

#[tauri::command(async)]
pub fn harness_lesson(name: String, id: String, why: String) -> Result<(), String> {
    let _ = (name, id, why);
    Err(TODO.into())
}

#[tauri::command]
pub async fn harness_use(name: String, input: String) -> Result<UseResult, String> {
    let _ = (name, input);
    Err(TODO.into())
}

#[tauri::command(async)]
pub fn harness_feedback(name: String, run_id: String, good: bool, right_answer: Option<Value>) -> Result<(), String> {
    let _ = (name, run_id, good, right_answer);
    Err(TODO.into())
}
