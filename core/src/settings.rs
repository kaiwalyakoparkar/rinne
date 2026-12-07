//! <home>/settings.json: one flat object. Every page saves one key at a time; keys Rinne does not know are kept.
//! Known keys are checked here; session_defaults, which reaches a command line, by src-tauri's sessions.rs.

use anyhow::{bail, Context, Result};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::Path;

/// (id, what it does, default). Ids are the menu's. Pages are go-1 to go-9, in rail order.
pub const SHORTCUTS: [(&str, &str); 15] = [
    ("palette", "Cmd+K"),
    ("keys", "Cmd+/"),
    ("new-session", "Cmd+N"),
    ("new-bot", ""),
    ("new-workflow", ""),
    ("theme", ""),
    ("go-1", "Cmd+1"),
    ("go-2", "Cmd+2"),
    ("go-3", "Cmd+3"),
    ("go-4", "Cmd+4"),
    ("go-5", "Cmd+5"),
    ("go-6", "Cmd+6"),
    ("go-7", "Cmd+7"),
    ("go-8", "Cmd+8"),
    ("go-9", "Cmd+9"),
];

/// Taken by macOS, the standard menus or a page of Rinne.
const RESERVED: [(&str, &str); 19] = [
    ("Cmd+Q", "Quit"), ("Cmd+W", "Close window"), ("Cmd+C", "Copy"), ("Cmd+V", "Paste"), ("Cmd+X", "Cut"), ("Cmd+A", "Select all"),
    ("Cmd+Z", "Undo"), ("Shift+Cmd+Z", "Redo"), ("Cmd+,", "Settings"), ("Cmd+H", "Hide Rinne"), ("Alt+Cmd+H", "Hide others"),
    ("Cmd+M", "Minimise"), ("Ctrl+Cmd+F", "Full screen"), ("Cmd+\\", "Show or hide the sessions list"), ("Shift+Cmd+G", "All sessions"),
    ("Shift+Cmd+3", "a macOS screenshot"), ("Shift+Cmd+4", "a macOS screenshot"), ("Shift+Cmd+5", "a macOS screenshot"), ("Cmd+`", "Next window"),
];

/// One spelling for a shortcut: modifiers in macOS order, then the key. It must have Cmd: anything else belongs to the
/// terminal (Ctrl+C) or types a letter. "" = none.
pub fn shortcut(s: &str) -> Result<String> {
    if s.is_empty() {
        return Ok(String::new());
    }
    let (mods, key) = match s.rsplit_once('+') {
        Some((m, k)) => (m, k.to_ascii_uppercase()),
        None => bail!("A shortcut needs ⌘ and one key."),
    };
    let mut on = [false; 4];
    for m in mods.split('+') {
        let i = ["Ctrl", "Alt", "Shift", "Cmd"].iter().position(|x| *x == m).context("A shortcut uses ⌘, with ⌃, ⌥ or ⇧ if you like.")?;
        on[i] = true;
    }
    if !on[3] {
        bail!("A shortcut needs ⌘: other keys belong to the terminal.");
    }
    if key.len() != 1 || !key.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || ",./;'[]\\-=`".contains(c)) {
        bail!("Use a letter, a digit or one of , . / ; ' [ ] - = with ⌘.");
    }
    let mut out: Vec<&str> = ["Ctrl", "Alt", "Shift", "Cmd"].into_iter().zip(on).filter(|(_, o)| *o).map(|(m, _)| m).collect();
    out.push(&key);
    let out = out.join("+");
    if let Some((_, what)) = RESERVED.iter().find(|(r, _)| *r == out) {
        bail!("That shortcut is already used for {what}.");
    }
    Ok(out)
}

/// Every shortcut as it is now: the defaults with the user's changes. A bad or clashing saved one falls back to none.
pub fn shortcuts(settings: &Value) -> BTreeMap<String, String> {
    let mine = &settings["keys"];
    let mut out = BTreeMap::new();
    let mut used = vec![];
    // Yours first, so a default that clashes with one of yours gives way.
    for own in [true, false] {
        for (id, default) in SHORTCUTS {
            if mine[id].is_string() != own {
                continue;
            }
            let mut k = shortcut(mine[id].as_str().unwrap_or(default)).unwrap_or_default();
            if used.contains(&k) {
                k = String::new();
            }
            if !k.is_empty() {
                used.push(k.clone());
            }
            out.insert(id.to_string(), k);
        }
    }
    out
}

