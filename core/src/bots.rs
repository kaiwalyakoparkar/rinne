//! Bots (spec §5, canvas A15): <home>/bots/<slug>/bot.md (front matter + job) and memory.md.
//! Beside them, written by Rinne only: bots/roster.json (folders, unread, muted, hidden), bots/<slug>/chat.json
//! (queue, reactions, pins, chat names), bots/<slug>/attachments/.

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Bot {
    pub slug: String,
    pub name: String,
    /// Its title, e.g. "Sorts new issues".
    pub role: String,
    pub colour: String,
    /// The repo it works on, in its own copy.
    pub repo: String,
    /// sonnet | opus | haiku | "" (the user's Claude Code default)
    pub model: String,
    /// Optional extras beyond its own copy: "shell", "web".
    pub tools: Vec<String>,
    /// What it should do, briefed like a teammate.
    pub job: String,
    /// low | medium | high | xhigh | max | "" (default)
    pub effort: String,
    pub pinned: bool,
    // Everything below is optional in bot.md: left out when empty, so files written by an older Rinne stay as they are.
    /// "0".."11": one of the drawn faces; "" = initials.
    pub face: String,
    /// Model offered (never taken by itself) when a usage limit stops the bot.
    pub backup_model: String,
    /// "" (Claude Code's own default) | manual | plan | acceptEdits | auto | dontAsk
    pub mode: String,
    /// Folders Claude Code may also read and search.
    pub add_dirs: Vec<String>,
    /// Folders its file tools are refused in.
    pub deny_dirs: Vec<String>,
    pub skills_off: Vec<String>,
    /// "" = queue what you send while it works; "interrupt" = stop it and send now.
    pub when_busy: String,
    pub plan_first: bool,
    /// "" = all | needs | none
    pub notify: String,
}

pub fn dir(home: &Path, slug: &str) -> PathBuf {
    home.join("bots").join(slug)
}

/// A slug from the UI names one folder in bots/ and can never leave it.
pub fn valid_slug(slug: &str) -> Result<()> {
    if slug.is_empty() || slug.starts_with('.') || slug.contains(['/', '\\', '\0']) {
        bail!("No bot named {slug:?}.");
    }
    Ok(())
}

pub fn slugify(name: &str) -> String {
    let s: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-").chars().take(40).collect::<String>().trim_matches('-').to_owned()
}

/// Temp file + rename, owner-only: these files hold prompts.
pub fn write_private(p: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    if let Some(d) = p.parent() {
        fs::create_dir_all(d)?;
    }
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = p.with_file_name(format!(".{}.{}.{n}.tmp", p.file_name().unwrap_or_default().to_string_lossy(), std::process::id()));
    let mut f = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    fs::rename(tmp, p)?;
    Ok(())
}

/// Writes bot.md (and memory.md when given). `create` refuses an existing bot. Returns the slug.
pub fn save(home: &Path, b: &Bot, memory: Option<&str>, create: bool) -> Result<String> {
    let missing: Vec<&str> = [("Name", b.name.trim().is_empty()), ("What should it do?", b.job.trim().is_empty()), ("Repo", b.repo.trim().is_empty())]
        .iter().filter(|(_, m)| *m).map(|(n, _)| *n).collect();
    if !missing.is_empty() {
        bail!("Fill in: {}", missing.join(", "));
    }
    let slug = if create || b.slug.is_empty() { slugify(&b.name) } else { b.slug.clone() };
    if slug.is_empty() {
        bail!("Name needs at least one letter or digit.");
    }
    valid_slug(&slug)?;
    let d = dir(home, &slug);
    if create && d.exists() {
        bail!("A bot named {} already exists.", b.name);
    }
    fs::create_dir_all(&d)?;
    let one = |s: &str| s.replace(['\n', '\r'], " ");
    let mut md = format!(
        "---\nname: {}\nrole: {}\ncolour: {}\nrepo: {}\nmodel: {}\neffort: {}\npinned: {}\ntools: {}\n",
        one(&b.name), one(&b.role), one(&b.colour), one(&b.repo), one(&b.model), one(&b.effort), b.pinned, one(&b.tools.join(", "))
    );
    for (k, v) in [("face", &b.face), ("backup_model", &b.backup_model), ("mode", &b.mode), ("when_busy", &b.when_busy), ("notify", &b.notify)] {
        if !v.is_empty() {
            md += &format!("{k}: {}\n", one(v));
        }
    }
    for (k, v) in [("add_dirs", &b.add_dirs), ("deny_dirs", &b.deny_dirs), ("skills_off", &b.skills_off)] {
        if !v.is_empty() {
            md += &format!("{k}: {}\n", serde_json::to_string(v)?); // JSON: a path may hold a comma
        }
    }
    if b.plan_first {
        md += "plan_first: true\n";
    }
    md += &format!("---\n{}\n", b.job.trim_end());
    write_private(&d.join("bot.md"), md.as_bytes())?;
    if let Some(m) = memory {
        write_private(&d.join("memory.md"), m.as_bytes())?;
    } else if !d.join("memory.md").exists() {
        write_private(&d.join("memory.md"), b"")?;
    }
    Ok(slug)
}

pub fn read(home: &Path, slug: &str) -> Result<Bot> {
    valid_slug(slug)?;
    let text = fs::read_to_string(dir(home, slug).join("bot.md"))?;
    let rest = text.strip_prefix("---\n").ok_or_else(|| anyhow::anyhow!("bot.md has no front matter"))?;
    let (front, job) = rest.split_once("\n---\n").ok_or_else(|| anyhow::anyhow!("bot.md front matter is not closed"))?;
    let get = |k: &str| front.lines().find_map(|l| l.strip_prefix(&format!("{k}:")).map(|v| v.trim().to_owned())).unwrap_or_default();
    let list = |k: &str| serde_json::from_str::<Vec<String>>(&get(k)).unwrap_or_default();
    Ok(Bot {
        slug: slug.into(),
        name: get("name"),
        role: get("role"),
        colour: get("colour"),
        repo: get("repo"),
        model: get("model"),
        effort: get("effort"),
        pinned: get("pinned") == "true",
        tools: get("tools").split(',').map(|t| t.trim().to_owned()).filter(|t| !t.is_empty()).collect(),
        job: job.trim_end().to_owned(),
        face: get("face"),
        backup_model: get("backup_model"),
        mode: get("mode"),
        add_dirs: list("add_dirs"),
        deny_dirs: list("deny_dirs"),
        skills_off: list("skills_off"),
        when_busy: get("when_busy"),
        plan_first: get("plan_first") == "true",
        notify: get("notify"),
    })
}

