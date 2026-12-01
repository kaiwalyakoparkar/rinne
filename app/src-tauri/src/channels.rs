//! Channels: you post in a group chat; the bots you mention answer in turn, each in its own running chat (so the
//! approval gate and its settings apply as always). A bot's reply may mention another, at most HOPS times per post.

use crate::bots::{chat_of, e, ensure_started, send_checked, term_status, trash, word};
use crate::loops::home;
use crate::sessions::at_prompt;
use crate::AppState;
use rinne_core::botchat::reply_after;
use rinne_core::bots::write_private;
use rinne_core::channels::{self as ch, Channel, Message, HOPS};
use serde::Serialize;
use serde_json::json;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Manager};

#[derive(Clone, Default, Serialize)]
pub struct Run {
    bot: String,
    hops: usize,
    #[serde(skip)]
    stop: bool,
}

static RUNS: Mutex<Option<HashMap<String, Run>>> = Mutex::new(None);

fn runs<T>(f: impl FnOnce(&mut HashMap<String, Run>) -> T) -> T {
    f(RUNS.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_default())
}

#[derive(Serialize)]
pub struct View {
    channel: Channel,
    messages: Vec<Message>,
    memory: String,
    running: Option<Run>,
    max_hops: usize,
}

#[tauri::command(async)]
pub fn channel_list() -> Vec<Channel> {
    ch::list(&home())
}

#[tauri::command(async)]
pub fn channel_save(channel: Channel) -> Result<String, String> {
    ch::save(&home(), &channel).map_err(e)
}

#[tauri::command(async)]
pub fn channel_open(slug: String) -> Result<View, String> {
    Ok(View {
        channel: ch::read(&home(), &slug).map_err(e)?,
        messages: ch::messages(&home(), &slug),
        memory: ch::memory(&home(), &slug),
        running: runs(|r| r.get(&slug).cloned()),
        max_hops: HOPS,
    })
}

#[tauri::command(async)]
pub fn channel_memory_set(slug: String, text: String) -> Result<(), String> {
    ch::read(&home(), &slug).map_err(e)?;
    write_private(&ch::dir(&home(), &slug).join("memory.md"), text.as_bytes()).map_err(e)
}

/// The channel's folder → Trash. The bots stay.
#[tauri::command(async)]
pub fn channel_delete(slug: String) -> Result<(), String> {
    ch::read(&home(), &slug).map_err(e)?;
    channel_stop(slug.clone());
    trash(&ch::dir(&home(), &slug))
}

#[tauri::command(async)]
pub fn channel_stop(slug: String) {
    runs(|r| {
        if let Some(x) = r.get_mut(&slug) {
            x.stop = true;
        }
    });
}

fn say(slug: &str, from: &str, text: &str, hop: usize) -> Result<(), String> {
    let at_ms = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    ch::append(&home(), slug, &Message { id: rinne_core::bots::uuid(), from: from.into(), text: text.into(), at_ms, hop }).map_err(e)
}

/// Returns the bots that will answer (none when nobody is mentioned).
#[tauri::command(async)]
pub fn channel_post(slug: String, text: String, app: AppHandle) -> Result<Vec<String>, String> {
    let c = ch::read(&home(), &slug).map_err(e)?;
    let text = text.trim().to_owned();
    if text.is_empty() {
        return Err("Write a message first.".into());
    }
    let to = ch::mentions(&text, &c.bots, true);
    // Claim the channel before anything is written, so two quick posts cannot both start a round.
    let claimed = to.is_empty() || runs(|r| if r.contains_key(&slug) { false } else { r.insert(slug.clone(), Run { bot: to[0].clone(), ..Run::default() }); true });
    if !claimed {
        return Err("The bots are still answering your last post. Wait, or press Stop; your message was not sent.".into());
    }
    if let Err(x) = say(&slug, "you", &text, 0) {
        if !to.is_empty() {
            runs(|r| r.remove(&slug));
        }
        return Err(x);
    }
    if !to.is_empty() {
        let first = to.clone();
        tauri::async_runtime::spawn(async move {
            round(&app, &slug, &c, first).await;
            runs(|r| r.remove(&slug));
        });
    }
    Ok(to)
}

