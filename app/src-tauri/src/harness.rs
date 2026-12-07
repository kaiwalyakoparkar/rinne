//! Harness commands (spec4 "Contract"): the plain-words setup, page and story of a job (= workflow). The logic is in
//! rinne_core::harness; the loop, vault, walls and statistics are the same ones the Details tabs use.

use crate::loops::{base_config, home, not_running, start, vault_key, LoopSettings, Loops};
use rinne_core::harness::{self as hx, Check, CheckKind, Draft, Estimate, Example, Overview, Practice, Story, StoryLine, Template, TryResult, UseResult};
use rinne_core::harness_chat::{self as hc, ChatSource};
use rinne_core::looprun::{LoopConfig, LoopEvent};
use rinne_core::vault::VaultKey;
use rinne_core::workflow::{CaseRow, Workflow};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

fn e<E: std::fmt::Display>(x: E) -> String {
    format!("{x:#}")
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn job(name: &str) -> Result<Workflow, String> {
    Workflow::open(&home(), name).map_err(|_| format!("There is no job named {name}."))
}

// ---------- story: used by loops::start for every loop ----------

pub fn story_for(wf: &Workflow, key: &VaultKey) -> Story {
    let of = wf.labels(key).map(|l| l.len()).unwrap_or(0);
    let aside = wf.holdout(key).map(|h| h.len()).unwrap_or(0);
    Story::new(wf, of, aside)
}

fn emit(app: &AppHandle, name: &str, lines: &[StoryLine]) {
    for l in lines {
        let _ = app.emit("harness-story", json!({"name": name, "line": l}));
    }
}

/// One loop event → story lines: saved (except progress) and sent to the page live.
pub fn tell(app: &AppHandle, wf: &Workflow, name: &str, story: &mut Story, ev: &LoopEvent) {
    let (lines, log) = story.on(ev, now_ms());
    if let Err(x) = hx::record(wf, ev, &lines, log) {
        eprintln!("rinne: story of {name}: {x:#}");
    }
    emit(app, name, &lines);
}

pub fn tell_line(app: &AppHandle, wf: &Workflow, name: &str, kind: &str, key: &str, vars: Value) {
    let l = hx::story_line(kind, key, vars, now_ms());
    let _ = hx::append_story(wf, &l);
    emit(app, name, &[l]);
}

/// A job's own loop settings, from the practice chosen at setup or last time (None for a job made without one).
pub fn practice_settings(m: &hx::Meta) -> Option<LoopSettings> {
    let p = m.practice.as_ref()?;
    Some(settings(p, hx::preset_rounds(&p.preset).ok()?))
}

fn settings(p: &Practice, rounds: usize) -> LoopSettings {
    LoopSettings {
        rounds,
        repeats: hx::REPEATS,
        parallel: hx::PARALLEL,
        model: p.model.clone().unwrap_or_else(|| "haiku".into()),
        tuner_model: p.coach_model.clone().unwrap_or_else(|| "sonnet".into()),
        review: p.ask_each,
    }
}

// ---------- setup ----------

#[tauri::command(async)]
pub fn harness_templates() -> Vec<Template> {
    hx::templates()
}

#[tauri::command(async)]
pub fn harness_draft_get(name: String) -> Result<Option<Draft>, String> {
    hx::draft_get(&home(), &vault_key()?, &name).map_err(e)
}

#[tauri::command(async)]
pub fn harness_draft_save(draft: Draft, was: Option<String>) -> Result<(), String> {
    hx::draft_save(&home(), &vault_key()?, &draft, was.as_deref()).map_err(e)
}

#[tauri::command(async)]
pub fn harness_draft_delete(name: String) -> Result<(), String> {
    hx::draft_delete(&home(), &name).map_err(e)
}

const MAX_FILE: u64 = 20 * 1024 * 1024;

/// Examples from a CSV/TSV/JSON/JSONL file picked in macOS's dialog (the path never comes from the page).
/// Cancelled = no examples.
#[tauri::command(async)]
pub fn harness_import_file(app: AppHandle) -> Result<Vec<Example>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(f) = app.dialog().file().set_title("Bring in examples").add_filter("Examples", &["csv", "tsv", "txt", "json", "jsonl", "ndjson"]).blocking_pick_file() else {
        return Ok(vec![]);
    };
    let p = f.into_path().map_err(e)?;
    if std::fs::metadata(&p).map_err(e)?.len() > MAX_FILE {
        return Err("That file is over 20 MB. Split it and bring in the part you need.".into());
    }
    let text = String::from_utf8(std::fs::read(&p).map_err(e)?).map_err(|_| "That file is not UTF-8 text. Save it as CSV UTF-8 and try again.")?;
    hx::parse_import(&p.file_name().unwrap_or_default().to_string_lossy(), &text).map_err(e)
}