pub fn list(home: &Path) -> Vec<Bot> {
    let mut v: Vec<Bot> = fs::read_dir(home.join("bots")).into_iter().flatten().flatten()
        .filter_map(|e| read(home, &e.file_name().to_string_lossy()).ok()).collect();
    v.sort_by(|a, b| b.pinned.cmp(&a.pinned).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    v
}

/// A second bot with the same brief, settings and memories; chats and files stay with the first.
pub fn duplicate(home: &Path, slug: &str) -> Result<String> {
    let mut b = read(home, slug)?;
    let memory = fs::read_to_string(dir(home, slug).join("memory.md")).unwrap_or_default();
    let base: String = b.name.chars().take(28).collect();
    let name = std::iter::once(format!("{base} copy")).chain((b'b'..=b'z').map(|c| format!("{base} copy {}", c as char)))
        .find(|n| !dir(home, &slugify(n)).exists()).ok_or_else(|| anyhow::anyhow!("Too many copies of {}.", b.name))?;
    b.name = name;
    b.slug = String::new();
    b.pinned = false;
    save(home, &b, Some(&memory), true)
}

// ---- roster.json ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Entry {
    pub folder: String,
    pub muted: bool,
    pub hidden: bool,
    /// Marked unread by hand; cleared when you open the chat.
    pub unread: bool,
    /// Time of the newest reply you have seen (transcript timestamp).
    pub seen: String,
    /// You stopped it. A bot runs by itself (Rinne starts it and starts it again) until you do.
    pub stopped: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Roster {
    pub folders: Vec<String>,
    pub bots: BTreeMap<String, Entry>,
}

impl Roster {
    fn path(home: &Path) -> PathBuf {
        home.join("bots/roster.json")
    }
    pub fn load(home: &Path) -> Roster {
        fs::read(Self::path(home)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }
    pub fn save(&self, home: &Path) -> Result<()> {
        write_private(&Self::path(home), &serde_json::to_vec_pretty(self)?)
    }
    /// "" → new = create; old → new = rename; old → "" = remove (its bots move out).
    pub fn folder(&mut self, old: &str, new: &str) -> Result<()> {
        let new = new.trim();
        if new.chars().count() > 40 {
            bail!("Keep folder names under 40 characters.");
        }
        if !new.is_empty() && new != old && self.folders.iter().any(|f| f == new) {
            bail!("There is already a folder named {new}.");
        }
        if old.is_empty() {
            if new.is_empty() {
                bail!("Give the folder a name.");
            }
            self.folders.push(new.into());
            return Ok(());
        }
        if new.is_empty() {
            self.folders.retain(|f| f != old);
        } else {
            self.folders.iter_mut().filter(|f| *f == old).for_each(|f| *f = new.into());
        }
        self.bots.values_mut().filter(|e| e.folder == old).for_each(|e| e.folder = new.into());
        Ok(())
    }
}

// ---- chat.json ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Queued {
    pub id: String,
    pub text: String,
    /// Set when a schedule put it here: its id and what started that run.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub schedule: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub trigger: String,
    /// Goes into a new chat of its own.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub separate: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatName {
    pub name: String,
    pub archived: bool,
}

/// What Rinne keeps about a bot's chats. The words themselves stay in Claude Code's transcripts.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatStore {
    /// Claude Code session id of the running chat ("" = whatever is newest, as before this file existed).
    pub current: String,
    pub current_ms: u64,
    pub queue: Vec<Queued>,
    pub reactions: BTreeMap<String, Vec<String>>,
    pub pins: Vec<String>,
    pub hidden: Vec<String>,
    pub chats: BTreeMap<String, ChatName>,
    /// Set by "Switch to the backup model"; used until the next new chat.
    pub model_now: String,
}

impl ChatStore {
    pub fn path(home: &Path, slug: &str) -> PathBuf {
        dir(home, slug).join("chat.json")
    }
    pub fn load(home: &Path, slug: &str) -> ChatStore {
        fs::read(Self::path(home, slug)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }
    /// Load, change, save under one lock: the queue loop and the UI both write this file.
    pub fn update<T>(home: &Path, slug: &str, f: impl FnOnce(&mut ChatStore) -> T) -> Result<T> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _g = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        read(home, slug)?;
        let mut s = Self::load(home, slug);
        let out = f(&mut s);
        write_private(&Self::path(home, slug), &serde_json::to_vec_pretty(&s)?)?;
        Ok(out)
    }
}

// ---- memory.md ----

/// One memory per line or bullet; indented lines belong to the one above. Headings and blank lines are not memories.
pub fn memories(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for l in text.lines() {
        if l.trim().is_empty() || l.starts_with('#') {
            continue;
        }
        match out.last_mut().filter(|_| l.starts_with([' ', '\t'])) {
            Some(last) => { last.push('\n'); last.push_str(l); }
            None => out.push(l.to_owned()),
        }
    }
    out
}

