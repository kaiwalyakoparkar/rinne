//! Workspaces and sessions (spec §4). A workspace is one repo; each session works in its own copy (a git worktree
//! on branch rinne/<name>). Registry: <home>/workspaces/<slug>/registry.json, written by Rinne only.
//!   <home>/workspaces/<slug>/sessions/<name>/{copy/, inbox.jsonl, inbox.read, settings.json, mcp.json}
//!   <home>/workspaces/<slug>/{messages.jsonl, escalations.jsonl}

use crate::workflow::git;
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionRec {
    pub name: String,
    pub task: String,
    pub created_ms: u128,
    /// "active" | "merged" | "discarded"
    pub status: String,
    /// Optional area of the repo this session works in, e.g. src/upload/ ("" = no track).
    #[serde(default)]
    pub track: String,
    // Below: newer than the first registries, so each is optional and left out while it has its default.
    /// Shown instead of the task ("" = the task). The branch keeps the name.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub star: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    /// "" | "unread" | "needs": kept until the session is opened.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub mark: String,
    /// When its mark was last cleared by opening it (ms).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub opened_ms: u64,
    /// "" = Claude Code, "shell" = a plain terminal.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub kind: String,
    /// Its git branch, chosen when it was made; "" = rinne/<name>.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub branch: String,
}

impl SessionRec {
    pub fn branch(&self) -> String {
        if self.branch.is_empty() { format!("rinne/{}", self.name) } else { self.branch.clone() }
    }
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

/// A branch name you typed: what `git check-ref-format` takes for a branch, and nothing git would read as an option,
/// a revision or HEAD. It goes to git as one argument, never through a shell.
pub fn check_branch(b: &str) -> Result<()> {
    let bad = || anyhow::anyhow!("{b:?} can't be a branch name. Use letters, digits and - _ . /, like fix/upload-crash.");
    if b.is_empty() || b.len() > 200 || b.starts_with('-') || b.contains("@{") || b == "HEAD" || b == "@" || b.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(bad());
    }
    let ok = std::process::Command::new("git").args(["check-ref-format", &format!("refs/heads/{b}")]).stdin(std::process::Stdio::null()).output()
        .context("running git")?.status.success();
    if !ok {
        return Err(bad());
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Registry {
    pub repo: PathBuf,
    pub base: String,
    pub sessions: Vec<SessionRec>,
}

pub struct Session {
    pub name: String,
    pub copy: PathBuf,
    pub dir: PathBuf,
}

#[derive(Debug)]
pub enum MergeResult {
    Merged { commits: usize },
    NothingToMerge,
    Conflict(Vec<String>),
}

#[derive(Debug, Clone)]
pub struct Workspace {
    pub slug: String,
    pub dir: PathBuf,
    pub repo: PathBuf,
    pub base: String,
}

/// Messages between the same two sessions before the thread goes to the user's Inbox (5 back-and-forths).
const THREAD_LIMIT: usize = 10;

/// One registry change at a time: every change reads the file, edits it and writes it back.
static REGISTRY: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The terminal engine takes names of 1-32 characters from a-z 0-9 - _ for `<project>--<session>`.
pub const TERMINAL_LIMIT: usize = 32;

/// Why `<slug>--<name>` can't be a terminal, in plain words.
pub fn check_terminal(slug: &str, name: &str) -> Result<()> {
    if !slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_') {
        bail!("The project name {slug} has characters the terminal engine does not take. Remove the project from Rinne and add it again; your repo is not touched.");
    }
    let room = TERMINAL_LIMIT.saturating_sub(slug.len() + 2);
    if name.len() > room {
        bail!("The name {name} is too long in {slug}: use at most {room} characters.");
    }
    Ok(())
}

/// A project's short name from its folder's: what the terminal engine takes, with room left for session names.
fn slug_of(folder: &str) -> String {
    let mut s = String::new();
    for c in folder.to_lowercase().chars() {
        let c = if c.is_ascii_alphanumeric() || c == '_' { c } else { '-' };
        if !(c == '-' && (s.is_empty() || s.ends_with('-'))) {
            s.push(c);
        }
    }
    s.truncate(16);
    let s = s.trim_end_matches('-');
    if s.is_empty() { "repo".into() } else { s.into() }
}

fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis()
}