/// Issues or pull requests of a repo, with the user's own `gh`, read-only GET calls with arguments (no shell).
#[tauri::command]
pub async fn harness_import_github(repo: String, kind: String, state: String, limit: usize, take_labels: bool) -> Result<Vec<Example>, String> {
    rinne_core::github::valid_repo(&repo).map_err(e)?;
    if !["issues", "prs"].contains(&kind.as_str()) {
        return Err("Pick issues or pull requests.".into());
    }
    if !["open", "closed", "all"].contains(&state.as_str()) {
        return Err("Pick open, closed or all.".into());
    }
    let limit = limit.clamp(1, 1000);
    let bin = crate::loops::which("gh").ok_or("GitHub CLI (gh) is not installed. Install it and sign in with `gh auth login`, then try again.")?;
    let mut out = Vec::new();
    // ponytail: the issues endpoint lists issues and PRs together, so a PR-only import may page through issues too;
    // at most 10 pages of 100.
    for page in 1..=10 {
        let mut c = tokio::process::Command::new(&bin);
        c.args(["api", "-X", "GET", &format!("repos/{repo}/issues"), "-f", &format!("state={state}"), "-f", "per_page=100", "-f", &format!("page={page}"), "-f", "sort=created", "-f", "direction=desc"]);
        if let Some(p) = crate::loops::login_path() {
            c.env("PATH", p);
        }
        c.env("GH_PROMPT_DISABLED", "1").stdin(std::process::Stdio::null()).kill_on_drop(true);
        let o = tokio::time::timeout(Duration::from_secs(60), c.output()).await.map_err(|_| "GitHub did not answer in a minute. Try again.".to_string())?.map_err(e)?;
        if !o.status.success() {
            let why = String::from_utf8_lossy(&o.stderr).lines().last().unwrap_or("gh failed").to_owned();
            return Err(format!("GitHub said: {why}. Check the repository name and that `gh auth status` shows you signed in."));
        }
        let text = String::from_utf8_lossy(&o.stdout);
        let n = serde_json::from_str::<Vec<Value>>(&text).map(|v| v.len()).unwrap_or(0);
        let mut got = hx::parse_github(&text, &kind, take_labels).map_err(e)?;
        got.reverse(); // newest first while collecting
        out.extend(got);
        if out.len() >= limit || n < 100 {
            break;
        }
    }
    out.truncate(limit);
    out.reverse(); // oldest first: the newest get set aside
    Ok(out)
}

#[tauri::command]
pub async fn harness_check_try(check: Check, input: String, expected: Value, answer: String) -> Result<TryResult, String> {
    hx::validate_check(&check).map_err(e)?;
    let cfg = if check.kind == CheckKind::Claude {
        base_config()?
    } else {
        LoopConfig { python: crate::loops::which("python3").ok_or("Python 3.10+ (`python3`) is needed to try the check.")?, ..LoopConfig::default() }
    };
    let cwd = home().join("harness-try");
    std::fs::create_dir_all(&cwd).map_err(e)?;
    hx::try_check(&check, &cfg, &input, &expected, &answer, &cwd).await.map_err(|x| format!("The check did not work: {x:#}"))
}

#[tauri::command(async)]
pub fn harness_estimate(draft: Draft) -> Result<Estimate, String> {
    hx::estimate(&draft).map_err(e)
}

#[tauri::command(async)]
pub fn harness_create(draft: Draft, start: bool, loops: State<'_, Loops>, app: AppHandle) -> Result<String, String> {
    let rounds = hx::validate_practice(&draft.practice).map_err(e)?;
    if start {
        base_config()?; // say "Claude Code is not installed" before the job exists, not after
    }
    let name = hx::create(&home(), &vault_key()?, &draft).map_err(e)?;
    if start {
        self::start(&app, &loops, name.clone(), settings(&draft.practice, rounds))?;
    }
    Ok(name)
}

// ---------- the job's page ----------

#[tauri::command(async)]
pub fn harness_overview(name: String, loops: State<'_, Loops>) -> Result<Overview, String> {
    hx::overview(&job(&name)?, &vault_key()?, loops.is_running(&name)).map_err(e)
}