/// Replace `old` (exactly as listed) with `new`; no `old` = add, no `new` = delete. The bot edits this file too, so a
/// memory that changed meanwhile is an error, never a lost edit.
pub fn memory_set(text: &str, old: Option<&str>, new: Option<&str>) -> Result<String> {
    let new = new.map(|n| {
        let n = n.trim().lines().map(str::trim_end).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n  ");
        if n.is_empty() || n.starts_with("- ") { n } else { format!("- {n}") }
    }).filter(|n| !n.is_empty());
    match (old, new) {
        (None, None) => bail!("Write something to remember."),
        (None, Some(n)) => Ok(format!("{}{}{n}\n", text, if text.is_empty() || text.ends_with('\n') { "" } else { "\n" })),
        (Some(o), n) => {
            if !memories(text).iter().any(|m| m == o) {
                bail!("That memory changed meanwhile (the bot edits this file too). Look again, then retry.");
            }
            let lines: Vec<&str> = text.lines().collect();
            let want: Vec<&str> = o.lines().collect();
            let at = lines.windows(want.len()).position(|w| w == want.as_slice()).ok_or_else(|| anyhow::anyhow!("That memory changed meanwhile. Look again, then retry."))?;
            let mut out: Vec<String> = lines[..at].iter().map(|s| s.to_string()).collect();
            out.extend(n);
            out.extend(lines[at + want.len()..].iter().map(|s| s.to_string()));
            Ok(out.join("\n") + if out.is_empty() { "" } else { "\n" })
        }
    }
}

// ---- names, folders, files ----

/// hc terminal names: at most 32 of a-z 0-9 - _. A bot's session is `bot-<slug>` unless `<workspace>--bot-<slug>-<n>`
/// would be too long; then it is cut and given a short hash, so two long names never meet.
pub fn session_base(workspace: &str, slug: &str) -> String {
    let full = format!("bot-{slug}");
    let room = 32usize.saturating_sub(workspace.len() + 2 + 3); // "--" and "-99"
    if full.len() <= room {
        return full;
    }
    let mut x: u32 = 0x811c9dc5; // FNV-1a
    for b in slug.bytes() { x ^= b as u32; x = x.wrapping_mul(0x01000193); }
    if room < 11 {
        return format!("b-{:04x}", x & 0xffff); // a workspace name over 21 characters: check_terminal says what to do
    }
    let keep = room - 5;
    format!("{}-{:04x}", full.chars().take(keep).collect::<String>().trim_end_matches('-'), x & 0xffff)
}

/// The names a bot's sessions start with: today's (fits hc) and the one an older Rinne used.
fn bases(ws: &str, slug: &str) -> [String; 2] {
    [session_base(ws, slug), format!("bot-{slug}").chars().take(36).collect()]
}

/// Is session `name` of workspace `ws` one of this bot's? "bot-a-2" is bot "a"'s second copy, unless there is a bot "a-2".
/// `all` = every bot's slug.
pub fn owns(ws: &str, slug: &str, all: &[String], name: &str) -> bool {
    let mine = bases(ws, slug);
    mine.iter().any(|b| b == name)
        || (mine.iter().any(|b| name.strip_prefix(&format!("{b}-")).is_some_and(|n| n.parse::<u32>().is_ok()))
            && !all.iter().filter(|o| *o != slug).any(|o| bases(ws, o).iter().any(|b| b == name)))
}

/// The bot whose session this is, if any.
pub fn owner(home: &Path, ws: &str, session: &str) -> Option<Bot> {
    let bots = list(home);
    let all: Vec<String> = bots.iter().map(|b| b.slug.clone()).collect();
    bots.into_iter().find(|b| owns(ws, &b.slug, &all, session))
}

/// A bot's session starts only as the bot: its own tools, folders and rules come with that.
pub fn refuse_bot_session(home: &Path, ws: &str, session: &str) -> Result<()> {
    match owner(home, ws, session) {
        Some(b) => bail!("This is {}'s session. Start it on the Bots page, so its own limits apply.", b.name),
        None => Ok(()),
    }
}

/// For a session that is not a bot's: typed, forked, or made by a schedule, flow or workflow.
pub fn check_session_name(home: &Path, ws: &str, name: &str) -> Result<()> {
    if name.starts_with("bot-") || owner(home, ws, name).is_some() {
        bail!("Names starting with bot- are kept for bots.");
    }
    Ok(())
}

/// Names no other bot may take for a new session, besides those already used.
pub fn reserved(ws: &str, slug: &str, all: &[String]) -> Vec<String> {
    all.iter().filter(|o| *o != slug).flat_map(|o| bases(ws, o)).collect()
}

/// A folder the user excludes: absolute, real (symlinks resolved), no characters that mean something inside a
/// permission rule, and not so wide (/, the home folder) that nothing is left. (Allowed folders: sessions::checked.)
pub fn check_dir(p: &str, home: &Path) -> Result<String> {
    let real = crate::workspace::clean_path(p).canonicalize().map_err(|_| anyhow::anyhow!("No folder at {p}."))?;
    let s = real.to_string_lossy().into_owned();
    if !real.is_dir() {
        bail!("{s} is not a folder.");
    }
    if s.chars().any(|c| "()*?[]{}!,\\\"'`$".contains(c) || c.is_control()) {
        bail!("{s} has a character Claude Code's folder rules cannot hold. Rename the folder or pick its parent.");
    }
    let home = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
    if real.components().count() < 3 || home.starts_with(&real) {
        bail!("{s} is too wide. Pick a folder inside it.");
    }
    Ok(s)
}

/// Copy a picked file into the bot's attachments/ under a plain, unused name. Returns the new path.
pub fn attach(home: &Path, slug: &str, src: &Path) -> Result<PathBuf> {
    read(home, slug)?;
    let src = src.canonicalize()?;
    let m = fs::metadata(&src)?;
    if !m.is_file() {
        bail!("{} is not a file. Attach files one by one.", src.display());
    }
    if m.len() > 100 * 1024 * 1024 {
        bail!("{} is over 100 MB.", src.display());
    }
    let (p, mut out) = new_attachment(home, slug, &src.file_name().unwrap_or_default().to_string_lossy())?;
    std::io::copy(&mut fs::File::open(&src)?, &mut out)?;
    Ok(p)
}