/// A path as people type or paste it: trims spaces and newlines, drops surrounding quotes, expands `~`, undoes
/// shell escapes (`a\ b`) and accepts `file://` URLs from Finder.
pub fn clean_path(input: &str) -> PathBuf {
    let mut s = input.trim().to_owned();
    for q in ['\'', '"'] {
        if s.len() >= 2 && s.starts_with(q) && s.ends_with(q) {
            s = s[1..s.len() - 1].to_owned();
        }
    }
    if let Some(rest) = s.strip_prefix("file://") {
        let mut out = Vec::new();
        let b = rest.as_bytes();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'%' && i + 2 < b.len() {
                if let Ok(v) = u8::from_str_radix(&rest[i + 1..i + 3], 16) { out.push(v); i += 3; continue; }
            }
            out.push(b[i]);
            i += 1;
        }
        s = String::from_utf8_lossy(&out).into_owned();
    }
    s = s.replace("\\ ", " ");
    if s == "~" || s.starts_with("~/") {
        if let Some(h) = std::env::var_os("HOME") {
            s = format!("{}{}", h.to_string_lossy(), &s[1..]);
        }
    }
    PathBuf::from(s)
}

/// Turn a plain folder into a git repo with one first commit of what is there, on branch main. Refuses a folder
/// that is already inside a repo. Only ever called on the user's click.
pub fn init_repo(dir: &Path) -> Result<()> {
    let dir = dir.canonicalize().with_context(|| format!("No folder at {}", dir.display()))?;
    if git(&dir, &["rev-parse", "--show-toplevel"]).is_ok() {
        bail!("{} is already in a git repository", dir.display());
    }
    git(&dir, &["init", "-q", "-b", "main"])?;
    git(&dir, &["add", "-A"])?;
    git(&dir, &["-c", "user.name=Rinne", "-c", "user.email=rinne@localhost", "commit", "-q", "--allow-empty", "-m", "Start (set up by Rinne)"])?;
    Ok(())
}

pub fn valid_name(name: &str) -> Result<()> {
    if name.is_empty() || name.len() > 40 || !name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') || name.starts_with('-') {
        bail!("Session names use lowercase letters, digits and dashes, like upload-bug.");
    }
    // "you" is the user in messages between sessions: a session by that name could speak for them.
    if name == "you" {
        bail!("\"you\" is how sessions see you, so a session can't have that name.");
    }
    Ok(())
}