#[tauri::command(async)]
pub fn harness_story(name: String) -> Result<Vec<StoryLine>, String> {
    Ok(hx::story(&job(&name)?))
}

/// Ask me: keep trying the coach's idea (true) or skip it (false).
#[tauri::command]
pub fn harness_answer_idea(name: String, keep: bool, loops: State<'_, Loops>) -> Result<(), String> {
    crate::loops::loop_review(name, keep, loops).map_err(|_| "Nothing is waiting for your answer. The practice may have stopped.".to_string())
}

/// Practise more (added beside the contract): another practice with these settings.
#[tauri::command(async)]
pub fn harness_practise(name: String, practice: Practice, loops: State<'_, Loops>, app: AppHandle) -> Result<(), String> {
    let rounds = hx::validate_practice(&practice).map_err(e)?;
    let wf = job(&name)?;
    let mut m = hx::meta(&wf);
    m.practice = Some(practice.clone());
    hx::save_meta(&wf, &m).map_err(e)?;
    start(&app, &loops, name, settings(&practice, rounds))
}

/// Undo one kept change, then re-check the instructions on the examples (a practice with no rounds).
#[tauri::command(async)]
pub fn harness_undo(name: String, round: usize, loops: State<'_, Loops>, app: AppHandle) -> Result<(), String> {
    not_running(&name, &loops)?;
    let wf = job(&name)?;
    hx::undo(&wf, round).map_err(e)?;
    tell_line(&app, &wf, &name, "undone", "undo", json!({"round": round}));
    let p = hx::meta(&wf).practice.unwrap_or(Practice { preset: "quick".into(), ask_each: false, model: None, coach_model: None });
    start(&app, &loops, name, LoopSettings { review: false, ..settings(&p, 0) })
}

/// "This answer was actually fine": the right answer of a practice example becomes what you say.
#[tauri::command(async)]
pub fn harness_fix_answer(name: String, id: String, answer: Value, loops: State<'_, Loops>) -> Result<(), String> {
    not_running(&name, &loops)?;
    if answer.is_null() {
        return Err("Give the right answer.".into());
    }
    let wf = job(&name)?;
    let key = vault_key()?;
    if !wf.labels(&key).map_err(e)?.contains_key(&id) {
        return Err("That example is set aside (or gone); its answer can't be changed.".into());
    }
    wf.set_label(&key, &id, answer).map_err(e)
}

/// "Tell it why": a lesson in failures.md, tagged (F n). The answer itself is never written there.
#[tauri::command(async)]
pub fn harness_lesson(name: String, id: String, why: String, loops: State<'_, Loops>) -> Result<(), String> {
    not_running(&name, &loops)?;
    if why.chars().count() > 1000 {
        return Err("Keep it under 1000 characters.".into());
    }
    let wf = job(&name)?;
    if !wf.cases().map_err(e)?.iter().any(|c| c.id == id) {
        return Err("That example is not one it practises on.".into());
    }
    hx::add_lesson(&wf, &format!("{} (example {id})", why.trim())).map(|_| ()).map_err(e)
}

// ---------- use it ----------

fn valid_run_id(id: &str) -> Result<(), String> {
    if id.len() > 40 || !id.starts_with('u') || !id[1..].chars().all(|c| c.is_ascii_digit()) || id.len() < 2 {
        return Err("Unknown answer.".into());
    }
    Ok(())
}

/// One run of the job's current instructions on a new input, in the same sandbox as practice runs.
#[tauri::command]
pub async fn harness_use(name: String, input: String) -> Result<UseResult, String> {
    use_job(&name, &input).await
}

/// Also what schedules and flow steps run for a Harness job.
pub async fn use_job(name: &str, input: &str) -> Result<UseResult, String> {
    if input.trim().is_empty() {
        return Err("Type what Claude gets first.".into());
    }
    if input.chars().count() > 100_000 {
        return Err("That is too long (over 100,000 characters).".into());
    }
    let wf = job(name)?;
    let p = hx::meta(&wf).practice;
    let cfg = LoopConfig { model: p.and_then(|p| p.model).unwrap_or_else(|| "haiku".into()), ..base_config()? };
    let run_id = format!("u{}", now_ms());
    let answer = rinne_core::looprun::run_once(&wf, &cfg, &run_id, input)
        .await
        .map_err(e)?
        .ok_or("Claude gave no usable answer (it may have tried to reach outside its folder, or timed out). Try again.")?;
    let rec = json!({"input": input, "answer": answer, "at_ms": now_ms()});
    std::fs::write(wf.dir.join(format!("runs/use/{run_id}.json")), rec.to_string()).map_err(e)?;
    Ok(UseResult { answer, run_id })
}