/// A pasted file (an image from the clipboard): its bytes into the bot's attachments/. Returns the new path.
pub fn attach_bytes(home: &Path, slug: &str, name: &str, bytes: &[u8]) -> Result<PathBuf> {
    read(home, slug)?;
    if bytes.len() > 20 * 1024 * 1024 {
        bail!("{name} is over 20 MB.");
    }
    let (p, mut out) = new_attachment(home, slug, name)?;
    std::io::Write::write_all(&mut out, bytes)?;
    Ok(p)
}

/// A new, empty file in the bot's attachments/ under a plain, unused name made from `raw`.
fn new_attachment(home: &Path, slug: &str, raw: &str) -> Result<(PathBuf, fs::File)> {
    let d = dir(home, slug).join("attachments");
    fs::create_dir_all(&d)?;
    let name: String = raw.chars().map(|c| if c.is_alphanumeric() || "._- ".contains(c) { c } else { '-' }).collect::<String>().trim_start_matches('.').to_owned();
    let name = if name.trim().is_empty() { "file".to_owned() } else { name };
    let (stem, ext) = match name.rsplit_once('.') { Some((s, x)) => (s.to_owned(), format!(".{x}")), None => (name.clone(), String::new()) };
    for i in 1.. {
        let p = d.join(if i == 1 { name.clone() } else { format!("{stem}-{i}{ext}") });
        // create_new: never writes over an earlier attachment, nor through a planted symlink.
        match fs::OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(out) => return Ok((p, out)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    unreachable!()
}

/// A file in the bot's attachments/ by its plain name.
pub fn attachment(home: &Path, slug: &str, name: &str) -> Result<PathBuf> {
    valid_slug(slug)?;
    let d = dir(home, slug).join("attachments").canonicalize()?;
    let p = d.join(name);
    if name.is_empty() || name.contains('/') || name.starts_with('.') || p.canonicalize()?.parent() != Some(d.as_path()) {
        bail!("{name} is not one of this bot's attachments.");
    }
    Ok(p)
}

pub fn uuid() -> String {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("OS random source");
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

pub fn valid_uuid(s: &str) -> bool {
    s.len() == 36 && s.chars().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() })
}

// ---- defaults for new bots, house rules (H7) ----

/// What New bot starts with, and house rules every bot is told. bots/defaults.json.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Defaults {
    pub model: String,
    pub effort: String,
    pub mode: String,
    pub notify: String,
    pub when_busy: String,
    /// Told to every bot at the start of each chat.
    pub rules: String,
}

impl Defaults {
    fn path(home: &Path) -> PathBuf {
        home.join("bots/defaults.json")
    }
    pub fn load(home: &Path) -> Defaults {
        Self::saved(home).unwrap_or_default()
    }
    /// None until you saved defaults once: New bot then keeps its own starting values.
    pub fn saved(home: &Path) -> Option<Defaults> {
        fs::read(Self::path(home)).ok().and_then(|b| serde_json::from_slice(&b).ok())
    }
    /// The caller checks model, effort and mode against the same lists as a bot's own (bots.rs check_settings).
    pub fn save(&self, home: &Path) -> Result<()> {
        if self.rules.len() > 4000 {
            bail!("Keep house rules under 4,000 characters.");
        }
        if !["", "needs", "none"].contains(&self.notify.as_str()) || !["", "interrupt"].contains(&self.when_busy.as_str()) {
            bail!("Unknown setting.");
        }
        write_private(&Self::path(home), &serde_json::to_vec_pretty(self)?)
    }
    pub fn rules_note(home: &Path) -> String {
        let r = Self::load(home).rules;
        if r.trim().is_empty() { String::new() } else { format!("\nHouse rules from the user, for every bot:\n{}\n", r.trim()) }
    }
}

// ---- past conversations (H7) ----

/// A past Claude Code conversation of this bot's repo, copied into <bot>/imported/<id>.jsonl so it reads as a chat
/// (read only). `src` must be a transcript (uuid.jsonl) in `projects` (Claude Code's folder for the repo).
pub fn import_past(home: &Path, slug: &str, projects: &Path, id: &str) -> Result<PathBuf> {
    read(home, slug)?;
    if !valid_uuid(id) {
        bail!("No such conversation.");
    }
    let src = projects.join(format!("{id}.jsonl"));
    let m = fs::symlink_metadata(&src).map_err(|_| anyhow::anyhow!("That conversation is gone."))?;
    if !m.is_file() {
        bail!("No such conversation.");
    }
    if m.len() > 50 * 1024 * 1024 {
        bail!("That conversation is over 50 MB, too big to read here.");
    }
    let to = dir(home, slug).join("imported").join(format!("{id}.jsonl"));
    write_private(&to, &fs::read(&src)?)?;
    Ok(to)
}

/// Conversations imported for this bot: (id, path).
pub fn imported(home: &Path, slug: &str) -> Vec<(String, PathBuf)> {
    fs::read_dir(dir(home, slug).join("imported")).into_iter().flatten().flatten().filter_map(|e| {
        let id = e.file_name().into_string().ok()?.strip_suffix(".jsonl")?.to_owned();
        valid_uuid(&id).then(|| (id, e.path()))
    }).collect()
}

// ---- export, import (H5) ----

pub const PACK_FORMAT: &str = "rinne-bot/1";

/// One file that carries a bot to another Mac or a friend: who it is, its instructions and memories, the tables you
/// chose, its routines and taught skills. Never chats, attachments, secrets or this Mac's folders.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Pack {
    pub format: String,
    pub bot: Bot,
    pub memory: String,
    pub tables: Vec<crate::tables::Table>,
    pub routines: Vec<crate::schedule::Schedule>,
    /// (name, SKILL text)
    pub skills: Vec<(String, String)>,
}

