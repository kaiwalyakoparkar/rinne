//! Answer Claude Code's own questions in a bot's live terminal. Every key is pressed only after the screen was read and
//! showed the expected question with the cursor where it should be (same idea as sessions::trust_keys), so a click in
//! the chat can never answer some other dialog.

use rinne_core::botchat::{folder_ask, moves, plan_rows, question_rows, review_ready, Row, Q};
use rinne_engine::hc_client::HcClient;
use serde::Deserialize;
use serde_json::json;
use std::time::{Duration, Instant};

const GONE: &str = "That question is no longer on the bot's screen, so nothing was pressed. Open its session to see what it shows.";

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Answer {
    pub choices: Vec<usize>,
    pub custom: String,
}

pub async fn read(hc: &HcClient, term: &str) -> Result<String, String> {
    hc.call("terminal.read", json!({"terminal": term})).await.map(|v| v["text"].as_str().unwrap_or("").to_owned()).map_err(|e| format!("{e:#}"))
}

async fn press(hc: &HcClient, term: &str, keys: &[&str]) -> Result<(), String> {
    hc.call("terminal.keys", json!({"terminal": term, "keys": keys})).await.map(|_| ()).map_err(|e| format!("{e:#}"))
}

async fn until<T>(hc: &HcClient, term: &str, ms: u64, f: impl Fn(&str) -> Option<T> + Send + Sync) -> Result<Option<T>, String> {
    let end = Instant::now() + Duration::from_millis(ms);
    loop {
        if let Some(t) = f(&read(hc, term).await?) {
            return Ok(Some(t));
        }
        if Instant::now() > end {
            return Ok(None);
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
}

/// Put the cursor on row `to` and see it there.
async fn move_to(hc: &HcClient, term: &str, rows: &(dyn Fn(&str) -> Option<Vec<Row>> + Send + Sync), to: usize) -> Result<(), String> {
    for _ in 0..3 {
        let r = until(hc, term, 3000, rows).await?.filter(|r| to < r.len()).ok_or(GONE)?;
        let keys = moves(&r, to);
        if keys.is_empty() {
            return Ok(());
        }
        press(hc, term, &keys).await?;
        if until(hc, term, 2500, |s| rows(s).filter(|r| r.get(to).is_some_and(|x| x.cursor))).await?.is_some() {
            return Ok(());
        }
    }
    Err("Could not move to that answer on the bot's screen; nothing was chosen. Open its session and answer there.".into())
}

pub fn check(qs: &[Q], answers: &[Answer]) -> Result<(), String> {
    if qs.is_empty() || qs.len() != answers.len() {
        return Err("Answer every question first.".into());
    }
    for (q, a) in qs.iter().zip(answers) {
        let n = a.choices.len() + usize::from(!a.custom.trim().is_empty());
        if n == 0 || (!q.multi && n != 1) || a.choices.iter().any(|c| *c >= q.options.len()) {
            return Err(format!("Pick an answer for “{}”.", q.question));
        }
    }
    Ok(())
}

/// One plain line: the text goes into a one-line field, where Enter would submit it early.
pub fn one_line(s: &str) -> String {
    s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ").chars().take(2000).collect()
}

pub async fn answer(hc: &HcClient, term: &str, qs: &[Q], answers: &[Answer]) -> Result<(), String> {
    check(qs, answers)?;
    for (q, a) in qs.iter().zip(answers) {
        let rows = |s: &str| question_rows(s, q);
        let own = q.options.len(); // the "Type something" row follows the options
        let custom = one_line(&a.custom);
        if !q.multi {
            if custom.is_empty() {
                move_to(hc, term, &rows, a.choices[0]).await?;
                press(hc, term, &["enter"]).await?;
            } else {
                move_to(hc, term, &rows, own).await?;
                hc.call("terminal.send", json!({"terminal": term, "text": custom, "force": true})).await.map_err(|e| format!("{e:#}"))?;
            }
        } else {
            for i in 0..q.options.len() {
                let want = a.choices.contains(&i);
                let now = until(hc, term, 3000, rows).await?.ok_or(GONE)?;
                if now[i].checked == Some(want) {
                    continue;
                }
                move_to(hc, term, &rows, i).await?;
                press(hc, term, &["enter"]).await?;
                until(hc, term, 2500, |s| rows(s).filter(|r| r[i].checked == Some(want))).await?.ok_or("The bot's screen did not take that choice. Open its session and answer there.")?;
            }
            if !custom.is_empty() {
                move_to(hc, term, &rows, own).await?;
                hc.call("terminal.send", json!({"terminal": term, "text": custom, "force": true})).await.map_err(|e| format!("{e:#}"))?;
                let ticked = |r: &Vec<Row>| r[own].checked == Some(true) && r[own].cursor;
                let typed = until(hc, term, 4000, |s| rows(s).filter(|r| !r[own].label.starts_with("Type something"))).await?.ok_or("The bot's screen did not take your text. Open its session and answer there.")?;
                if !ticked(&typed) {
                    // Pasting ticks the row and the Enter after it unticks it: tick it again.
                    move_to(hc, term, &rows, own).await?;
                    press(hc, term, &["enter"]).await?;
                    until(hc, term, 2500, |s| rows(s).filter(ticked)).await?.ok_or("The bot's screen did not take your text. Open its session and answer there.")?;
                }
            }
            let r = until(hc, term, 3000, rows).await?.ok_or(GONE)?;
            let submit = r.iter().position(|x| x.checked.is_none() && (x.label == "Submit" || x.label == "Next")).ok_or(GONE)?;
            move_to(hc, term, &rows, submit).await?;
            press(hc, term, &["enter"]).await?;
        }
        until(hc, term, 4000, |s| question_rows(s, q).is_none().then_some(())).await?.ok_or("The bot's screen did not move on. Open its session to finish answering.")?;
    }
    if qs.len() > 1 || qs.iter().any(|q| q.multi) {
        until(hc, term, 4000, |s| review_ready(s, qs).then_some(())).await?.ok_or("The bot's screen did not show your answers for review. Open its session to send them.")?;
        press(hc, term, &["enter"]).await?;
    }
    Ok(())
}

/// Skip: Esc, only while one of these very questions (or their review) is on screen.
pub async fn skip(hc: &HcClient, term: &str, qs: &[Q]) -> Result<(), String> {
    let s = read(hc, term).await?;
    if !qs.iter().any(|q| question_rows(&s, q).is_some()) && !review_ready(&s, qs) {
        return Err(GONE.into());
    }
    press(hc, term, &["esc"]).await
}

/// "Allow this folder" was clicked: answer Claude Code's question about exactly that folder with Yes.
pub async fn allow_folder(hc: &HcClient, term: &str, folder: &str) -> Result<(), String> {
    let gone = "Claude Code is no longer asking about that folder.";
    let (_, yes) = folder_ask(&read(hc, term).await?).filter(|(f, _)| f == folder).ok_or(gone)?;
    if !yes {
        press(hc, term, &["down"]).await?;
        until(hc, term, 2500, |s| folder_ask(s).filter(|(f, yes)| f == folder && *yes)).await?.ok_or(gone)?;
    }
    press(hc, term, &["enter"]).await
}

pub async fn plan(hc: &HcClient, term: &str, approve: bool) -> Result<(), String> {
    let (_, yes, no) = plan_rows(&read(hc, term).await?).ok_or("The plan is no longer on the bot's screen, so nothing was pressed.")?;
    let to = if approve { yes } else { no }.ok_or("This Claude Code words that choice differently. Open the bot's session and answer there.")?;
    move_to(hc, term, &|s| plan_rows(s).map(|(r, _, _)| r), to).await?;
    press(hc, term, &["enter"]).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use rinne_core::botchat::Opt;

    fn q(text: &str, multi: bool, o: &[&str]) -> Q {
        Q { question: text.into(), multi, options: o.iter().map(|l| Opt { label: l.to_string(), ..Opt::default() }).collect(), ..Q::default() }
    }

    #[test]
    fn answers_are_complete_and_one_line() {
        let one = q("A?", false, &["x", "y"]);
        let a = |c: &[usize], t: &str| Answer { choices: c.to_vec(), custom: t.into() };
        assert!(check(std::slice::from_ref(&one), &[a(&[1], "")]).is_ok());
        assert!(check(std::slice::from_ref(&one), &[a(&[], "own")]).is_ok());
        for bad in [a(&[], " "), a(&[2], ""), a(&[0], "own"), a(&[0, 1], "")] {
            assert!(check(std::slice::from_ref(&one), &[bad]).is_err());
        }
        assert!(check(&[q("B?", true, &["x", "y"])], &[a(&[0, 1], "own")]).is_ok());
        assert!(check(&[], &[]).is_err());
        assert_eq!(one_line("a\nb\r\u{1b}[A c"), "a b [A c");
    }

    /// Against a real Claude Code on a stand-in API (see the report): RINNE_QA_TERM names the terminal, RINNE_QA_HC the
    /// hc session, and the questions are the stand-in's.
    #[tokio::test]
    #[ignore]
    async fn real_screen() {
        let env = |k: &str| std::env::var(k).unwrap();
        let hc = HcClient::connect(std::path::Path::new(&env("RINNE_QA_HC_BIN")), &env("RINNE_QA_HC")).await.unwrap();
        let term = env("RINNE_QA_TERM");
        let one = q("Which label fits issue 451?", false, &["Bug", "Docs", "Feature request"]);
        let many = q("Which areas should I check first in this repository today?", true, &["Upload", "Search", "Docs"]);
        let a = |c: &[usize], t: &str| Answer { choices: c.to_vec(), custom: t.into() };
        let r = match env("RINNE_QA_CASE").as_str() {
            "one" => answer(&hc, &term, &[one], &[a(&[2], "")]).await,
            "own" => answer(&hc, &term, &[one], &[a(&[], "my own words")]).await,
            "multi" => answer(&hc, &term, &[many], &[a(&[0, 2], "")]).await,
            "two" => answer(&hc, &term, &[one, many], &[a(&[1], ""), a(&[1], "also tests")]).await,
            "skip" => skip(&hc, &term, &[one]).await,
            "wrong" => { assert!(answer(&hc, &term, &[q("Delete everything?", false, &["Yes"])], &[a(&[0], "")]).await.is_err()); Ok(()) }
            "approve" => plan(&hc, &term, true).await,
            _ => plan(&hc, &term, false).await,
        };
        r.unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        println!("{}", read(&hc, &term).await.unwrap());
    }
}