fn keys(v: &Value) -> Result<Value> {
    let mut out = Map::new();
    for (id, k) in v.as_object().context("Shortcuts are a list of names and keys.")? {
        if !SHORTCUTS.iter().any(|(s, _)| s == id) {
            bail!("Rinne has no action called {id}.");
        }
        out.insert(id.clone(), shortcut(k.as_str().context("A shortcut is text.")?)?.into());
    }
    // Clashes: between yours, and with the defaults you left alone.
    let mut used: Vec<(String, &str)> = vec![];
    for (id, default) in SHORTCUTS {
        let k = out.get(id).and_then(Value::as_str).unwrap_or(default).to_string();
        if let Some((_, other)) = used.iter().find(|(u, _)| !k.is_empty() && *u == k) {
            bail!("{k} is already used ({other}).");
        }
        used.push((k, id));
    }
    Ok(out.into())
}

fn word(v: &Value, ok: &[&str], what: &str) -> Result<()> {
    if !v.as_str().is_some_and(|s| ok.contains(&s)) {
        bail!("{what}: pick one of {}.", ok.join(", "));
    }
    Ok(())
}

fn number(v: &Value, lo: i64, hi: i64, what: &str) -> Result<()> {
    if !v.as_i64().is_some_and(|n| (lo..=hi).contains(&n)) {
        bail!("{what}: pick a number from {lo} to {hi}.");
    }
    Ok(())
}

/// One setting, checked and tidied. Keys this does not know pass as they are (other pages', a newer Rinne's).
fn check(key: &str, v: Value) -> Result<Value> {
    if key.is_empty() || key.len() > 60 || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        bail!("{key:?} is not a setting.");
    }
    match key {
        "theme" => word(&v, &["system", "light", "dark"], "Theme")?,
        "accent" => word(&v, &["gold", "blue", "green", "violet", "red", "teal"], "Accent")?,
        "text_size" => number(&v, 90, 130, "Text size")?,
        "term_theme" => word(&v, &["dark", "light", "match", "contrast"], "Terminal theme")?,
        "term_font" => number(&v, 9, 24, "Terminal text size")?,
        // true/false is how an older Rinne saved it.
        "notify" if !v.is_boolean() => word(&v, &["all", "needs", "none"], "Notifications")?,
        "sound" | "keep_awake" | "menu_bar" | "dock_panel" | "dock_hide_idle" if !v.is_boolean() => bail!("On or off."),
        "dock_place" => word(&v, &["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right", "left-center", "right-center"], "Panel place")?,
        "links_in" => word(&v, &["browser", "rinne"], "Open links")?,
        "language" => word(&v, &["system", "en", "de", "fr", "es", "hi", "ja"], "Language")?,
        "shell" if !shells().iter().any(|s| v == s.as_str()) => bail!("That shell is not in this Mac's list of shells (/etc/shells)."),
        "list_limits" => {
            number(&v["count"], 5, 500, "Sessions shown")?;
            number(&v["days"], 1, 365, "Days shown")?;
        }
        "keys" => return keys(&v),
        "name" => {
            let n = v.as_str().map(str::trim).unwrap_or("");
            if n.is_empty() || n.chars().count() > 40 {
                bail!("Your name: 1 to 40 characters.");
            }
            return Ok(n.into());
        }
        "session_defaults" if !v.is_object() => bail!("Session defaults are a group of settings."),
        _ => {}
    }
    Ok(v)
}

/// The shells macOS allows, from /etc/shells.
pub fn shells() -> Vec<String> {
    shells_in(&std::fs::read_to_string("/etc/shells").unwrap_or_default())
}

fn shells_in(text: &str) -> Vec<String> {
    text.lines().map(str::trim).filter(|l| l.starts_with('/') && !l.contains(char::is_whitespace)).map(str::to_owned).collect()
}

/// What a plain terminal runs: the chosen shell if macOS allows it, else zsh.
pub fn shell_argv(settings: &Value) -> Vec<String> {
    argv_of(settings["shell"].as_str().unwrap_or(""), &shells())
}

fn argv_of(want: &str, allowed: &[String]) -> Vec<String> {
    let sh = if allowed.iter().any(|s| s == want) { want } else { "/bin/zsh" };
    // csh and tcsh take -l only alone; they are interactive in a terminal anyway.
    vec![sh.into(), if sh.ends_with("csh") { "-l" } else { "-il" }.into()]
}