pub fn export(home: &Path, slug: &str, tables: &[String]) -> Result<Pack> {
    let mut bot = read(home, slug)?;
    (bot.add_dirs, bot.deny_dirs, bot.pinned) = (vec![], vec![], false); // this Mac's folders
    let mut ts = vec![];
    for id in tables {
        let mut t = crate::tables::read(home, slug, id)?;
        t.free.clear();
        ts.push(t);
    }
    let routines = crate::schedule::Store::new(home).load()?.into_iter().map(|r| r.s)
        .filter(|s| matches!(&s.target, crate::schedule::Target::Bot { slug: b, .. } if b == slug))
        .map(|s| crate::schedule::Schedule { id: String::new(), on: false, ..s }).collect();
    Ok(Pack { format: PACK_FORMAT.into(), memory: fs::read_to_string(dir(home, slug).join("memory.md")).unwrap_or_default(), bot, tables: ts, routines, skills: taught(home, slug) })
}

/// Read a pack and set its permissions to the safest: plan first (reads, then asks before it changes anything), no
/// shell or web, no extra folders, nothing changes a table without asking, routines off.
pub fn open_pack(bytes: &[u8]) -> Result<Pack> {
    if bytes.len() > 20 * 1024 * 1024 {
        bail!("That file is over 20 MB, too big for a bot.");
    }
    let mut p: Pack = serde_json::from_slice(bytes).map_err(|_| anyhow::anyhow!("That file is not a Rinne bot."))?;
    if p.format != PACK_FORMAT {
        bail!("That file is not a Rinne bot (or comes from a newer Rinne).");
    }
    let b = &mut p.bot;
    (b.mode, b.tools, b.add_dirs, b.deny_dirs, b.when_busy, b.plan_first, b.pinned, b.slug, b.repo) = ("plan".into(), vec![], vec![], vec![], String::new(), true, false, String::new(), String::new());
    for t in &mut p.tables {
        t.free.clear();
        t.check()?;
    }
    for s in &mut p.routines {
        (s.id, s.on) = (String::new(), false);
    }
    p.skills.retain(|(n, t)| valid_taught(n) && t.len() < 100_000);
    Ok(p)
}

/// A new bot from an opened pack, named `name`, working on `repo`. Returns its slug. Its routines are left to the
/// caller (they go through the schedules' own checks), pointed at this slug.
pub fn import(home: &Path, p: &Pack, name: &str, repo: &str) -> Result<String> {
    let mut b = p.bot.clone();
    (b.name, b.repo) = (name.trim().into(), repo.into());
    let slug = save(home, &b, Some(&p.memory), true)?;
    for t in &p.tables {
        crate::tables::create(home, &slug, &mut t.clone())?;
    }
    for (n, text) in &p.skills {
        teach(home, &slug, n, text)?;
    }
    Ok(slug)
}

// ---- taught skills (H6) ----

pub fn valid_taught(n: &str) -> bool {
    !n.is_empty() && n.len() <= 60 && !n.starts_with('-') && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn taught_dir(home: &Path, slug: &str) -> PathBuf {
    dir(home, slug).join("skills")
}

/// Skills taught to this bot from its chats: (name, text), from <bot>/skills/<name>.md.
pub fn taught(home: &Path, slug: &str) -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = fs::read_dir(taught_dir(home, slug)).into_iter().flatten().flatten().filter_map(|e| {
        let n = e.file_name().into_string().ok()?.strip_suffix(".md")?.to_owned();
        valid_taught(&n).then(|| Some((n, fs::read_to_string(e.path()).ok()?)))?
    }).collect();
    v.sort();
    v
}

pub fn taught_path(home: &Path, slug: &str, name: &str) -> Result<PathBuf> {
    valid_slug(slug)?;
    if !valid_taught(name) {
        bail!("Skill names use a-z, 0-9 and dashes.");
    }
    Ok(taught_dir(home, slug).join(format!("{name}.md")))
}

pub fn teach(home: &Path, slug: &str, name: &str, text: &str) -> Result<PathBuf> {
    read(home, slug)?;
    if text.trim().is_empty() || text.len() > 100_000 {
        bail!("A skill is 1 to 100,000 characters.");
    }
    let p = taught_path(home, slug, name)?;
    write_private(&p, text.as_bytes())?;
    Ok(p)
}

/// The lines a bot's system prompt gets about what it was taught: read the file when a task matches.
pub fn taught_note(home: &Path, slug: &str) -> String {
    let lines: Vec<String> = taught(home, slug).into_iter().map(|(n, text)| {
        let about = text.lines().find_map(|l| l.strip_prefix("description:")).map(|d| d.trim().to_owned()).unwrap_or_else(|| text.lines().find(|l| !l.trim().is_empty() && !l.starts_with("---")).unwrap_or("").trim_start_matches('#').trim().to_owned());
        format!("- {n}: {about} (read {} when a task matches)", taught_dir(home, slug).join(format!("{n}.md")).display())
    }).collect();
    if lines.is_empty() { String::new() } else { format!("\nSkills you were taught (follow them when a task matches):\n{}\n", lines.join("\n")) }
}

// ---- skills ----