/// Good / Not good on a "Use it" answer: the input becomes a new example (from the next practice on). Good = the
/// answer as given; Not good = the right answer you type.
#[tauri::command(async)]
pub fn harness_feedback(name: String, run_id: String, good: bool, right_answer: Option<Value>, loops: State<'_, Loops>) -> Result<(), String> {
    valid_run_id(&run_id)?;
    not_running(&name, &loops)?;
    let wf = job(&name)?;
    let rec: Value = std::fs::read(wf.dir.join(format!("runs/use/{run_id}.json"))).ok().and_then(|b| serde_json::from_slice(&b).ok()).ok_or("That answer is no longer saved. Run it again.")?;
    let label = if good {
        hx::answer_value(&hx::meta(&wf).answer_kind, rec["answer"].as_str().unwrap_or(""))
    } else {
        match right_answer {
            Some(v) if !v.is_null() && v != json!("") => v,
            _ => return Err("Give the right answer, so it can learn from it.".into()),
        }
    };
    let row = CaseRow { id: run_id.clone(), created: format!("u{}", now_ms()), input: rec["input"].as_str().unwrap_or("").to_owned(), label };
    wf.add_training(&vault_key()?, &[row]).map_err(|x| if x.to_string().contains("already exists") { "That answer is already an example.".to_string() } else { e(x) })
}

// ---------- round 2: change a job after it exists ----------

/// Change the examples of a job: add, delete, set aside / bring back, or bring more in from a file or GitHub (added
/// as practice examples). Returns the examples as the page shows them (set-aside answers stay sealed).
#[tauri::command]
pub async fn harness_examples(name: String, op: hx::ExamplesOp, app: AppHandle) -> Result<Vec<Example>, String> {
    use tauri::Manager;
    not_running(&name, &app.state::<Loops>())?;
    let wf = job(&name)?;
    let key = vault_key()?;
    match op {
        hx::ExamplesOp::Add(v) => hx::add_examples(&wf, &key, &v).map(|_| ()),
        hx::ExamplesOp::Delete(ids) => hx::delete_examples(&wf, &key, &ids),
        hx::ExamplesOp::Aside(c) => hx::set_aside(&wf, &key, &c),
        hx::ExamplesOp::ImportFile(_) => {
            let a = app.clone();
            let v = tauri::async_runtime::spawn_blocking(move || harness_import_file(a)).await.map_err(e)??;
            if v.is_empty() {
                return hx::overview(&wf, &key, false).map(|o| o.examples).map_err(e); // cancelled
            }
            hx::add_examples(&wf, &key, &v).map(|_| ())
        }
        hx::ExamplesOp::ImportGithub(g) => {
            let v = harness_import_github(g.repo, g.kind, g.state, g.limit, g.take_labels).await?;
            hx::add_examples(&wf, &key, &v).map(|_| ())
        }
    }
    .map_err(e)?;
    hx::overview(&wf, &key, false).map(|o| o.examples).map_err(e)
}

/// Change how answers are judged: a new Python check from the choice, or the rubric Claude grades with. Sealed in
/// the vault like at setup, and said in the story.
#[tauri::command(async)]
pub fn harness_check_set(name: String, check: Check, loops: State<'_, Loops>, app: AppHandle) -> Result<(), String> {
    not_running(&name, &loops)?;
    let wf = job(&name)?;
    hx::save_check(&wf, &vault_key()?, &check).map_err(e)?;
    let kind = serde_json::to_value(check.kind).map_err(e)?;
    tell_line(&app, &wf, &name, "result", "check_changed", json!({"check_kind": kind}));
    Ok(())
}

/// Unfinished setups (sealed drafts), newest first.
#[tauri::command(async)]
pub fn harness_drafts() -> Result<Vec<hx::DraftInfo>, String> {
    Ok(hx::drafts(&home(), &vault_key()?))
}

// ---------- a job made from a chat (docs/superpowers/plans/2026-12-07-harness-job-from-chat.md) ----------