/// The whole file. Missing = empty; damaged = an error, never overwritten.
pub fn read(home: &Path) -> Result<Value> {
    let p = home.join("settings.json");
    match std::fs::read(&p) {
        Ok(b) => serde_json::from_slice::<Map<String, Value>>(&b).map(Value::Object).with_context(|| format!("Rinne cannot read {}. Fix or move that file, then try again.", p.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(e).with_context(|| format!("Rinne cannot read {}", p.display())),
    }
}

/// Change one key and keep the rest. null removes it (back to the default). The caller holds a lock.
pub fn set(home: &Path, key: &str, v: Value) -> Result<()> {
    let mut all = read(home)?;
    if v.is_null() {
        all.as_object_mut().expect("read gives an object").remove(key);
    } else {
        all[key] = check(key, v)?;
    }
    crate::schedule::Store::at(home.to_path_buf()).write("settings.json", &serde_json::to_vec_pretty(&all)?)
}

/// Should a notice of this kind show? "needs" = something waits for you or failed; anything else is news.
pub fn notify_on(settings: &Value, kind: &str) -> bool {
    match &settings["notify"] {
        Value::Bool(b) => *b,
        Value::String(s) if s == "none" => false,
        Value::String(s) if s == "needs" => kind == "needs",
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saving_one_key_keeps_every_other_one_and_a_damaged_file() {
        use std::os::unix::fs::PermissionsExt;
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("settings.json");
        std::fs::write(&p, r#"{"onboarded":true,"from_the_future":{"a":[1]}}"#).unwrap();
        let set = |k: &str, v: Value| set(t.path(), k, v);
        set("theme", json!("dark")).unwrap();
        set("accent", json!("blue")).unwrap();
        set("accent", Value::Null).unwrap();
        assert_eq!(read(t.path()).unwrap(), json!({"onboarded": true, "from_the_future": {"a": [1]}, "theme": "dark"}));
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(set("theme", json!("pink")).is_err() && set("text_size", json!(500)).is_err() && set("name", json!("  ")).is_err() && set("../x", json!(1)).is_err());
        std::fs::write(&p, "{oops").unwrap();
        assert!(set("theme", json!("light")).is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "{oops");
    }

    #[test]
    fn shortcuts_have_one_spelling_and_never_take_a_reserved_one() {
        assert_eq!(shortcut("Shift+Cmd+k").unwrap(), shortcut("Cmd+Shift+K").unwrap());
        assert_eq!(shortcut("").unwrap(), "");
        for bad in ["Cmd+Q", "Cmd+w", "Cmd+C", "Cmd+V", "Cmd+X", "Cmd+A", "Cmd+Z", "Cmd+,", "Cmd+Shift+Z", "Ctrl+C", "K", "Shift+K", "Cmd+", "Cmd+Enter", "Cmd+é", "Hyper+Cmd+K"] {
            assert!(shortcut(bad).is_err(), "{bad}");
        }
        for (id, d) in SHORTCUTS {
            assert_eq!(shortcut(d).unwrap(), d, "{id}");
        }
    }

    #[test]
    fn clashing_shortcuts_are_refused_and_an_old_file_never_gives_two() {
        let ok = keys(&json!({"palette": "Cmd+P", "theme": "Cmd+Shift+L"})).unwrap();
        assert_eq!(ok, json!({"palette": "Cmd+P", "theme": "Shift+Cmd+L"}));
        assert!(keys(&json!({"palette": "Cmd+N"})).is_err(), "clashes with the default of New session");
        assert!(keys(&json!({"palette": "Cmd+N", "new-session": "Cmd+K"})).is_ok(), "a swap");
        assert!(keys(&json!({"quit": "Cmd+P"})).is_err());
        let now = shortcuts(&json!({"keys": {"theme": "Cmd+K", "new-bot": "Cmd+Q"}}));
        assert_eq!((now["theme"].as_str(), now["palette"].as_str(), now["new-bot"].as_str(), now["go-9"].as_str()), ("Cmd+K", "", "", "Cmd+9"));
    }

    #[test]
    fn a_plain_terminal_only_runs_a_shell_macos_lists() {
        let allowed = shells_in("# comment\n/bin/bash\n /bin/tcsh \n/opt/fish\nrelative\n/bin/x y\n");
        assert_eq!(allowed, ["/bin/bash", "/bin/tcsh", "/opt/fish"]);
        assert_eq!(argv_of("/opt/fish", &allowed), ["/opt/fish", "-il"]);
        assert_eq!(argv_of("/bin/tcsh", &allowed), ["/bin/tcsh", "-l"]);
        for bad in ["", "/tmp/evil", "/bin/bash -c id", "bash", "/bin/zsh"] {
            assert_eq!(argv_of(bad, &allowed), ["/bin/zsh", "-il"], "{bad}");
        }
        assert!(check("shell", json!("/tmp/evil")).is_err() && check("shell", json!(3)).is_err());
        assert!(shells().iter().any(|s| s == "/bin/zsh"));
        assert!(check("session_defaults", json!("x")).is_err());
    }

    #[test]
    fn notices_follow_the_level_and_the_old_switch() {
        assert!(notify_on(&json!({}), "news") && notify_on(&json!({"notify": true}), "news") && !notify_on(&json!({"notify": false}), "needs"));
        assert!(notify_on(&json!({"notify": "needs"}), "needs") && !notify_on(&json!({"notify": "needs"}), "news"));
        assert!(!notify_on(&json!({"notify": "none"}), "needs") && notify_on(&json!({"notify": "all"}), "news"));
    }
}