/// Installed Claude Code skills as (name, where): yours, the repo's, and those of installed plugins.
pub fn skills(user_home: &Path, repo: &Path) -> Vec<(String, String)> {
    let in_dir = |d: PathBuf| -> Vec<String> {
        fs::read_dir(d).into_iter().flatten().flatten().filter(|e| e.path().join("SKILL.md").is_file()).map(|e| e.file_name().to_string_lossy().into_owned()).collect()
    };
    let mut out: Vec<(String, String)> = vec![];
    out.extend(in_dir(user_home.join(".claude/skills")).into_iter().map(|n| (n, "Yours".to_string())));
    out.extend(in_dir(repo.join(".claude/skills")).into_iter().map(|n| (n, "This repo".to_string())));
    let plugins: serde_json::Value = fs::read(user_home.join(".claude/plugins/installed_plugins.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    for (key, installs) in plugins["plugins"].as_object().into_iter().flatten() {
        let plugin = key.split('@').next().unwrap_or(key);
        for p in installs.as_array().into_iter().flatten().filter_map(|i| i["installPath"].as_str()) {
            out.extend(in_dir(Path::new(p).join("skills")).into_iter().map(|n| (format!("{plugin}:{n}"), format!("Plugin {plugin}"))));
        }
    }
    out.retain(|(n, _)| valid_skill(n));
    out.sort();
    out.dedup_by(|a, b| a.0 == b.0);
    out
}

pub fn valid_skill(n: &str) -> bool {
    !n.is_empty() && n.len() <= 100 && n.chars().all(|c| c.is_ascii_alphanumeric() || "-_:.".contains(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bots_session_is_its_own_and_its_names_are_kept() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path().join("Rinne");
        for slug in ["helper", "a-very-long-bot-name-that-is-cut"] {
            let name = slug.replace('-', " ");
            let b = Bot { name, role: "Helps".into(), job: "Help".into(), repo: t.path().to_string_lossy().into_owned(), slug: slug.into(), ..Default::default() };
            save(&home, &b, None, true).unwrap();
        }
        let long = list(&home).into_iter().find(|b| b.slug != "helper").unwrap();
        let cut = session_base("sixteen-chars-ab", &long.slug);
        for (ws, n, who) in [("lantern", "bot-helper", "helper"), ("lantern", "bot-helper-2", "helper"), ("sixteen-chars-ab", cut.as_str(), long.name.as_str())] {
            assert_eq!(refuse_bot_session(&home, ws, n).unwrap_err().to_string(), format!("This is {who}'s session. Start it on the Bots page, so its own limits apply."));
            assert!(check_session_name(&home, ws, n).is_err(), "{n}");
        }
        // Yours that only look like a bot's go on working; new ones can't be named so.
        for n in ["bot-other", "bot-helper-x", "bot-"] {
            assert!(refuse_bot_session(&home, "lantern", n).is_ok(), "{n}");
            assert_eq!(check_session_name(&home, "lantern", n).unwrap_err().to_string(), "Names starting with bot- are kept for bots.");
        }
        for n in ["fix", "bottle", "run-bot-1", "helper", "my-bot-helper", "b-side"] {
            assert!(refuse_bot_session(&home, "lantern", n).is_ok() && check_session_name(&home, "lantern", n).is_ok(), "{n}");
        }
    }

    #[test]
    fn bot_md_roundtrips_and_memory_is_kept() {
        let t = tempfile::tempdir().unwrap();
        let b = Bot { name: "Triage bot".into(), role: "Sorts new issues".into(), colour: "gold".into(), repo: "/r/lantern".into(), model: "sonnet".into(), tools: vec!["shell".into()], job: "When I ask, read new issues.
Suggest labels.".into(), effort: "high".into(), pinned: true, ..Bot::default() };
        let slug = save(t.path(), &b, Some("Labels: bug, docs
"), true).unwrap();
        assert_eq!(slug, "triage-bot");
        let back = read(t.path(), &slug).unwrap();
        assert_eq!(back.name, "Triage bot");
        assert_eq!(back.job, b.job);
        assert_eq!(back.tools, ["shell"]);
        assert_eq!((back.effort.as_str(), back.pinned), ("high", true));
        assert_eq!(std::fs::read_to_string(t.path().join("bots/triage-bot/memory.md")).unwrap(), "Labels: bug, docs
");
        assert!(save(t.path(), &b, None, true).is_err(), "create refuses an existing name");
        let mut b2 = back.clone();
        b2.role = "Changed".into();
        save(t.path(), &b2, None, false).unwrap();
        assert_eq!(read(t.path(), "triage-bot").unwrap().role, "Changed");
        assert_eq!(std::fs::read_to_string(t.path().join("bots/triage-bot/memory.md")).unwrap(), "Labels: bug, docs
", "update keeps memory");
        assert_eq!(list(t.path()).len(), 1);
    }

    #[test]
    fn a_bot_file_from_an_older_rinne_loads_and_is_written_back_the_same() {
        let t = tempfile::tempdir().unwrap();
        let d = dir(t.path(), "triage-bot");
        fs::create_dir_all(&d).unwrap();
        let old = "---\nname: Triage bot\nrole: Sorts new issues\ncolour: gold\nrepo: /r/lantern\nmodel: sonnet\neffort: high\npinned: false\ntools: shell, web\n---\nRead new issues.\n";
        fs::write(d.join("bot.md"), old).unwrap();
        fs::write(d.join("memory.md"), "x\n").unwrap();
        let b = read(t.path(), "triage-bot").unwrap();
        assert_eq!((b.tools.len(), b.mode.as_str(), b.when_busy.as_str(), b.plan_first), (2, "", "", false));
        save(t.path(), &b, None, false).unwrap();
        assert_eq!(fs::read_to_string(d.join("bot.md")).unwrap(), old);
    }

    #[test]
    fn new_settings_roundtrip() {
        let t = tempfile::tempdir().unwrap();
        let b = Bot { name: "A".into(), repo: "/r".into(), job: "j".into(), face: "3".into(), backup_model: "haiku".into(), mode: "plan".into(), add_dirs: vec!["/x/a, b".into()], deny_dirs: vec!["/y".into()], skills_off: vec!["p:q".into()], when_busy: "interrupt".into(), plan_first: true, notify: "needs".into(), ..Bot::default() };
        let slug = save(t.path(), &b, None, true).unwrap();
        let r = read(t.path(), &slug).unwrap();
        assert_eq!((r.face, r.backup_model, r.mode, r.add_dirs, r.deny_dirs), ("3".into(), "haiku".into(), "plan".into(), vec!["/x/a, b".to_string()], vec!["/y".to_string()]));
        assert_eq!((r.skills_off, r.when_busy, r.plan_first, r.notify), (vec!["p:q".to_string()], "interrupt".into(), true, "needs".into()));
    }

    #[test]
    fn missing_fields_are_named_and_slugs_stay_inside_bots() {
        let t = tempfile::tempdir().unwrap();
        let e = save(t.path(), &Bot { model: "sonnet".into(), ..Bot::default() }, None, true).unwrap_err().to_string();
        assert!(e.contains("Name") && e.contains("What should it do") && e.contains("Repo"), "{e}");
        for bad in ["", "..", "../x", "a/b", ".x"] {
            assert!(read(t.path(), bad).is_err(), "{bad}");
        }
        let b = Bot { slug: "../evil".into(), name: "A".into(), repo: "/r".into(), job: "j".into(), ..Bot::default() };
        assert!(save(t.path(), &b, None, false).is_err());
    }

    #[test]
    fn duplicate_keeps_brief_and_memory_under_a_new_name() {
        let t = tempfile::tempdir().unwrap();
        let b = Bot { name: "A".into(), repo: "/r".into(), job: "j".into(), pinned: true, ..Bot::default() };
        save(t.path(), &b, Some("- m\n"), true).unwrap();
        assert_eq!(duplicate(t.path(), "a").unwrap(), "a-copy");
        assert_eq!(duplicate(t.path(), "a").unwrap(), "a-copy-b");
        let c = read(t.path(), "a-copy").unwrap();
        assert_eq!((c.name.as_str(), c.job.as_str(), c.pinned), ("A copy", "j", false));
        assert_eq!(fs::read_to_string(dir(t.path(), "a-copy").join("memory.md")).unwrap(), "- m\n");
    }

    #[test]
    fn folders_create_rename_remove() {
        let mut r = Roster::default();
        r.folder("", "Work").unwrap();
        assert!(r.folder("", "Work").is_err() && r.folder("", " ").is_err());
        r.bots.insert("a".into(), Entry { folder: "Work".into(), ..Entry::default() });
        r.folder("Work", "Docs").unwrap();
        assert_eq!((r.folders.clone(), r.bots["a"].folder.as_str()), (vec!["Docs".to_string()], "Docs"));
        r.folder("Docs", "").unwrap();
        assert_eq!((r.folders.len(), r.bots["a"].folder.as_str()), (0, ""));
        let t = tempfile::tempdir().unwrap();
        r.bots.get_mut("a").unwrap().unread = true;
        r.save(t.path()).unwrap();
        assert!(Roster::load(t.path()).bots["a"].unread, "unread marks survive a restart");
    }

    #[test]
    fn memories_split_edit_and_refuse_a_stale_edit() {
        let t = "# Notes\n\n- one\n  more\nplain line\n- two\n";
        assert_eq!(memories(t), ["- one\n  more", "plain line", "- two"]);
        assert_eq!(memory_set(t, Some("- one\n  more"), Some("uno")).unwrap(), "# Notes\n\n- uno\nplain line\n- two\n");
        assert_eq!(memory_set(t, Some("- two"), None).unwrap(), "# Notes\n\n- one\n  more\nplain line\n");
        assert_eq!(memory_set("x", None, Some("y")).unwrap(), "x\n- y\n");
        assert_eq!(memory_set("- a\n", Some("- a"), None).unwrap(), "");
        assert!(memory_set(t, Some("- gone"), Some("z")).is_err());
        assert!(memory_set(t, None, Some("  ")).is_err());
    }

    #[test]
    fn session_names_fit_hc() {
        assert_eq!(session_base("lantern", "triage-bot"), "bot-triage-bot");
        for ws in ["w", "lantern", "a-rather-long-repo"] {
            for slug in ["x", "a-bot-with-quite-a-long-name-to-fit-in-a", "a-bot-with-quite-a-long-name-to-fit-in-b"] {
                let n = format!("{ws}--{}-99", session_base(ws, slug));
                assert!(n.len() <= 32, "{n}");
            }
        }
        assert_ne!(session_base("lantern", "a-bot-with-quite-a-long-name-to-fit-in-a"), session_base("lantern", "a-bot-with-quite-a-long-name-to-fit-in-b"));
    }

    #[test]
    fn a_bot_never_takes_another_bots_session() {
        let all: Vec<String> = ["triage", "triage-2"].iter().map(|s| s.to_string()).collect();
        assert!(owns("lantern", "triage", &all, "bot-triage"));
        assert!(owns("lantern", "triage", &all, "bot-triage-3"));
        assert!(!owns("lantern", "triage", &all, "bot-triage-2"), "that is bot triage-2");
        assert!(owns("lantern", "triage-2", &all, "bot-triage-2"));
        assert!(!owns("lantern", "triage", &all, "bot-triage-x"));
        assert!(reserved("lantern", "triage", &all).contains(&"bot-triage-2".to_string()));
        let long = "a-bot-with-quite-a-long-name-to-fit-in-a";
        assert!(owns("lantern", long, &[], &format!("bot-{long}").chars().take(36).collect::<String>()), "a session named by an older Rinne");
        assert!(owns("lantern", long, &[], &session_base("lantern", long)));
    }

    #[test]
    fn a_waiting_message_of_an_older_file_loads_and_a_schedules_is_kept() {
        let c: ChatStore = serde_json::from_str(r#"{"queue":[{"id":"1","text":"hi"}]}"#).unwrap();
        assert_eq!((c.queue[0].schedule.as_str(), c.queue[0].separate), ("", false));
        assert!(!serde_json::to_string(&c).unwrap().contains("schedule"));
        let t = tempfile::tempdir().unwrap();
        save(t.path(), &Bot { name: "A".into(), repo: "/r".into(), job: "j".into(), ..Bot::default() }, None, true).unwrap();
        ChatStore::update(t.path(), "a", |c| c.queue.push(Queued { id: "q".into(), text: "t".into(), schedule: "s1".into(), trigger: "timer".into(), separate: true })).unwrap();
        let q = ChatStore::load(t.path(), "a").queue.remove(0);
        assert_eq!((q.schedule.as_str(), q.separate), ("s1", true), "a prompt that waits survives a restart of Rinne");
    }

    #[test]
    fn folders_for_rules_are_checked() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path().join("home");
        for d in ["home/work", "odd(name)"] { fs::create_dir_all(t.path().join(d)).unwrap(); }
        std::os::unix::fs::symlink(&home, t.path().join("link")).unwrap();
        assert!(check_dir(&home.join("work").to_string_lossy(), &home).is_ok());
        for bad in ["home", "link", "odd(name)", "none"] {
            assert!(check_dir(&t.path().join(bad).to_string_lossy(), &home).is_err(), "{bad}");
        }
        assert!(check_dir("/", &home).is_err());
    }

    #[test]
    fn attachments_are_copied_and_stay_inside_their_folder() {
        let t = tempfile::tempdir().unwrap();
        save(t.path(), &Bot { name: "A".into(), repo: "/r".into(), job: "j".into(), ..Bot::default() }, None, true).unwrap();
        let src = t.path().join("my: file.txt");
        fs::write(&src, "hi").unwrap();
        let a = attach(t.path(), "a", &src).unwrap();
        let b = attach(t.path(), "a", &src).unwrap();
        assert_eq!((a.file_name().unwrap().to_str(), b.file_name().unwrap().to_str()), (Some("my- file.txt"), Some("my- file-2.txt")));
        assert!(attach(t.path(), "a", t.path()).is_err(), "folders are refused");
        assert!(attachment(t.path(), "a", "my- file.txt").is_ok());
        std::os::unix::fs::symlink(&src, a.with_file_name("out")).unwrap();
        for bad in ["", "..", "../bot.md", ".x", "out", "none"] { assert!(attachment(t.path(), "a", bad).is_err(), "{bad}"); }
        let pasted = attach_bytes(t.path(), "a", "../../Screen Shot.png", b"png").unwrap();
        assert_eq!(pasted.file_name().unwrap().to_str(), Some("-..-Screen Shot.png"), "a pasted name stays a plain name inside attachments/");
        assert!(attach_bytes(t.path(), "a", "big", &vec![0; 20 * 1024 * 1024 + 1]).is_err());
    }

    #[test]
    fn a_bot_travels_without_secrets_and_arrives_with_the_safest_permissions() {
        let t = tempfile::tempdir().unwrap();
        let h = t.path();
        let b = Bot { name: "Helper".into(), repo: "/r/x".into(), job: "j".into(), tools: vec!["shell".into(), "web".into()], mode: "acceptEdits".into(), add_dirs: vec!["/secret/place".into()], when_busy: "interrupt".into(), ..Bot::default() };
        save(h, &b, Some("- remember me\n"), true).unwrap();
        let mut tb = crate::tables::contacts().remove(0);
        tb.free = vec!["helper".into()];
        crate::tables::create(h, "helper", &mut tb).unwrap();
        teach(h, "helper", "weekly-report", "---\nname: weekly-report\ndescription: How to write the weekly report\n---\nSteps").unwrap();
        crate::schedule::Store::new(h).save(&[]).unwrap();
        let p = export(h, "helper", std::slice::from_ref(&tb.id)).unwrap();
        let text = serde_json::to_string(&p).unwrap();
        assert!(!text.contains("/secret/place") && !text.contains("chat.json"));
        assert!(p.tables[0].free.is_empty() && p.skills.len() == 1);
        let o = open_pack(text.as_bytes()).unwrap();
        assert_eq!((o.bot.mode.as_str(), o.bot.tools.len(), o.bot.plan_first, o.bot.when_busy.as_str(), o.bot.repo.as_str()), ("plan", 0, true, "", ""));
        assert!(import(h, &o, "Helper", "/r/y").is_err(), "a name already taken is refused");
        let s = import(h, &o, "Helper two", "/r/y").unwrap();
        assert_eq!(read(h, &s).unwrap().mode, "plan");
        assert_eq!(fs::read_to_string(dir(h, &s).join("memory.md")).unwrap(), "- remember me\n");
        assert_eq!(crate::tables::list(h, &s).len(), 1);
        assert!(taught_note(h, &s).contains("weekly-report: How to write the weekly report"));
        assert!(open_pack(b"{}").is_err() && open_pack(b"not json").is_err());
        for bad in ["", "../x", "A", "a b", "-x"] { assert!(taught_path(h, &s, bad).is_err(), "{bad}"); }
    }

    #[test]
    fn defaults_and_past_conversations() {
        let t = tempfile::tempdir().unwrap();
        let h = t.path();
        assert_eq!(Defaults::load(h), Defaults::default());
        assert_eq!(Defaults::rules_note(h), "");
        Defaults { model: "opus".into(), rules: "Answer in English.".into(), ..Defaults::default() }.save(h).unwrap();
        assert_eq!(Defaults::load(h).model, "opus");
        assert!(Defaults::rules_note(h).contains("Answer in English."));
        assert!(Defaults { notify: "loud".into(), ..Defaults::default() }.save(h).is_err());
        assert!(Defaults { rules: "x".repeat(4001), ..Defaults::default() }.save(h).is_err());

        save(h, &Bot { name: "A".into(), repo: "/r".into(), job: "j".into(), ..Bot::default() }, None, true).unwrap();
        let projects = h.join("projects");
        fs::create_dir_all(&projects).unwrap();
        let id = uuid();
        fs::write(projects.join(format!("{id}.jsonl")), "{}\n").unwrap();
        std::os::unix::fs::symlink(projects.join(format!("{id}.jsonl")), projects.join("0a1b2c3d-1111-4222-8333-444455556666.jsonl")).unwrap();
        import_past(h, "a", &projects, &id).unwrap();
        assert_eq!(imported(h, "a").len(), 1);
        for bad in ["../x", "0a1b2c3d-1111-4222-8333-444455556666", &uuid()] {
            assert!(import_past(h, "a", &projects, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn uuids_and_skill_names() {
        assert!(valid_uuid(&uuid()) && uuid() != uuid());
        assert!(!valid_uuid("../../../../etc/passwd-aaaaaaaaaaaaaaa"));
        assert!(valid_skill("plug:my-skill") && !valid_skill("a b") && !valid_skill("x),Bash("));
    }
}