impl Workspace {
    pub fn open_or_create(home: &Path, repo: &Path) -> Result<Workspace> {
        let repo = repo.canonicalize().with_context(|| format!("No folder at {}", repo.display()))?;
        let top = PathBuf::from(git(&repo, &["rev-parse", "--show-toplevel"]).map_err(|_| anyhow::anyhow!("{} is not a git repository. Pick the folder that has your project's .git in it.", repo.display()))?.trim());
        let base = git(&top, &["symbolic-ref", "--short", "HEAD"])
            .map_err(|_| anyhow::anyhow!("{} has no branch checked out (detached HEAD). Check out a branch, like main, and try again.", top.display()))?
            .trim()
            .to_owned();
        if git(&top, &["rev-parse", "--verify", "-q", "HEAD"]).is_err() {
            bail!("{} has no commits yet. Make a first commit, then add it.", top.display());
        }
        // By repo first: projects added by an older Rinne keep their name.
        if let Some(ws) = Self::list(home).into_iter().find(|w| w.repo == top) {
            return Ok(ws);
        }
        let name = slug_of(&top.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
        for i in 1.. {
            let slug = if i == 1 { name.clone() } else { format!("{name}-{i}") };
            let dir = home.join("workspaces").join(&slug);
            match Self::read_registry(&dir) {
                Ok(r) if r.repo == top => return Ok(Workspace { slug, dir, repo: top, base: r.base }),
                Ok(_) => continue,
                Err(_) => {
                    fs::create_dir_all(dir.join("sessions"))?;
                    let ws = Workspace { slug, dir, repo: top.clone(), base: base.clone() };
                    ws.write_registry(&Registry { repo: top, base, sessions: vec![] })?;
                    return Ok(ws);
                }
            }
        }
        unreachable!()
    }

    pub fn list(home: &Path) -> Vec<Workspace> {
        let mut out: Vec<Workspace> = fs::read_dir(home.join("workspaces"))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let r = Self::read_registry(&e.path()).ok()?;
                Some(Workspace { slug: e.file_name().to_string_lossy().into_owned(), dir: e.path(), repo: r.repo, base: r.base })
            })
            .collect();
        out.sort_by(|a, b| a.slug.cmp(&b.slug));
        out
    }

    pub fn open(home: &Path, slug: &str) -> Result<Workspace> {
        let dir = home.join("workspaces").join(slug);
        let r = Self::read_registry(&dir).with_context(|| format!("no workspace {slug}"))?;
        Ok(Workspace { slug: slug.into(), dir, repo: r.repo, base: r.base })
    }

    fn read_registry(dir: &Path) -> Result<Registry> {
        Ok(serde_json::from_slice(&fs::read(dir.join("registry.json"))?)?)
    }

    pub fn registry(&self) -> Result<Registry> {
        Self::read_registry(&self.dir)
    }

    fn write_registry(&self, r: &Registry) -> Result<()> {
        let tmp = self.dir.join("registry.json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(r)?)?;
        fs::rename(tmp, self.dir.join("registry.json"))?;
        Ok(())
    }

    /// Change one session's record.
    pub fn edit(&self, name: &str, f: impl FnOnce(&mut SessionRec)) -> Result<()> {
        let _one = REGISTRY.lock().unwrap_or_else(|p| p.into_inner());
        let mut reg = self.registry()?;
        f(reg.sessions.iter_mut().find(|s| s.name == name).ok_or_else(|| anyhow::anyhow!("No session named {name}."))?);
        self.write_registry(&reg)
    }

    pub fn record(&self, name: &str) -> Result<SessionRec> {
        self.registry()?.sessions.into_iter().find(|s| s.name == name).ok_or_else(|| anyhow::anyhow!("No session named {name}."))
    }

    pub fn session(&self, name: &str) -> Session {
        let dir = self.dir.join("sessions").join(name);
        Session { name: name.into(), copy: dir.join("copy"), dir }
    }

    pub fn active(&self) -> Result<Vec<SessionRec>> {
        Ok(self.registry()?.sessions.into_iter().filter(|s| s.status == "active").collect())
    }

    pub fn new_session(&self, name: &str, task: &str) -> Result<Session> {
        self.session_from(name, task, &self.base, "")
    }

    /// `branch`: "" = rinne/<name>.
    pub fn new_session_on(&self, name: &str, task: &str, branch: &str) -> Result<Session> {
        self.session_from(name, task, &self.base, branch)
    }

    fn session_from(&self, name: &str, task: &str, start: &str, branch: &str) -> Result<Session> {
        valid_name(name)?;
        if !branch.is_empty() {
            check_branch(branch)?;
        }
        let _one = REGISTRY.lock().unwrap_or_else(|p| p.into_inner());
        let mut reg = self.registry()?;
        self.free_name(&mut reg, name)?;
        if reg.sessions.iter().any(|s| s.name == name) {
            bail!("A session named {name} already exists in this workspace.");
        }
        let rec = SessionRec { name: name.into(), task: task.into(), created_ms: now_ms(), status: "active".into(), track: String::new(), title: String::new(), star: false, archived: false, mark: String::new(), opened_ms: 0, kind: String::new(), branch: branch.into() };
        let b = rec.branch();
        if git(&self.repo, &["rev-parse", "--verify", "-q", &format!("refs/heads/{b}")]).is_ok() {
            bail!("The repo already has a branch named {b}. Choose another name.");
        }
        let s = self.session(name);
        fs::create_dir_all(&s.dir)?;
        git(&self.repo, &["worktree", "add", "-q", "-b", &b, &s.copy.to_string_lossy(), start])?;
        reg.sessions.push(rec);
        self.write_registry(&reg)?;
        Ok(s)
    }

    /// A discarded session gives up its name to a new one: it becomes `<name>-1` (or the next free number), with its
    /// folder and Claude Code's transcripts, so Search still finds its conversations and the new session starts clean.
    /// Messages and activity written before keep the old name.
    fn free_name(&self, reg: &mut Registry, name: &str) -> Result<()> {
        let Some(i) = reg.sessions.iter().position(|s| s.name == name && s.status == "discarded") else { return Ok(()) };
        // Claude Code files transcripts under the real path; the copy is gone, so resolve the part that exists.
        let root = self.dir.canonicalize().unwrap_or_else(|_| self.dir.clone()).join("sessions");
        let user = std::env::var_os("HOME").map(PathBuf::from);
        let talks = |n: &str| user.as_deref().map(|h| crate::draft::project_dir(h, &root.join(n).join("copy")));
        let new = (1..).map(|n| format!("{name}-{n}"))
            .find(|n| !reg.sessions.iter().any(|s| &s.name == n) && !root.join(n).exists() && !talks(n).is_some_and(|t| t.exists()))
            .expect("a free name");
        if let (Some(from), Some(to)) = (talks(name), talks(&new)) {
            if from.exists() {
                fs::rename(from, to)?;
            }
        }
        if root.join(name).exists() {
            fs::rename(root.join(name), root.join(&new))?;
        }
        reg.sessions[i].name = new;
        self.write_registry(reg)
    }

    /// A new session that starts where `from` is now: its commits, and its uncommitted work still uncommitted.
    pub fn fork_session(&self, from: &str, name: &str) -> Result<Session> {
        let rec = self.record(from)?;
        let src = self.session(from);
        if !src.copy.exists() {
            bail!("{from} has no own copy any more.");
        }
        // Snapshot the work through an index of our own, so the source's files, index and branch stay as they are.
        let index = src.dir.join(format!("fork-{}.index", now_ms()));
        let snapshot = (|| -> Result<String> {
            let with = |args: &[&str]| -> Result<String> {
                let o = std::process::Command::new("git").arg("-C").arg(&src.copy).env("GIT_INDEX_FILE", &index)
                    .args(["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Rinne", "-c", "user.email=rinne@localhost"]).args(args).output()?;
                if !o.status.success() {
                    bail!("git {}: {}", args[0], String::from_utf8_lossy(&o.stderr).trim());
                }
                Ok(String::from_utf8_lossy(&o.stdout).trim().to_owned())
            };
            with(&["read-tree", "HEAD"])?;
            with(&["add", "-A"])?;
            let tree = with(&["write-tree"])?;
            with(&["commit-tree", &tree, "-p", "HEAD", "-m", &format!("Work from session {from}")])
        })();
        let _ = fs::remove_file(&index);
        let s = self.session_from(name, &rec.task, &snapshot?, "")?;
        gitc(&s.copy, &["reset", "-q", "HEAD^"])?;
        self.edit(name, |r| (r.track, r.title) = (rec.track, rec.title))?;
        Ok(s)
    }

    pub fn set_track(&self, name: &str, track: &str) -> Result<()> {
        self.edit(name, |s| s.track = track.trim().into())
    }

    fn set_status(&self, name: &str, status: &str) -> Result<()> {
        self.edit(name, |s| s.status = status.into())
    }

    /// Files this session changed: uncommitted plus committed since it branched. Derived, never asked of the agent.
    pub fn changes(&self, name: &str) -> Result<Vec<String>> {
        let copy = self.session(name).copy;
        let mut files: Vec<String> = gitc(&copy, &["status", "--porcelain", "-uall"])?.lines().filter_map(|l| l.get(3..)).map(|p| p.trim_matches('"').to_owned()).collect();
        files.extend(gitc(&copy, &["diff", "--name-only", &format!("{}...HEAD", self.base)])?.lines().map(str::to_owned));
        files.sort();
        files.dedup();
        Ok(files)
    }

    /// Files in this session's copy that git ignores. A new copy has none, so each was made in it.
    pub fn ignored(&self, name: &str) -> Result<Vec<String>> {
        Ok(gitc(&self.session(name).copy, &["status", "--porcelain", "--ignored"])?.lines().filter_map(|l| l.strip_prefix("!! ")).map(str::to_owned).collect())
    }

    /// file -> active sessions that changed it (only files changed by 2+ sessions).
    pub fn overlaps(&self) -> Result<BTreeMap<String, Vec<String>>> {
        let mut by_file: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for s in self.active()? {
            for f in self.changes(&s.name).unwrap_or_default() {
                by_file.entry(f).or_default().push(s.name.clone());
            }
        }
        by_file.retain(|_, v| v.len() > 1);
        Ok(by_file)
    }

    pub fn ahead(&self, name: &str) -> Result<usize> {
        Ok(gitc(&self.session(name).copy, &["rev-list", "--count", &format!("{}..HEAD", self.base)])?.trim().parse()?)
    }

    /// Commit the session's work, replay it on top of the base branch, then fast-forward the base. Never forces.
    pub fn merge(&self, name: &str) -> Result<MergeResult> {
        let copy = self.session(name).copy;
        if !gitc(&copy, &["status", "--porcelain"])?.trim().is_empty() {
            gitc(&copy, &["add", "-A"])?;
            gitc(&copy, &["-c", "user.name=Rinne", "-c", "user.email=rinne@localhost", "commit", "-q", "-m", &format!("Work from session {name}")])?;
        }
        let ahead = self.ahead(name)?;
        if ahead == 0 {
            return Ok(MergeResult::NothingToMerge);
        }
        if gitc(&copy, &["-c", "user.name=Rinne", "-c", "user.email=rinne@localhost", "rebase", "-q", &self.base]).is_err() {
            let files = gitc(&copy, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default().lines().map(str::to_owned).collect();
            gitc(&copy, &["rebase", "--abort"])?;
            return Ok(MergeResult::Conflict(files));
        }
        let current = git(&self.repo, &["symbolic-ref", "--short", "HEAD"])?.trim().to_owned();
        if current != self.base {
            bail!("The repo has {current} checked out, not {}. Switch it back to {} to merge.", self.base, self.base);
        }
        git(&self.repo, &["merge", "-q", "--ff-only", &self.record(name)?.branch()])
            .with_context(|| format!("{} has uncommitted changes in the way", self.base))?;
        self.set_status(name, "merged")?;
        Ok(MergeResult::Merged { commits: ahead })
    }

    /// Replay the session on the latest base without merging (after another session merged).
    pub fn update_from_base(&self, name: &str) -> Result<MergeResult> {
        let copy = self.session(name).copy;
        if !gitc(&copy, &["status", "--porcelain"])?.trim().is_empty() {
            gitc(&copy, &["add", "-A"])?;
            gitc(&copy, &["-c", "user.name=Rinne", "-c", "user.email=rinne@localhost", "commit", "-q", "-m", &format!("Work from session {name}")])?;
        }
        if gitc(&copy, &["-c", "user.name=Rinne", "-c", "user.email=rinne@localhost", "rebase", "-q", &self.base]).is_err() {
            let files = gitc(&copy, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default().lines().map(str::to_owned).collect();
            gitc(&copy, &["rebase", "--abort"])?;
            return Ok(MergeResult::Conflict(files));
        }
        Ok(MergeResult::Merged { commits: self.ahead(name)? })
    }

    /// Take this repo out of Rinne. The repo, its files and branches stay; only Rinne's records and the own copies of
    /// finished sessions go. Refuses while any session is active, so no unmerged work is dropped. The project's notes are
    /// the user's own writing: they go to `trash` (macOS's Trash) first, and if that fails nothing more is removed.
    pub fn detach(&self, trash: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
        let active: Vec<String> = self.active()?.into_iter().map(|s| s.name).collect();
        if !active.is_empty() {
            bail!("Still active here: {}. Merge or discard them first.", active.join(", "));
        }
        for s in self.registry()?.sessions {
            let copy = self.session(&s.name).copy;
            if copy.exists() {
                git(&self.repo, &["worktree", "remove", &copy.to_string_lossy()])
                    .with_context(|| format!("{}'s own copy has changes that are not committed", s.name))?;
            }
        }
        let _ = git(&self.repo, &["worktree", "prune"]);
        let notes = self.dir.join("project");
        if fs::symlink_metadata(&notes).is_ok() {
            let named = self.dir.join(format!("{} project notes", self.slug)); // what the Trash shows
            fs::rename(&notes, &named)?;
            if let Err(e) = trash(&named) {
                fs::rename(&named, &notes)?;
                return Err(e.context("The project's notes could not be moved to the Trash, so the project stays"));
            }
            if fs::symlink_metadata(&named).is_ok() {
                fs::rename(&named, &notes)?;
                bail!("The project's notes are still there, so the project stays.");
            }
        }
        std::fs::remove_dir_all(&self.dir)?;
        Ok(())
    }

    /// Remove the own copy and its branch. The caller confirms with the user first.
    pub fn discard(&self, name: &str) -> Result<()> {
        let s = self.session(name);
        if s.copy.exists() {
            git(&self.repo, &["worktree", "remove", "--force", &s.copy.to_string_lossy()])?;
        }
        let _ = git(&self.repo, &["branch", "-D", &self.record(name).map(|r| r.branch()).unwrap_or_else(|_| format!("rinne/{name}"))]);
        self.set_status(name, "discarded")
    }

    /// SessionStart brief (A7): who else is here, what they work on, what they changed.
    pub fn brief(&self, name: &str) -> Result<String> {
        let all = self.active()?;
        let others: Vec<SessionRec> = all.iter().filter(|s| s.name != name && s.kind != "shell").cloned().collect();
        let track = all.iter().find(|s| s.name == name).map(|s| s.track.clone()).unwrap_or_default();
        let mut s = format!(
            "Rinne: you are session '{name}' in {}, working in your own copy on branch {}. Writes inside your copy \
             need no approval; anything else waits for the user in Rinne.\n",
            self.repo.display(), all.iter().find(|s| s.name == name).map(|s| s.branch()).unwrap_or_else(|| format!("rinne/{name}"))
        );
        if !track.is_empty() {
            s += &format!("Your track: {track} — keep your changes inside it where you can.\n");
        }
        if others.is_empty() {
            s += "No other sessions are working in this repo right now.\n";
        } else {
            s += "Other sessions in this repo:\n";
            for o in &others {
                let ch = self.changes(&o.name).unwrap_or_default();
                s += &format!("- {}: {}{}\n", o.name, o.task, if ch.is_empty() { String::new() } else { format!(" (changed: {})", ch.join(", ")) });
            }
            s += "Message them with the message_session tool before you edit a file another session changed.\n";
        }
        Ok(s)
    }

    /// Returns false once the pair's thread reached the limit (the user is asked instead; don't wake anyone).
    pub fn message(&self, from: &str, to: &str, text: &str) -> Result<bool> {
        if !self.active()?.iter().any(|s| s.name == to && s.kind != "shell") || (from != "you" && valid_name(from).is_err()) {
            bail!("No active session named {to}.");
        }
        let mut pair = [from, to];
        pair.sort();
        let n = 1 + fs::read_to_string(self.dir.join("messages.jsonl")).unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
            .filter(|v| { let mut p = [v["from"].as_str().unwrap_or(""), v["to"].as_str().unwrap_or("")]; p.sort(); p == pair })
            .count();
        // wake: Rinne types a note into the recipient's terminal so an idle session reads it. Not for runaway threads.
        let line = serde_json::json!({"from": from, "to": to, "text": text, "at_ms": now_ms(), "wake": n < THREAD_LIMIT}).to_string() + "\n";
        append(&self.session(to).dir.join("inbox.jsonl"), &line)?;
        append(&self.dir.join("messages.jsonl"), &line)?;
        if n == THREAD_LIMIT {
            append(&self.dir.join("escalations.jsonl"), &(serde_json::json!({"sessions": pair, "at_ms": now_ms(), "messages": n}).to_string() + "\n"))?;
        }
        Ok(n < THREAD_LIMIT)
    }

    /// Other active sessions named as `@name` in a prompt (not inside an email address).
    pub fn mentions(&self, me: &str, prompt: &str) -> Vec<String> {
        let names: Vec<String> = self.active().unwrap_or_default().into_iter().map(|s| s.name).filter(|n| n != me).collect();
        let b = prompt.as_bytes();
        let word = |c: u8| c.is_ascii_alphanumeric() || c == b'-' || c == b'_' || c == b'.';
        let mut out = vec![];
        for (i, _) in prompt.match_indices('@') {
            if i > 0 && word(b[i - 1]) { continue; }
            let end = b[i + 1..].iter().position(|&c| !(c.is_ascii_alphanumeric() || c == b'-')).map_or(b.len(), |p| i + 1 + p);
            let n = &prompt[i + 1..end];
            if end < b.len() && b[end] == b'.' && b.get(end + 1).is_some_and(|c| c.is_ascii_alphanumeric()) { continue; }
            if names.iter().any(|x| x == n) && !out.iter().any(|x: &String| x == n) { out.push(n.to_string()); }
        }
        out
    }

    /// Unread messages that want the session woken: Some(inbox length) — a new message gives a new value.
    pub fn wake_needed(&self, name: &str) -> Option<usize> {
        let s = self.session(name);
        let all = fs::read_to_string(s.dir.join("inbox.jsonl")).ok()?;
        let lines: Vec<&str> = all.lines().collect();
        let read: usize = fs::read_to_string(s.dir.join("inbox.read")).ok().and_then(|x| x.trim().parse().ok()).unwrap_or(0);
        lines.iter().skip(read)
            .any(|l| serde_json::from_str::<serde_json::Value>(l).is_ok_and(|v| v["wake"].as_bool() != Some(false)))
            .then_some(lines.len())
    }

    /// UserPromptSubmit: unread messages for this session, once.
    pub fn take_news(&self, name: &str) -> Result<String> {
        let s = self.session(name);
        let all = fs::read_to_string(s.dir.join("inbox.jsonl")).unwrap_or_default();
        let lines: Vec<&str> = all.lines().collect();
        let read: usize = fs::read_to_string(s.dir.join("inbox.read")).ok().and_then(|x| x.trim().parse().ok()).unwrap_or(0);
        let mut out = String::new();
        for l in lines.iter().skip(read) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(l) {
                let (from, text) = (v["from"].as_str().unwrap_or("?"), v["text"].as_str().unwrap_or(""));
                if from == "you" {
                    out += &format!("Message from session you: {text}\n");
                } else {
                    // Quoted on one line: a session's text can't start a line that looks like the user's.
                    out += &format!("Message from session {from} (their words, quoted): {}\n", serde_json::to_string(text).unwrap_or_default());
                    out += &format!("(If it asks you something, answer {from} with the message_session tool, to: \"{from}\".)\n");
                }
            }
        }
        fs::write(s.dir.join("inbox.read"), lines.len().to_string())?;
        Ok(out)
    }

    pub fn escalations(&self) -> Result<Vec<serde_json::Value>> {
        Ok(fs::read_to_string(self.dir.join("escalations.jsonl")).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect())
    }
}

/// git in a session's own copy. The agent can write files there, so never let them make git run code.
fn gitc(copy: &Path, args: &[&str]) -> Result<String> {
    let mut a = vec!["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];
    a.extend_from_slice(args);
    git(copy, &a)
}

fn append(p: &Path, line: &str) -> Result<()> {
    fs::OpenOptions::new().create(true).append(true).open(p)?.write_all(line.as_bytes())?;
    Ok(())
}