/// A chat to read a job from: its lines and the evidence, who and where, where the model call runs, and the repo.
struct ChatIn {
    items: Vec<rinne_core::botchat::Item>,
    ev: hc::Evidence,
    name: String,
    place: String,
    folder: PathBuf,
    repo: PathBuf,
    title: String,
}

fn chat_in(source: &ChatSource) -> Result<ChatIn, String> {
    use rinne_core::botchat;
    let read = |p: &Path| std::fs::read(p).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(|_| "That chat could not be read.".to_string());
    match source {
        ChatSource::Bot { slug, chat } => {
            let (b, path, copy) = crate::bots::chat_file(slug, chat.as_deref())?;
            let text = read(&path)?;
            let store = rinne_core::bots::ChatStore::load(&home(), slug);
            let ev = hc::Evidence { reactions: store.reactions, pins: store.pins, interrupts: hc::interrupts(&text), ..hc::Evidence::default() };
            let place = Path::new(&b.repo).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            Ok(ChatIn { items: botchat::parse(&text, &copy).items, ev, title: format!("your chat with {}", b.name), name: b.name, place, folder: rinne_core::bots::dir(&home(), slug), repo: PathBuf::from(b.repo) })
        }
        ChatSource::Session { slug, name } => {
            let ws = rinne_core::workspace::Workspace::list(&home()).into_iter().find(|w| w.slug == *slug).ok_or("That project is gone.")?;
            ws.record(name).map_err(|_| format!("There is no session named {name} in {slug}."))?;
            let copy = ws.session(name).copy;
            let user_home = dirs::home_dir().ok_or("no home folder")?;
            let path = rinne_core::draft::latest_transcript(&user_home, &copy).ok_or_else(|| format!("No Claude Code transcript found for {name} yet."))?;
            let text = read(&path)?;
            let items = botchat::parse(&text, &copy).items;
            let calls = hc::calls(&items, &crate::activity::decisions(&crate::sessions::terminal_name(slug, name)));
            let ev = hc::Evidence { calls, interrupts: hc::interrupts(&text), session: true, ..hc::Evidence::default() };
            Ok(ChatIn { items, ev, title: format!("session {name} in {slug}"), name: name.clone(), place: slug.clone(), folder: home(), repo: ws.repo })
        }
    }
}

/// Pick mode: the chat as exchanges, each marked from evidence only. No model call.
#[tauri::command(async)]
pub fn harness_chat_read(source: ChatSource) -> Result<hc::ChatPick, String> {
    let c = chat_in(&source)?;
    Ok(hc::ChatPick { exchanges: hc::read(&c.items, &c.ev), name: c.name, place: c.place })
}

/// Build the job from the picked exchanges (their ids): one `claude -p` with no tools proposes it, then it is
/// checked against the chat. Bot chats run in the bot's folder, sessions in Rinne's home.
#[tauri::command]
pub async fn harness_from_chat(source: ChatSource, picked: Vec<String>) -> Result<hc::FromChat, String> {
    let c = chat_in(&source)?;
    let prompt = hc::prompt(&c.items, &c.ev, &picked, &c.name, &c.place).map_err(e)?;
    let reply = crate::bots::ask_claude(&c.folder, "sonnet", &prompt).await?;
    let mut out = hc::check(&reply, &c.items, &c.ev, &picked, source, &c.title).map_err(e)?;
    if let (Some(f), Some(repo)) = (out.draft.from_chat.as_mut(), github_repo(&c.repo)) {
        f.more_from = Some(hc::MoreFrom { repo });
    }
    Ok(out)
}

/// "owner/name" of the repo's first github.com remote.
fn github_repo(repo: &Path) -> Option<String> {
    let remotes = rinne_core::workflow::git(repo, &["remote", "-v"]).ok()?;
    remotes.lines().find_map(|l| rinne_core::github::repo_of_remote(l.split_whitespace().nth(1)?))
}

/// Claude's answers for new inputs, from the draft's instructions, rules and choices: one per input, null where it gave
/// none. They stay "suggested" until you say yes.
#[tauri::command]
pub async fn harness_suggest(draft: Draft, inputs: Vec<String>) -> Result<Vec<Value>, String> {
    if inputs.is_empty() {
        return Ok(vec![]);
    }
    if inputs.len() > 50 {
        return Err("Ask for at most 50 answers at a time.".into());
    }
    let reply = crate::bots::ask_claude(&home(), "sonnet", &hc::suggest_prompt(&draft, &inputs)).await?;
    hc::suggested(&reply, &draft.answer_kind, inputs.len()).map_err(e)
}