async fn round(app: &AppHandle, slug: &str, c: &Channel, first: Vec<String>) {
    let mut queue: VecDeque<(String, usize)> = first.into_iter().map(|b| (b, 0)).collect();
    let mut hops = 0;
    while let Some((bot, hop)) = queue.pop_front() {
        let stopped = runs(|r| r.get_mut(slug).map(|x| { x.bot = bot.clone(); x.hops = hops; x.stop }).unwrap_or(true));
        let answer = if stopped { Ok(None) } else { turn(app, slug, c, &bot).await };
        match answer {
            Ok(None) => {
                let _ = say(slug, "", "Stopped by you.", 0);
                return;
            }
            Ok(Some(text)) => {
                let _ = say(slug, &bot, &text, hop);
                for m in ch::mentions(&text, &c.bots, false).into_iter().filter(|m| *m != bot) {
                    if hops == HOPS {
                        let _ = say(slug, "", &format!("@{bot} also asked @{m}, but bots may hand over only {HOPS} times per post. Post again to go on."), 0);
                        break;
                    }
                    hops += 1;
                    queue.push_back((m, hops));
                }
            }
            Err(x) => {
                let _ = say(slug, "", &format!("@{bot} did not answer. {x}"), 0);
            }
        }
    }
}

/// One bot's answer; None = you pressed Stop.
async fn turn(app: &AppHandle, slug: &str, c: &Channel, bot: &str) -> Result<Option<String>, String> {
    let st = app.state::<AppState>();
    let stop = || runs(|r| r.get(slug).is_none_or(|x| x.stop));
    ensure_started(&st, bot).await?;
    let began = Instant::now();
    // Wait until it is at its prompt: it may be starting, working for you, or asking to trust its folder.
    loop {
        if stop() {
            return Ok(None);
        }
        let (state, status, turn) = term_status(&st, bot).await?;
        if state != "live" {
            return Err("It stopped.".into());
        }
        let asking = chat_of(bot).is_some_and(|c| c.asking.is_some());
        // A bot started just now has had no turn yet: idle for a while is its prompt (send_checked looks at the screen).
        let fresh = turn == 0 && word(&status) == "idle" && began.elapsed() > Duration::from_secs(6);
        if !asking && (at_prompt(&json!(state), &status, &json!(turn)) || fresh) {
            break;
        }
        if began.elapsed() > Duration::from_secs(600) {
            return Err(if asking || word(&status) == "blocked" { "It waits for your answer in its own chat." } else { "It was busy for 10 minutes." }.into());
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    let all = ch::messages(&home(), slug);
    let marker = format!("[#{slug} {}]", &rinne_core::bots::uuid()[..8]);
    let recent = &all[all.len().saturating_sub(20)..];
    let text = ch::prompt(c, &marker, bot, &ch::memory(&home(), slug), recent, &ch::dir(&home(), slug).join("memory.md"));
    send_checked(&st, bot, &text).await?;
    let sent = Instant::now();
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if stop() {
            return Ok(None);
        }
        let (state, status, turn) = term_status(&st, bot).await?;
        if state != "live" {
            return Err("It stopped before answering.".into());
        }
        if sent.elapsed() > Duration::from_secs(5) && at_prompt(&json!(state), &status, &json!(turn)) {
            if let Some(r) = chat_of(bot).and_then(|c| reply_after(&c, &marker)) {
                return Ok(Some(r));
            }
        }
        if sent.elapsed() > Duration::from_secs(1200) {
            return Err("No answer in 20 minutes; it may wait for your approval in its own chat.".into());
        }
    }
}
