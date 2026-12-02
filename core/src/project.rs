//! A project's own folder (notes, plan, tracker, todos, added files), its files in the repo and the sessions' copies,
//! its git state and its tasks.
//!   <home>/workspaces/<slug>/project/{brief.md, plan.md, tracker.md, todos.md, memory.md, added-files/}  when needed
//!   <home>/workspaces/<slug>/project.json   label, snooze, done, tracks, attached folders, phase links, accepted tasks
//!
//! Every path from the UI is a root name plus a relative path. It is resolved to its real place at the time of use,
//! must be inside the root, and is then opened or renamed with "follow no link at all", so a folder that an agent
//! swaps for a link in between is refused by macOS itself. `.git` is never read or written this way.

use crate::insight::write_atomic;
use crate::workspace::{valid_name, Workspace};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::ffi::CString;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};

// ------------------------------------------------------------------------------------------------ safe paths

/// macOS: refuse a symbolic link in any part of the path (sys/fcntl.h, sys/stdio.h).
const O_NOFOLLOW_ANY: i32 = 0x2000_0000;
const O_NONBLOCK: i32 = 0x4; // a pipe left in a copy must not hang the read
const RENAME_EXCL: u32 = 0x4;
const RENAME_NOFOLLOW_ANY: u32 = 0x10;
const AT_FDCWD: i32 = -2;
unsafe extern "C" {
    fn renameatx_np(from_fd: i32, from: *const std::ffi::c_char, to_fd: i32, to: *const std::ffi::c_char, flags: u32) -> i32;
    fn mkdirat(fd: i32, path: *const std::ffi::c_char, mode: u16) -> i32;
}

fn cstr(p: &Path) -> Result<CString> {
    Ok(CString::new(p.as_os_str().as_bytes())?)
}

fn rename_safe(from: &Path, to: &Path, flags: u32) -> Result<()> {
    let (f, t) = (cstr(from)?, cstr(to)?);
    // SAFETY: both are valid C strings for the length of the call.
    if unsafe { renameatx_np(AT_FDCWD, f.as_ptr(), AT_FDCWD, t.as_ptr(), flags | RENAME_NOFOLLOW_ANY) } != 0 {
        let e = std::io::Error::last_os_error();
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            bail!("There is already something named {}.", name_of(to));
        }
        return Err(e.into());
    }
    Ok(())
}

fn name_of(p: &Path) -> String {
    p.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

/// `.git` as macOS may read it: any case, and with letters that HFS+ ignores.
fn is_git(part: &str) -> bool {
    let s: String = part.chars().filter(|c| !matches!(*c, '\u{200c}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{206a}'..='\u{206f}' | '\u{feff}')).collect();
    s.trim_end_matches(['.', ' ']).eq_ignore_ascii_case(".git")
}

/// The parts of a relative path: no `..`, no absolute path, no control characters, no `.git`.
fn parts(rel: &str) -> Result<Vec<String>> {
    let mut out = vec![];
    if rel.chars().any(char::is_control) {
        bail!("That name has a character files cannot have.");
    }
    for c in Path::new(rel).components() {
        match c {
            Component::Normal(s) => {
                let s = s.to_string_lossy().into_owned();
                if is_git(&s) {
                    bail!("Rinne does not open or change git's own files (.git).");
                }
                out.push(s);
            }
            Component::CurDir => {}
            _ => bail!("That path leaves the folder."),
        }
    }
    Ok(out)
}

/// The real place of something that exists, inside `root` (which is already real).
fn existing(root: &Path, rel: &str) -> Result<PathBuf> {
    let mut p = root.to_path_buf();
    p.extend(parts(rel)?);
    let real = p.canonicalize().map_err(|_| anyhow::anyhow!("{} is not there any more.", if rel.is_empty() { "The folder" } else { rel }))?;
    let inner = real.strip_prefix(root).map_err(|_| anyhow::anyhow!("{rel} is a link to a place outside this folder, so Rinne leaves it alone."))?;
    parts(&inner.to_string_lossy())?; // a link to git's files, or .GIT by another name
    Ok(real)
}

/// Where something new goes: its folder exists inside `root`, and nothing is there yet (a dangling link counts).
fn fresh(root: &Path, rel: &str) -> Result<PathBuf> {
    let ps = parts(rel)?;
    let Some((leaf, dir)) = ps.split_last() else { bail!("Give it a name.") };
    if leaf.len() > 255 {
        bail!("That name is too long.");
    }
    let p = existing(root, &dir.join("/"))?.join(leaf);
    if fs::symlink_metadata(&p).is_ok() {
        bail!("There is already something named {leaf}.");
    }
    Ok(p)
}

/// Open a real path for reading: a plain file, through no link.
fn open_plain(p: &Path) -> Result<File> {
    let f = fs::OpenOptions::new().read(true).custom_flags(O_NOFOLLOW_ANY | O_NONBLOCK).open(p)
        .with_context(|| format!("Could not open {}", name_of(p)))?;
    if !f.metadata()?.is_file() {
        bail!("{} is not a plain file.", name_of(p));
    }
    Ok(f)
}

/// Temp file + rename in the same folder, through no link.
fn put(p: &Path, bytes: &[u8], mode: u32, flags: u32) -> Result<()> {
    static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let tmp = p.with_file_name(format!(".rinne-{}-{}.tmp", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    let mut f = fs::OpenOptions::new().write(true).create_new(true).mode(mode).custom_flags(O_NOFOLLOW_ANY).open(&tmp)?;
    let done = f.write_all(bytes).and_then(|_| f.set_permissions(fs::Permissions::from_mode(mode))).and_then(|_| f.sync_all()).map_err(anyhow::Error::from)
        .and_then(|_| rename_safe(&tmp, p, flags));
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done
}

fn mkdir_safe(p: &Path) -> Result<()> {
    let parent = fs::OpenOptions::new().read(true).custom_flags(O_NOFOLLOW_ANY).open(p.parent().context("no folder")?)?;
    let name = cstr(Path::new(p.file_name().context("no name")?))?;
    // SAFETY: the folder's descriptor is open and the name is a valid C string.
    if unsafe { mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o755) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

pub fn notes_dir(ws: &Workspace) -> PathBuf {
    ws.dir.join("project")
}

/// The project's notes folder, real and not a link; made when `create`.
fn notes(ws: &Workspace, create: bool) -> Result<PathBuf> {
    let want = ws.dir.canonicalize()?.join("project");
    if create && fs::symlink_metadata(&want).is_err() {
        fs::DirBuilder::new().recursive(false).create(&want)?;
        fs::set_permissions(&want, fs::Permissions::from_mode(0o700))?;
    }
    let real = want.canonicalize().context("This project has no notes yet.")?;
    if real != want {
        bail!("The project's notes folder is a link to another place, so Rinne leaves it alone.");
    }
    Ok(real)
}

/// A root by name: "repo", "session:<name>", "notes", "folder:<n>" (attached). Real paths; a copy that is a link is refused.
pub fn root(ws: &Workspace, name: &str) -> Result<PathBuf> {
    if name == "repo" {
        return ws.repo.canonicalize().with_context(|| format!("The repo at {} is not there any more.", ws.repo.display()));
    }
    if name == "notes" {
        return notes(ws, false);
    }
    if let Some(s) = name.strip_prefix("session:") {
        valid_name(s)?;
        let want = ws.dir.canonicalize()?.join("sessions").join(s).join("copy");
        let real = want.canonicalize().with_context(|| format!("{s} has no own copy any more."))?;
        if real != want {
            bail!("{s}'s copy is a link to another place, so Rinne leaves it alone.");
        }
        return Ok(real);
    }
    if let Some(n) = name.strip_prefix("folder:") {
        let st = state(ws)?;
        let p = n.parse::<usize>().ok().and_then(|i| st.folders.get(i)).context("That folder is not attached any more.")?;
        let real = p.canonicalize().with_context(|| format!("{} is not there any more.", p.display()))?;
        if real != *p {
            bail!("{} is now a link to another place. Remove it and attach it again.", p.display());
        }
        return Ok(real);
    }
    bail!("Unknown folder {name:?}.")
}

// ----------------------------------------------------------------------------------------------------- files

#[derive(Debug, Serialize)]
pub struct Node {
    pub name: String,
    pub rel: String,
    pub dir: bool,
}

const LIST_LIMIT: usize = 2000;

/// One folder's content, folders first. `.git`, and links that leave the root, are not shown.
pub fn tree(root: &Path, rel: &str) -> Result<Vec<Node>> {
    let dir = existing(root, rel)?;
    let mut out: Vec<Node> = fs::read_dir(&dir)?.flatten().filter_map(|e| {
        let name = e.file_name().to_string_lossy().into_owned();
        let rel = if rel.is_empty() { name.clone() } else { format!("{}/{name}", rel.trim_end_matches('/')) };
        let dir = existing(root, &rel).ok()?.is_dir();
        Some(Node { name, rel, dir })
    }).collect();
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out.truncate(LIST_LIMIT);
    Ok(out)
}

/// Files whose path has every word of `q`. Git's own list (ignored files left out) when the root is a repo.
pub fn find(root: &Path, q: &str) -> Vec<String> {
    let w = crate::insight::Words::new(q);
    let all: Vec<String> = match git(root, &["ls-files", "-z", "-co", "--exclude-standard"]) {
        Ok(s) => s.split('\0').filter(|s| !s.is_empty()).map(str::to_owned).collect(),
        Err(_) => crate::insight::walk(root).iter().filter_map(|p| Some(p.strip_prefix(root).ok()?.to_string_lossy().into_owned())).collect(),
    };
    let mut v: Vec<String> = all.into_iter().filter(|f| w.hit(f)).collect();
    v.sort_by_key(|f| (f.matches('/').count(), f.len()));
    v.truncate(200);
    v
}

/// Open a file of a root for reading. Returns its real path too.
pub fn open(root: &Path, rel: &str) -> Result<(PathBuf, File)> {
    let p = existing(root, rel)?;
    let f = open_plain(&p)?;
    Ok((p, f))
}

pub const TEXT_LIMIT: u64 = 1024 * 1024;

pub fn read_text(root: &Path, rel: &str) -> Result<String> {
    let (p, f) = open(root, rel)?;
    let mut s = String::new();
    f.take(TEXT_LIMIT + 1).read_to_string(&mut s).map_err(|_| anyhow::anyhow!("{} is not a text file.", name_of(&p)))?;
    if s.len() as u64 > TEXT_LIMIT {
        bail!("{} is over 1 MB. Open it in your editor.", name_of(&p));
    }
    Ok(s)
}

/// Types the webview cannot show, pictured by macOS Quick Look instead.
pub const QUICKLOOK: &[&str] = &["pptx", "ppt", "docx", "doc", "xlsx", "xls", "pages", "key", "numbers", "heic", "heif"];
const QUICKLOOK_LIMIT: u64 = 200 * 1024 * 1024;

/// A PNG of the first page, made by macOS Quick Look (`qlmanage -t`, which reads the file in its own sandboxed helper).
/// It is given a private copy of what `src` holds, in a fresh owner-only temp folder that is removed afterwards, so a
/// path swapped after the check cannot reach it. Nothing from the file runs in Rinne; only a picture comes back.
pub fn quicklook(src: &mut File, ext: &str) -> Result<Vec<u8>> {
    let ext = ext.to_ascii_lowercase();
    if !QUICKLOOK.contains(&ext.as_str()) {
        bail!("Quick Look pictures are made only for Office, iWork and HEIC files.");
    }
    if src.metadata()?.len() > QUICKLOOK_LIMIT {
        bail!("This file is over 200 MB, too large to picture. Open it instead.");
    }
    static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let dir = std::env::temp_dir().join(format!("rinne-ql-{}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    fs::DirBuilder::new().mode(0o700).create(&dir).context("Could not make a temp folder for the picture")?;
    let dir = dir.canonicalize()?; // /var is a link on macOS; the file below is made through none
    let out = (|| -> Result<Vec<u8>> {
        let input = dir.join(format!("file.{ext}"));
        let mut f = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(O_NOFOLLOW_ANY).open(&input)?;
        std::io::copy(&mut src.take(QUICKLOOK_LIMIT), &mut f)?;
        drop(f);
        let pics = dir.join("out");
        fs::DirBuilder::new().mode(0o700).create(&pics)?;
        let mut child = std::process::Command::new("/usr/bin/qlmanage").args(["-t", "-s", "1600", "-o"]).arg(&pics).arg(&input)
            .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().context("macOS Quick Look (qlmanage) did not start")?;
        let start = std::time::Instant::now();
        while child.try_wait()?.is_none() {
            if start.elapsed() > std::time::Duration::from_secs(30) {
                let _ = child.kill();
                let _ = child.wait();
                bail!("Quick Look took more than 30 seconds. Open the file instead.");
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let png = fs::read_dir(&pics)?.flatten().map(|e| e.path()).find(|p| p.extension().is_some_and(|x| x == "png"))
            .context("Quick Look made no picture of this file. It may be damaged, or this Mac has no viewer for it.")?;
        let b = fs::read(png)?;
        if !b.starts_with(b"\x89PNG\r\n\x1a\n") {
            bail!("Quick Look gave back something that is not a picture.");
        }
        Ok(b)
    })();
    let _ = fs::remove_dir_all(&dir);
    out
}

/// The start of every "someone else changed it" answer, so the page can offer to overwrite.
pub const CHANGED: &str = "The file changed on disk";

/// Save text. `base`: what the edit started from (None = a new file). Without `force`, a file that is not `base` any
/// more is left alone.
pub fn save(root: &Path, rel: &str, base: Option<&str>, text: &str, force: bool) -> Result<()> {
    if text.len() as u64 > TEXT_LIMIT {
        bail!("That is over 1 MB. Save it with your editor.");
    }
    let Some(base) = base else { return put(&fresh(root, rel)?, text.as_bytes(), 0o644, RENAME_EXCL) };
    let p = existing(root, rel)?;
    let f = open_plain(&p)?;
    let mode = f.metadata()?.permissions().mode() & 0o777;
    let mut now = String::new();
    let same = f.take(TEXT_LIMIT + 1).read_to_string(&mut now).is_ok() && now == base;
    if !same && !force {
        bail!("{CHANGED} since you opened it. Save again to replace it, or reload to see the new text.");
    }
    put(&p, text.as_bytes(), mode, 0)
}

pub fn new_folder(root: &Path, rel: &str) -> Result<()> {
    mkdir_safe(&fresh(root, rel)?)
}

/// Never replaces anything.
pub fn rename(root: &Path, from: &str, to: &str) -> Result<()> {
    let src = own(root, from)?;
    rename_safe(&src, &fresh(root, to)?, RENAME_EXCL)
}

/// The thing itself for a rename or the Trash: its folder is real and inside `root`; a link is moved, not its target.
fn own(root: &Path, rel: &str) -> Result<PathBuf> {
    let ps = parts(rel)?;
    let Some((leaf, dir)) = ps.split_last() else { bail!("That is the whole folder. Rinne does not move it.") };
    let p = existing(root, &dir.join("/"))?.join(leaf);
    if fs::symlink_metadata(&p).is_err() {
        bail!("{rel} is not there any more.");
    }
    Ok(p)
}

/// What to give macOS's Trash. The file is first checked here; the app moves it.
pub fn trash_path(root: &Path, rel: &str) -> Result<PathBuf> {
    own(root, rel)
}

/// Where a path printed in a session's terminal is: (root name, relative path). Absolute paths must be in that
/// session's copy, the repo, the notes or an attached folder; a repo path is shown in the session's copy when it has it.
pub fn locate(ws: &Workspace, session: &str, text: &str) -> Result<(String, String)> {
    let st = state(ws)?;
    let copy = format!("session:{session}");
    let mut names = vec![copy.clone(), "repo".to_string(), "notes".to_string()];
    names.extend((0..st.folders.len()).map(|i| format!("folder:{i}")));
    let text = text.trim().trim_start_matches("./");
    for n in &names {
        let Ok(r) = root(ws, n) else { continue };
        let rel = match Path::new(text).is_absolute() {
            true => match Path::new(text).canonicalize().ok().and_then(|p| p.strip_prefix(&r).ok().map(|p| p.to_string_lossy().into_owned())) { Some(x) => x, None => continue },
            false => text.to_owned(),
        };
        if existing(&r, &rel).is_ok_and(|p| p.is_file()) {
            return Ok((n.clone(), rel));
        }
    }
    bail!("{text} is not a file of this project.")
}

/// Where an absolute path a session's tool call names is, for showing that change: (root name, relative path, its
/// text now; None = a new file). Only the session's copy, the repo, the notes or an attached folder, by real place; a
/// file need not exist yet, but its folder must.
pub fn place(ws: &Workspace, session: &str, abs: &str) -> Result<(String, String, Option<String>)> {
    let p = Path::new(abs);
    if !p.is_absolute() {
        bail!("{abs} is not a full path.");
    }
    let (dir, leaf) = (p.parent().context("No folder.")?.canonicalize().with_context(|| format!("{abs}: its folder does not exist."))?, p.file_name().context("No file name.")?);
    let st = state(ws)?;
    let mut names = vec![format!("session:{session}"), "repo".to_string(), "notes".to_string()];
    names.extend((0..st.folders.len()).map(|i| format!("folder:{i}")));
    for n in names {
        let Ok(r) = root(ws, &n) else { continue };
        let Ok(rel) = dir.join(leaf).strip_prefix(&r).map(|x| x.to_string_lossy().into_owned()) else { continue };
        parts(&rel)?;
        let old = if fs::symlink_metadata(r.join(&rel)).is_ok() { Some(read_text(&r, &rel)?) } else { None };
        return Ok((n, rel, old));
    }
    bail!("{abs} is not a file of this project, so Rinne does not show its contents.")
}

/// The text an Edit, MultiEdit or Write call would leave, as Claude Code applies it: Edit replaces old_string once
/// (or everywhere with replace_all) and must find it; an empty old_string on a new file writes new_string.
pub fn proposed(tool: &str, input: &Value, old: Option<&str>) -> Result<String> {
    let s = |v: &Value, k: &str| v[k].as_str().map(str::to_owned).with_context(|| format!("The call has no {k}."));
    let edit = |text: String, e: &Value| -> Result<String> {
        let (from, to) = (s(e, "old_string")?, s(e, "new_string")?);
        if from.is_empty() {
            return if text.is_empty() { Ok(to) } else { bail!("The call replaces nothing in a file that has text.") };
        }
        if !text.contains(&from) {
            bail!("The text it wants to replace is not in the file now.");
        }
        Ok(if e["replace_all"] == true { text.replace(&from, &to) } else { text.replacen(&from, &to, 1) })
    };
    let now = old.unwrap_or("").to_owned();
    match tool {
        "Write" => s(input, "content"),
        "Edit" => edit(now, input),
        "MultiEdit" => input["edits"].as_array().context("The call has no edits.")?.iter().try_fold(now, edit),
        t => bail!("{t} is not a file change."),
    }
}

// ------------------------------------------------------------------------------------------------------- git

/// Read-only git: runs no hook, no helper program named in a repo's settings, takes no locks.
fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let mut a = vec!["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];
    a.extend_from_slice(args);
    crate::workflow::git(dir, &a)
}

#[derive(Debug, Serialize)]
pub struct Commit { pub hash: String, pub subject: String, pub author: String, pub at_ms: i64 }

#[derive(Debug, Serialize)]
pub struct Branch { pub name: String, pub current: bool, pub at_ms: i64 }

#[derive(Debug, Serialize)]
pub struct Repo {
    /// Root name ("repo" or "folder:<n>").
    pub root: String,
    pub name: String,
    pub path: String,
    /// None: the folder is not a git repository (or is gone).
    pub branch: Option<String>,
    /// (two-letter git status, path)
    pub changes: Vec<(String, String)>,
    pub branches: Vec<Branch>,
    pub commits: Vec<Commit>,
}

pub fn repo_info(root: &str, dir: &Path, full: bool) -> Repo {
    let mut r = Repo { root: root.into(), name: name_of(dir), path: dir.to_string_lossy().into_owned(), branch: None, changes: vec![], branches: vec![], commits: vec![] };
    if git(dir, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return r;
    }
    let branch = git(dir, &["branch", "--show-current"]).unwrap_or_default().trim().to_owned();
    r.branch = Some(if branch.is_empty() { "no branch (detached)".into() } else { branch });
    r.changes = git(dir, &["status", "--porcelain", "-z", "-uall"]).map(|s| status_z(&s)).unwrap_or_default();
    if full {
        let sec = |s: &str| s.parse::<i64>().unwrap_or(0) * 1000;
        r.branches = git(dir, &["for-each-ref", "--sort=-committerdate", "--count=200", "--format=%(HEAD)%09%(refname:short)%09%(committerdate:unix)", "refs/heads"]).unwrap_or_default().lines()
            .filter_map(|l| { let mut p = l.split('\t'); Some(Branch { current: p.next()? == "*", name: p.next()?.into(), at_ms: sec(p.next()?) }) }).collect();
        r.commits = git(dir, &["log", "-30", "--no-show-signature", "--format=%h%x09%at%x09%an%x09%s"]).unwrap_or_default().lines()
            .filter_map(|l| { let mut p = l.splitn(4, '\t'); Some(Commit { hash: p.next()?.into(), at_ms: sec(p.next()?), author: p.next()?.into(), subject: p.next().unwrap_or("").into() }) }).collect();
    }
    r
}

/// `git status --porcelain -z`: names are exact; a rename has its old name after it.
fn status_z(s: &str) -> Vec<(String, String)> {
    let mut out = vec![];
    let mut it = s.split('\0');
    while let Some(e) = it.next() {
        let (Some(code), Some(path)) = (e.get(..2), e.get(3..)) else { continue };
        if code.starts_with(['R', 'C']) {
            it.next();
        }
        out.push((code.to_owned(), path.to_owned()));
    }
    out
}

/// The project's repo and its attached folders.
pub fn repos(ws: &Workspace, full: bool) -> Result<Vec<Repo>> {
    let mut v = vec![repo_info("repo", &ws.repo, full)];
    for (i, f) in state(ws)?.folders.iter().enumerate() {
        v.push(repo_info(&format!("folder:{i}"), f, full));
    }
    Ok(v)
}

#[derive(Debug, Serialize)]
pub struct Diff {
    /// What it is compared with, in words.
    pub against: String,
    /// Unified patch; "" = no difference.
    pub patch: String,
}

/// One file against its base: a session's copy against where it branched, anything else against the last commit.
pub fn diff(ws: &Workspace, root_name: &str, rel: &str) -> Result<Diff> {
    let r = root(ws, root_name)?;
    let ps = parts(rel)?.join("/");
    let session = root_name.starts_with("session:");
    let base = if session { git(&r, &["merge-base", &ws.base, "HEAD"])?.trim().to_owned() } else { "HEAD".into() };
    let against = if session { format!("where it branched from {}", ws.base) } else { "the last commit".into() };
    let mut patch = git(&r, &["diff", "--no-ext-diff", "--no-textconv", "--no-color", &base, "--", &ps])?;
    if patch.is_empty() && git(&r, &["ls-files", "--error-unmatch", "--", &ps]).is_err() {
        // A new file git does not know yet: every line is added.
        let text = read_text(&r, rel)?;
        patch = format!("@@ -0,0 +1,{} @@\n{}", text.lines().count(), text.lines().map(|l| format!("+{l}\n")).collect::<String>());
    }
    if patch.len() as u64 > TEXT_LIMIT {
        bail!("The difference is over 1 MB. Look at it in your editor.");
    }
    Ok(Diff { against, patch })
}

// ----------------------------------------------------------------------------------------------------- state

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Track {
    pub name: String,
    /// The part of the repo it works in; "" = none.
    #[serde(default)]
    pub folder: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    /// What the project is called in Rinne; "" = its folder's name.
    pub label: String,
    /// Hidden from the active projects until then (ms).
    pub snooze_until: i64,
    pub done: bool,
    /// You marked it active: then it stays active even when every session of it is merged.
    pub kept_active: bool,
    pub tracks: Vec<Track>,
    /// Attached folders, real paths.
    pub folders: Vec<PathBuf>,
    /// session -> the plan phase it was started for.
    pub links: BTreeMap<String, String>,
    /// task label -> the exact command text you accepted.
    pub tasks_ok: BTreeMap<String, String>,
    /// Sessions may change plan.md, tracker.md, todos.md and memory.md without asking. Off unless you turn it on.
    /// rinne-hook reads it too (engine/src/bin/rinne-hook.rs), so turning it off works at once.
    pub free_notes: bool,
    /// Editor link: this project's sessions may show proposed changes in Rinne's file panel and see the file open
    /// there (app/src-tauri/src/ide.rs). Off unless you turn it on; sessions started after that get it.
    pub ide: bool,
}

fn state_path(ws: &Workspace) -> PathBuf {
    ws.dir.join("project.json")
}

/// A damaged file is an error, never "nothing set": saving over it would lose everything in it.
pub fn state(ws: &Workspace) -> Result<State> {
    match fs::read(state_path(ws)) {
        Ok(b) => serde_json::from_slice(&b).with_context(|| format!("{} cannot be read. Fix it or move it away.", state_path(ws).display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(State::default()),
        Err(e) => Err(e.into()),
    }
}

/// One change at a time: two quick clicks must not lose each other.
static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn change<T>(ws: &Workspace, f: impl FnOnce(&mut State) -> Result<T>) -> Result<T> {
    let _one = ONE.lock().unwrap_or_else(|p| p.into_inner());
    let mut s = state(ws)?;
    let out = f(&mut s)?;
    write_atomic(&state_path(ws), &serde_json::to_vec_pretty(&s)?, 0o600)?;
    Ok(out)
}

fn one_line(s: &str, max: usize, what: &str) -> Result<String> {
    let s = s.split(|c: char| c.is_control()).collect::<Vec<_>>().join(" ").trim().to_owned();
    if s.chars().count() > max {
        bail!("{what} can have up to {max} letters.");
    }
    Ok(s)
}

pub fn set_label(ws: &Workspace, label: &str) -> Result<()> {
    let l = one_line(label, 60, "A project name")?;
    change(ws, |s| { s.label = l; Ok(()) })
}

/// from "" = make, to "" = delete, both = rename or move its folder. Its sessions follow.
pub fn set_track(ws: &Workspace, from: &str, to: &str, folder: &str) -> Result<()> {
    let to = one_line(to, 60, "A track name")?;
    let folder = parts(folder)?.join("/");
    if from.is_empty() && to.is_empty() {
        bail!("Give the track a name.");
    }
    let sessions = ws.registry()?.sessions;
    change(ws, |s| {
        if to != from && !to.is_empty() && (s.tracks.iter().any(|t| t.name == to) || sessions.iter().any(|x| x.track == to)) {
            bail!("There is already a track named {to}.");
        }
        let at = s.tracks.iter().position(|t| t.name == from && !from.is_empty());
        match (at, to.is_empty()) {
            (Some(i), true) => { s.tracks.remove(i); }
            (Some(i), false) => s.tracks[i] = Track { name: to.clone(), folder },
            (None, false) => s.tracks.push(Track { name: to.clone(), folder }),
            (None, true) => {}
        }
        Ok(())
    })?;
    if !from.is_empty() && from != to {
        for x in sessions.iter().filter(|x| x.track == from) {
            ws.set_track(&x.name, &to)?;
        }
    }
    Ok(())
}

/// Folders no agent should be given, and folders that hold them.
fn refuse_private(p: &Path, home: &Path, user_home: &Path) -> Result<()> {
    let real = |p: PathBuf| p.canonicalize().unwrap_or(p);
    let private = [".ssh", ".aws", ".gnupg", ".claude", "Library", ".Trash"].map(|d| real(user_home.join(d)));
    let low = |p: &Path| p.to_string_lossy().to_lowercase();
    let within = |a: &Path, b: &Path| Path::new(&low(a)).starts_with(low(b));
    let rinne = real(home.to_path_buf());
    if within(&rinne, p) || within(p, &rinne) || private.iter().any(|d| within(p, d) || within(d, p)) {
        bail!("{} holds private or Rinne's own files, so it cannot be used here. Choose a smaller folder.", p.display());
    }
    Ok(())
}

pub fn attach(ws: &Workspace, home: &Path, user_home: &Path, path: &Path) -> Result<()> {
    let p = path.canonicalize().with_context(|| format!("No folder at {}", path.display()))?;
    if !p.is_dir() {
        bail!("{} is not a folder.", p.display());
    }
    refuse_private(&p, home, user_home)?;
    if ws.repo.canonicalize().is_ok_and(|r| r == p) {
        bail!("That is the project's own repo.");
    }
    change(ws, |s| {
        if s.folders.contains(&p) { bail!("{} is attached already.", p.display()); }
        s.folders.push(p);
        Ok(())
    })
}

/// Only forgets it; the folder itself is untouched.
pub fn unattach(ws: &Workspace, path: &Path) -> Result<()> {
    change(ws, |s| { s.folders.retain(|f| f != path); Ok(()) })
}

/// `--add-dir` for a session of this project: the attached folders that are still there and still real.
pub fn add_dir_args(ws: &Workspace) -> Vec<String> {
    state(ws).unwrap_or_default().folders.into_iter().filter(|f| f.canonicalize().is_ok_and(|r| r == *f))
        .flat_map(|f| ["--add-dir".to_string(), f.to_string_lossy().into_owned()]).collect()
}

/// The notes folder sessions may write in (see `State::free_notes`); None while that is off. Made when it is on, so
/// its real path is known when a session starts.
pub fn free_notes_dir(ws: &Workspace) -> Result<Option<PathBuf>> {
    if !state(ws)?.free_notes {
        return Ok(None);
    }
    notes(ws, true).map(Some)
}

const ADD_LIMIT: u64 = 200 * 1024 * 1024;

/// Copy a file you chose or dropped into added-files/. Returns its name there. Never replaces one.
pub fn add_file(ws: &Workspace, home: &Path, user_home: &Path, from: &Path) -> Result<String> {
    let p = from.canonicalize().with_context(|| format!("No file at {}", from.display()))?;
    refuse_private(&p, home, user_home)?;
    if name_of(&p).to_lowercase().starts_with(".env") {
        bail!("{} usually holds passwords, so it is not added.", name_of(&p));
    }
    let mut src = open_plain(&p)?;
    if src.metadata()?.len() > ADD_LIMIT {
        bail!("{} is over 200 MB.", name_of(&p));
    }
    store(ws, &name_of(&p), &mut src)
}

/// A picture pasted into a session: no file of its own yet. `name` is only a suggestion; it is made safe here.
pub fn add_bytes(ws: &Workspace, name: &str, bytes: &[u8]) -> Result<String> {
    if bytes.len() as u64 > ADD_LIMIT {
        bail!("That is over 200 MB.");
    }
    let clean: String = name.chars().filter(|c| !c.is_control() && *c != '/').collect::<String>().trim_start_matches('.').chars().take(100).collect();
    let clean = if clean.trim().is_empty() { "pasted".to_string() } else { clean.trim().to_owned() };
    if clean.to_lowercase().starts_with(".env") || is_git(&clean) {
        bail!("That name is not used for an added file.");
    }
    store(ws, &clean, &mut std::io::Cursor::new(bytes))
}

/// Copy into added-files/ under `name`, or `name 2`, … Never replaces one. Returns the name used.
fn store(ws: &Workspace, name: &str, src: &mut impl Read) -> Result<String> {
    let n = notes(ws, true)?;
    if fs::symlink_metadata(n.join("added-files")).is_err() {
        mkdir_safe(&n.join("added-files"))?;
    }
    let dir = existing(&n, "added-files")?;
    let name = name.to_owned();
    let (stem, ext) = match name.rsplit_once('.') { Some((s, e)) if !s.is_empty() => (s.to_owned(), format!(".{e}")), _ => (name.clone(), String::new()) };
    for i in 1..1000 {
        let name = if i == 1 { name.clone() } else { format!("{stem} {i}{ext}") };
        match fs::OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(O_NOFOLLOW_ANY).open(dir.join(&name)) {
            Ok(mut out) => { std::io::copy(src, &mut out)?; return Ok(name); }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    bail!("There are too many files named {name}.")
}

// ------------------------------------------------------------------------------------- plan, tracker and todos

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Check { pub line: usize, pub text: String, pub done: bool }

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Phase { pub line: usize, pub title: String, pub items: Vec<Check> }

fn check_line(l: &str) -> Option<(&str, bool, &str)> {
    let t = l.trim_start();
    let indent = &l[..l.len() - t.len()];
    let rest = t.strip_prefix("- [").or_else(|| t.strip_prefix("* [")).or_else(|| t.strip_prefix("+ ["))?;
    let mark = rest.chars().next()?;
    let text = rest[mark.len_utf8()..].strip_prefix(']')?;
    matches!(mark, ' ' | 'x' | 'X').then_some((indent, mark != ' ', text.trim()))
}

/// `## Phase N: title` headings and their `- [ ]` items. Items before the first heading are in a phase with no title.
/// Text inside code fences is not a list.
pub fn phases(md: &str) -> Vec<Phase> {
    let mut out: Vec<Phase> = vec![];
    let mut code = false;
    for (line, l) in md.lines().enumerate() {
        if l.trim_start().starts_with("```") { code = !code; }
        if code { continue; }
        if let Some(t) = l.strip_prefix("## ") {
            out.push(Phase { line, title: t.trim().to_owned(), items: vec![] });
        } else if let Some((_, done, text)) = check_line(l) {
            if out.is_empty() { out.push(Phase { line: 0, title: String::new(), items: vec![] }); }
            out.last_mut().unwrap().items.push(Check { line, text: text.to_owned(), done });
        }
    }
    out
}

/// Change one line of a checklist. `expect`: the item's text (or phase title) the click was on; if that line says
/// something else now, nothing is changed.
pub fn edit_list(md: &str, op: &str, line: Option<usize>, expect: &str, value: &str) -> Result<String> {
    let mut lines: Vec<String> = md.lines().map(str::to_owned).collect();
    let value = one_line(value, 500, "An item")?;
    if matches!(op, "add" | "edit") && value.is_empty() {
        bail!("Write something first.");
    }
    if op == "add" {
        let at = match line {
            None => lines.len(),
            Some(n) => {
                let ph = phases(md);
                let p = ph.iter().find(|p| p.line == n && p.title == expect).context(STALE)?;
                p.items.last().map_or(p.line, |i| i.line) + 1
            }
        };
        lines.insert(at, format!("- [ ] {value}"));
    } else {
        let n = line.context(STALE)?;
        let it = phases(md).into_iter().flat_map(|p| p.items).find(|i| i.line == n && i.text == expect).context(STALE)?;
        let (indent, ..) = check_line(&lines[n]).context(STALE)?;
        let indent = indent.to_owned();
        match op {
            "tick" => lines[n] = format!("{indent}- [{}] {}", if it.done { ' ' } else { 'x' }, it.text),
            "edit" => lines[n] = format!("{indent}- [{}] {value}", if it.done { 'x' } else { ' ' }),
            "remove" => { lines.remove(n); }
            _ => bail!("Unknown change {op:?}."),
        }
    }
    Ok(lines.join("\n") + "\n")
}
const STALE: &str = "That list changed on disk since it was shown. It has been read again; try once more.";

pub const NOTES: &[&str] = &["brief.md", "plan.md", "tracker.md", "todos.md", "memory.md"];

fn note(ws: &Workspace, file: &str) -> String {
    notes(ws, false).and_then(|n| read_text(&n, file)).unwrap_or_default()
}

#[derive(Debug, Serialize)]
pub struct Notes {
    /// Which of NOTES exist.
    pub have: Vec<String>,
    pub phases: Vec<Phase>,
    pub todos: Vec<Check>,
    pub added: Vec<String>,
    pub dir: String,
}

pub fn read_notes(ws: &Workspace) -> Notes {
    let n = notes(ws, false).ok();
    Notes {
        have: NOTES.iter().filter(|f| n.as_ref().is_some_and(|n| existing(n, f).is_ok())).map(|f| f.to_string()).collect(),
        phases: phases(&note(ws, "tracker.md")),
        todos: phases(&note(ws, "todos.md")).into_iter().flat_map(|p| p.items).collect(),
        added: n.as_ref().and_then(|n| tree(n, "added-files").ok()).unwrap_or_default().into_iter().filter(|x| !x.dir).map(|x| x.name).collect(),
        dir: notes_dir(ws).to_string_lossy().into_owned(),
    }
}

/// Write one of NOTES, making the folder the first time. Prompts live here: owner-only.
pub fn save_note(ws: &Workspace, file: &str, base: Option<&str>, text: &str, force: bool) -> Result<()> {
    if !NOTES.contains(&file) {
        bail!("{file} is not one of the project's notes.");
    }
    let n = notes(ws, true)?;
    match (base, existing(&n, file)) {
        (None, Err(_)) => put(&fresh(&n, file)?, text.as_bytes(), 0o600, RENAME_EXCL),
        (b, _) => save(&n, file, Some(b.unwrap_or("")), text, force),
    }
}

/// One click on a todo or a plan item.
pub fn change_list(ws: &Workspace, file: &str, op: &str, line: Option<usize>, expect: &str, value: &str) -> Result<()> {
    if !["tracker.md", "todos.md"].contains(&file) {
        bail!("{file} is not a list.");
    }
    let _one = ONE.lock().unwrap_or_else(|p| p.into_inner());
    let n = notes(ws, false).ok();
    let old = match &n { Some(n) if existing(n, file).is_ok() => Some(read_text(n, file)?), _ => None };
    let start = if file == "todos.md" { "# Todos\n\n" } else { "# Tracker\n\n" };
    let new = edit_list(old.as_deref().unwrap_or(start), op, line, expect, value)?;
    save_note(ws, file, old.as_deref(), &new, false)
}

// ------------------------------------------------------------------------------------------------- templates

/// Starter notes to give a new project: `<home>/templates/<name>/` holding some of NOTES. "Starter" is built in.
#[derive(Debug, Serialize, PartialEq)]
pub struct Template { pub name: String, pub files: Vec<String>, pub builtin: bool }

pub const STARTER: &str = "Starter";
const STARTER_NOTES: &[(&str, &str)] = &[
    ("brief.md", "# Brief\n\nWhat this project is, who it is for, and the rules every session should know.\n"),
    ("plan.md", "# Plan\n\n## Goal\n\n## Approach\n\n## Open questions\n"),
    ("todos.md", "# Todos\n\n"),
];

/// A template's name: one plain line, not a path, not hidden, not the built-in one's.
fn template_name(name: &str) -> Result<String> {
    let n = one_line(name, 60, "A template name")?;
    if n.is_empty() || n.contains('/') || n.starts_with('.') || n.eq_ignore_ascii_case(STARTER) || is_git(&n) {
        bail!("Give the template a name of your own, without / and not starting with a dot.");
    }
    Ok(n)
}

/// The templates folder, real and not a link; made when `create`.
fn templates_dir(home: &Path, create: bool) -> Result<PathBuf> {
    let want = home.canonicalize()?.join("templates");
    if create && fs::symlink_metadata(&want).is_err() {
        fs::DirBuilder::new().mode(0o700).create(&want)?;
    }
    let real = want.canonicalize().context("There are no templates yet.")?;
    if real != want {
        bail!("The templates folder is a link to another place, so Rinne leaves it alone.");
    }
    Ok(real)
}

pub fn templates(home: &Path) -> Vec<Template> {
    let mut out = vec![Template { name: STARTER.into(), files: STARTER_NOTES.iter().map(|(f, _)| f.to_string()).collect(), builtin: true }];
    let Ok(dir) = templates_dir(home, false) else { return out };
    let mut mine: Vec<Template> = tree(&dir, "").unwrap_or_default().into_iter().filter(|n| n.dir && template_name(&n.name).is_ok()).map(|n| Template {
        files: NOTES.iter().filter(|f| existing(&dir, &format!("{}/{f}", n.name)).is_ok_and(|p| p.is_file())).map(|f| f.to_string()).collect(),
        name: n.name, builtin: false,
    }).collect();
    mine.sort_by_key(|t| t.name.to_lowercase());
    out.extend(mine);
    out
}

/// The project's notes that exist, as a new template. Never replaces one.
pub fn save_template(home: &Path, ws: &Workspace, name: &str) -> Result<Vec<String>> {
    let name = template_name(name)?;
    let src = notes(ws, false).context("This project has no notes yet. Write a brief, plan or todos first.")?;
    let have: Vec<(&str, String)> = NOTES.iter().filter_map(|f| Some((*f, read_text(&src, f).ok()?))).collect();
    if have.is_empty() {
        bail!("This project has no notes yet. Write a brief, plan or todos first.");
    }
    let dir = templates_dir(home, true)?;
    mkdir_safe(&fresh(&dir, &name).map_err(|_| anyhow::anyhow!("There is already a template named {name}."))?)?;
    let t = existing(&dir, &name)?;
    for (f, text) in &have {
        put(&t.join(f), text.as_bytes(), 0o600, RENAME_EXCL)?;
    }
    Ok(have.into_iter().map(|(f, _)| f.to_owned()).collect())
}

/// Write the template's notes the project does not have yet; ones it has are left as they are. Returns what was written.
pub fn apply_template(home: &Path, ws: &Workspace, name: &str) -> Result<Vec<String>> {
    let files: Vec<(String, String)> = if name == STARTER {
        STARTER_NOTES.iter().map(|(f, t)| (f.to_string(), t.to_string())).collect()
    } else {
        let name = template_name(name)?;
        let dir = templates_dir(home, false).with_context(|| format!("There is no template named {name}."))?;
        existing(&dir, &name).with_context(|| format!("There is no template named {name}."))?;
        NOTES.iter().filter_map(|f| Some((f.to_string(), read_text(&dir, &format!("{name}/{f}")).ok()?))).collect()
    };
    let have = read_notes(ws).have;
    let mut wrote = vec![];
    for (f, text) in files.into_iter().filter(|(f, _)| !have.contains(f)) {
        save_note(ws, &f, None, &text, false)?;
        wrote.push(f);
    }
    Ok(wrote)
}

/// The folder to give macOS's Trash for a template you remove. The built-in one cannot be.
pub fn template_path(home: &Path, name: &str) -> Result<PathBuf> {
    own(&templates_dir(home, false)?, &template_name(name)?)
}

/// What a session of this project is told when it starts: "" while the project has no notes, tracks or folders.
/// `write_also`: what the session was given to write without asking (RINNE_WRITE_ALSO).
pub fn brief(ws: &Workspace, session: &str, write_also: &str) -> String {
    let Ok(st) = state(ws) else { return String::new() };
    let mut s = String::new();
    if let Ok(dir) = notes(ws, false) {
        let cap = |t: String, n: usize| if t.chars().count() > n { t.chars().take(n).collect::<String>() + "\n(shortened; read the file for the rest)" } else { t };
        s += &format!(
            "Project notes for every session are in {}: brief.md (what the project is), plan.md (the plan), tracker.md (phases as `## Phase N: title` \
             with `- [ ]` items), todos.md, memory.md (facts worth keeping), added-files/ (files the user gave). Read the ones that matter for your task. \
             Tick an item in tracker.md or todos.md when it is really finished, add new work you find to todos.md, and add lasting facts to memory.md. \
             Do not change brief.md or plan.md unless the user asks. {}\n",
            dir.display(),
            if st.free_notes && Path::new(write_also) == dir { "You may change plan.md, tracker.md, todos.md and memory.md there without approval; anything else there waits for it." } else { "Changes there may wait for the user's approval." }
        );
        let b = note(ws, "brief.md");
        if !b.trim().is_empty() {
            s += &format!("Project brief:\n{}\n", cap(b.trim().to_owned(), 4000));
        }
        let ph = phases(&note(ws, "tracker.md"));
        let (n, m) = (ph.iter().flat_map(|p| &p.items).filter(|i| i.done).count(), ph.iter().map(|p| p.items.len()).sum::<usize>());
        if m > 0 {
            s += &format!("Plan progress: {n} of {m} items done.\n");
        }
    }
    if let Some(p) = st.links.get(session) {
        s += &format!("You were started for this phase of the plan: {p}\n");
    }
    let track = ws.registry().ok().and_then(|r| r.sessions.into_iter().find(|x| x.name == session)).map(|x| x.track).unwrap_or_default();
    if let Some(t) = st.tracks.iter().find(|t| !t.folder.is_empty() && t.name == track) {
        s += &format!("Your track's folder: {}\n", t.folder);
    }
    // Attached folders are given to the project's own sessions, not to bots.
    let bot = ws.dir.parent().and_then(Path::parent).is_some_and(|home| crate::insight::is_bot(home, &ws.slug, session));
    if !bot && !st.folders.is_empty() {
        s += &format!("The user attached these other folders to the project; changes there wait for approval: {}\n", st.folders.iter().map(|f| f.display().to_string()).collect::<Vec<_>>().join(", "));
    }
    s
}

#[derive(Debug, Serialize)]
pub struct Recent { pub root: String, pub rel: String, pub at_ms: i64 }

/// The files sessions (and you, in the repo) changed last.
pub fn recent(ws: &Workspace) -> Vec<Recent> {
    let mut lists: Vec<(String, Vec<String>)> = ws.active().unwrap_or_default().into_iter().map(|s| (format!("session:{}", s.name), ws.changes(&s.name).unwrap_or_default())).collect();
    lists.push(("repo".into(), repo_info("repo", &ws.repo, false).changes.into_iter().map(|c| c.1).collect()));
    let mut out = vec![];
    for (name, files) in lists {
        let Ok(r) = root(ws, &name) else { continue };
        for rel in files {
            let Ok(m) = existing(&r, &rel).and_then(|p| Ok(fs::metadata(p)?)) else { continue };
            if m.is_file() {
                out.push(Recent { root: name.clone(), rel, at_ms: crate::insight::modified_ms(&m) });
            }
        }
    }
    out.sort_by_key(|r| std::cmp::Reverse(r.at_ms));
    out.truncate(12);
    out
}

// ----------------------------------------------------------------------------------------------------- tasks

/// VS Code's tasks.json allows comments and trailing commas.
pub fn strip_jsonc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    let mut text = false;
    while let Some(c) = it.next() {
        if text {
            out.push(c);
            if c == '\\' { out.extend(it.next()); } else if c == '"' { text = false; }
        } else if c == '"' {
            text = true;
            out.push(c);
        } else if c == '/' && it.peek() == Some(&'/') {
            while it.peek().is_some_and(|c| *c != '\n') { it.next(); }
        } else if c == '/' && it.peek() == Some(&'*') {
            it.next();
            let mut last = ' ';
            for c in it.by_ref() {
                if last == '*' && c == '/' { break; }
                last = c;
            }
            out.push(' ');
        } else if c == '}' || c == ']' {
            let keep = out.trim_end().len();
            if out[..keep].ends_with(',') { out.truncate(keep - 1); }
            out.push(c);
        } else {
            out.push(c);
        }
    }
    out
}

#[derive(Debug, Clone, Serialize)]
pub struct Task {
    pub label: String,
    /// The exact shell line.
    pub line: String,
    pub cwd: String,
    pub env: BTreeMap<String, String>,
    /// Why Rinne cannot run it; "" = it can.
    pub problem: String,
}

impl Task {
    /// Everything that decides what runs: shown before the first run, and again when any of it changes.
    pub fn text(&self) -> String {
        let mut s = format!("{}\n\nin {}", self.line, self.cwd);
        for (k, v) in &self.env {
            s += &format!("\nwith {k}={v}");
        }
        s
    }
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// The repo's `.vscode/tasks.json`, read through the same path checks as any file. No file = no tasks.
pub fn tasks(ws: &Workspace, user_home: &Path) -> Result<Vec<Task>> {
    let repo = root(ws, "repo")?;
    if fs::symlink_metadata(repo.join(".vscode/tasks.json")).is_err() {
        return Ok(vec![]);
    }
    let v: Value = serde_json::from_str(&strip_jsonc(&read_text(&repo, ".vscode/tasks.json")?)).map_err(|e| anyhow::anyhow!(".vscode/tasks.json cannot be read: {e}"))?;
    Ok(v["tasks"].as_array().into_iter().flatten().filter(|t| t["hide"] != true).map(|t| task(t, &v, &repo, user_home)).collect())
}

fn task(t: &Value, file: &Value, repo: &Path, user_home: &Path) -> Task {
    let mac = &t["osx"];
    let pick = |k: &str| [&mac[k], &t[k], &file["osx"][k], &file[k]].into_iter().find(|v| !v.is_null()).cloned().unwrap_or(Value::Null);
    let opt = |k: &str| [&mac["options"][k], &t["options"][k], &file["options"][k]].into_iter().find(|v| !v.is_null()).cloned().unwrap_or(Value::Null);
    let word = |v: &Value| v.as_str().or(v["value"].as_str()).map(str::to_owned);
    let mut problem = String::new();
    let mut fill = |s: String| {
        let out = s.replace("${workspaceFolder}", &repo.to_string_lossy()).replace("${workspaceRoot}", &repo.to_string_lossy()).replace("${cwd}", &repo.to_string_lossy())
            .replace("${workspaceFolderBasename}", &name_of(repo)).replace("${userHome}", &user_home.to_string_lossy()).replace("${pathSeparator}", "/").replace("${/}", "/");
        // ${VAR} with capitals is the shell's own; anything else VS Code would fill in or ask for.
        if let Some(i) = out.find("${") {
            let name: String = out[i + 2..].chars().take_while(|c| *c != '}').collect();
            if name.contains(':') || name.chars().next().is_some_and(|c| c.is_ascii_lowercase()) {
                problem = format!("It uses ${{{name}}}, which only VS Code can fill in.");
            }
        }
        out
    };
    let label = word(&t["label"]).or_else(|| word(&t["taskName"])).unwrap_or_default();
    let kind = pick("type").as_str().unwrap_or("process").to_owned();
    let command = word(&pick("command")).map(&mut fill).unwrap_or_default();
    let args: Vec<String> = pick("args").as_array().into_iter().flatten().filter_map(word).map(&mut fill).collect();
    let quoted = |c: &str| if kind == "process" || (!args.is_empty() && c.contains(char::is_whitespace)) { sh_quote(c) } else { c.to_owned() };
    let mut line = quoted(&command);
    for a in &args {
        line += &format!(" {}", sh_quote(a));
    }
    let env: BTreeMap<String, String> = opt("env").as_object().into_iter().flatten().filter_map(|(k, v)| Some((k.clone(), fill(v.as_str()?.to_owned())))).collect();
    let wanted = opt("cwd").as_str().map(|c| fill(c.to_owned())).unwrap_or_default();
    let cwd = repo.join(&wanted).canonicalize().ok().filter(|p| p.starts_with(repo) && p.is_dir());
    if problem.is_empty() {
        if label.is_empty() || label.len() > 200 || label.chars().any(char::is_control) { problem = "It has no usable label.".into(); }
        else if !["shell", "process"].contains(&kind.as_str()) { problem = format!("Rinne runs shell and process tasks; this one is {kind}."); }
        else if command.trim().is_empty() { problem = "It has no command.".into(); }
        else if line.contains('\0') || line.chars().any(|c| c.is_control() && c != '\n' && c != '\t') { problem = "Its command has characters that cannot be shown.".into(); }
        else if !t["dependsOn"].is_null() { problem = "It depends on other tasks, which Rinne does not run for you.".into(); }
        else if cwd.is_none() { problem = format!("Its folder ({wanted}) is not inside the repo."); }
        else if env.keys().any(|k| k.is_empty() || !k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') || k.starts_with(|c: char| c.is_ascii_digit())) { problem = "It sets a variable with a name a shell cannot use.".into(); }
    }
    Task { label, line, cwd: cwd.unwrap_or_else(|| repo.to_path_buf()).to_string_lossy().into_owned(), env, problem }
}

/// Its terminal: at most 32 letters, no "--" (that marks a session), the same for the same project and label.
pub fn task_terminal(slug: &str, label: &str) -> String {
    let mut x: u64 = 0xcbf29ce484222325; // FNV-1a
    for b in slug.bytes().chain([0]).chain(label.bytes()) { x ^= b as u64; x = x.wrapping_mul(0x100000001b3); }
    let s = crate::bots::slugify(label);
    format!("task-{}-{:010x}", s.chars().take(14).collect::<String>().trim_end_matches('-'), x & 0xff_ffff_ffff).replace("--", "-")
}

/// May this task run? Ok(true) = its exact text was accepted before. A matching `accepted` is remembered now.
pub fn accept_task(ws: &Workspace, t: &Task, accepted: Option<&str>) -> Result<bool> {
    let text = t.text();
    if state(ws)?.tasks_ok.get(&t.label) == Some(&text) {
        return Ok(true);
    }
    if accepted != Some(text.as_str()) {
        return Ok(false);
    }
    change(ws, |s| { s.tasks_ok.insert(t.label.clone(), text); Ok(true) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    struct Fix { _t: tempfile::TempDir, base: PathBuf, home: PathBuf, user: PathBuf, ws: Workspace }

    fn fix() -> Fix {
        let t = tempfile::tempdir().unwrap();
        let base = t.path().canonicalize().unwrap();
        let (home, user, repo) = (base.join("rinne"), base.join("user"), base.join("lantern"));
        for d in [&home, &user, &repo.join("src")] { fs::create_dir_all(d).unwrap(); }
        fs::write(repo.join("README.md"), "one\ntwo\n").unwrap();
        fs::write(repo.join("src/a.rs"), "fn a() {}\n").unwrap();
        crate::workspace::init_repo(&repo).unwrap();
        let ws = Workspace::open_or_create(&home, &repo).unwrap();
        ws.new_session("upload-bug", "Fix it").unwrap();
        Fix { base, home, user, ws, _t: t }
    }
    impl Fix {
        fn root(&self, n: &str) -> PathBuf { root(&self.ws, n).unwrap() }
    }

    /// Every command that takes a path, so each bad path is tried on all of them.
    fn all(root: &Path, rel: &str) -> Vec<(&'static str, bool)> {
        vec![
            ("read", read_text(root, rel).is_ok()),
            ("open", open(root, rel).is_ok()),
            ("save", save(root, rel, Some("x"), "PWNED", true).is_ok()),
            ("new file", save(root, rel, None, "PWNED", false).is_ok()),
            ("new folder", new_folder(root, rel).is_ok()),
            ("rename from", rename(root, rel, "moved").is_ok()),
            ("rename to", rename(root, "README.md", rel).is_ok()),
            ("trash", trash_path(root, rel).is_ok()),
            ("tree", tree(root, rel).is_ok()),
        ]
    }

    #[test]
    fn paths_that_leave_the_root_or_reach_git_are_refused_by_every_command() {
        let f = fix();
        let out = f.base.join("outside");
        fs::create_dir_all(&out).unwrap();
        fs::write(out.join("secret.txt"), "secret").unwrap();
        for n in ["repo", "session:upload-bug"] {
            let r = f.root(n);
            let secret = out.join("secret.txt").to_string_lossy().into_owned();
            for rel in ["../outside/secret.txt", "src/../../outside/secret.txt", &secret, "/etc/hosts", "src/..", "..", "a\nb", "a\0b",
                ".git", ".GIT", ".Git/config", ".git/hooks/pre-commit", "src/.gIt", ".g\u{200c}it/config", ".git./x", ".git /x"] {
                for (what, ok) in all(&r, rel) {
                    assert!(!ok, "{what} {rel:?} in {n} was allowed");
                }
            }
            assert_eq!(fs::read_to_string(out.join("secret.txt")).unwrap(), "secret");
            assert_eq!(fs::read_to_string(r.join("README.md")).unwrap(), "one\ntwo\n");
            assert!(trash_path(&r, "").is_err() && rename(&r, "", "x").is_err() && rename(&r, ".", "x").is_err(), "never the whole folder");
        }
    }

    #[test]
    fn links_out_are_refused_and_links_in_work() {
        let f = fix();
        let r = f.root("session:upload-bug");
        let out = f.base.join("outside");
        fs::create_dir_all(&out).unwrap();
        fs::write(out.join("secret.txt"), "secret").unwrap();
        symlink(&out, r.join("dirlink")).unwrap();
        symlink(out.join("secret.txt"), r.join("filelink")).unwrap();
        symlink(out.join("not-yet"), r.join("dangling")).unwrap();
        symlink(f.ws.repo.join(".git"), r.join("gitlink")).unwrap();
        symlink(r.join(".git"), r.join("gitfile")).unwrap();
        symlink("README.md", r.join("inner")).unwrap();
        for rel in ["dirlink/secret.txt", "dirlink/new.txt", "gitlink/config", "gitlink/new"] {
            for (what, ok) in all(&r, rel) { assert!(!ok, "{what} {rel}"); }
        }
        for rel in ["filelink", "dangling", "gitfile"] {
            assert!(read_text(&r, rel).is_err() && save(&r, rel, Some("x"), "P", true).is_err() && save(&r, rel, None, "P", false).is_err() && new_folder(&r, rel).is_err(), "{rel}");
        }
        assert!(!out.join("not-yet").exists() && !out.join("new.txt").exists());
        assert_eq!(trash_path(&r, "filelink").unwrap(), r.join("filelink"), "trashing a link moves the link, never its target");
        assert_eq!(read_text(&r, "inner").unwrap(), "one\ntwo\n");
        let names: Vec<String> = tree(&r, "").unwrap().into_iter().map(|n| n.name).collect();
        assert_eq!(names, ["src", "inner", "README.md"], "links out and .git are not listed");
    }

    #[test]
    fn a_folder_swapped_for_a_link_after_the_check_is_refused_by_macos() {
        let f = fix();
        let r = f.root("repo");
        let out = f.base.join("outside");
        fs::create_dir_all(&out).unwrap();
        fs::write(out.join("a.rs"), "theirs").unwrap();
        let file = existing(&r, "src/a.rs").unwrap();
        let new = fresh(&r, "src/new.rs").unwrap();
        fs::rename(r.join("src"), r.join("src-real")).unwrap();
        symlink(&out, r.join("src")).unwrap(); // the swap, after both checks passed
        assert!(open_plain(&file).is_err());
        assert!(put(&file, b"PWNED", 0o644, 0).is_err());
        assert!(put(&new, b"PWNED", 0o644, RENAME_EXCL).is_err());
        assert!(mkdir_safe(&new).is_err());
        assert!(rename_safe(&r.join("README.md"), &new, RENAME_EXCL).is_err() && rename_safe(&file, &r.join("b"), RENAME_EXCL).is_err());
        assert_eq!(fs::read_dir(&out).unwrap().count(), 1);
        assert_eq!(fs::read_to_string(out.join("a.rs")).unwrap(), "theirs");
    }

    #[test]
    fn a_copy_or_notes_folder_that_is_a_link_is_not_a_root() {
        let f = fix();
        let copy = f.ws.session("upload-bug").copy;
        fs::rename(&copy, copy.with_file_name("real")).unwrap();
        symlink(&f.user, &copy).unwrap();
        assert!(root(&f.ws, "session:upload-bug").is_err());
        symlink(&f.user, notes_dir(&f.ws)).unwrap();
        assert!(root(&f.ws, "notes").is_err() && save_note(&f.ws, "todos.md", None, "x", false).is_err());
        for n in ["session:../x", "session:", "session:upload-bug/../..", "folder:0", "folder:-1", "", "vault"] {
            assert!(root(&f.ws, n).is_err(), "{n}");
        }
        assert_eq!(fs::read_dir(&f.user).unwrap().count(), 0);
    }

    #[test]
    fn saving_keeps_the_mode_and_never_loses_someone_elses_change() {
        let f = fix();
        let r = f.root("repo");
        fs::set_permissions(r.join("src/a.rs"), fs::Permissions::from_mode(0o755)).unwrap();
        save(&r, "src/a.rs", Some("fn a() {}\n"), "fn b() {}\n", false).unwrap();
        assert_eq!(fs::metadata(r.join("src/a.rs")).unwrap().permissions().mode() & 0o777, 0o755);
        let e = save(&r, "src/a.rs", Some("fn a() {}\n"), "mine", false).unwrap_err().to_string();
        assert!(e.starts_with(CHANGED), "{e}");
        save(&r, "src/a.rs", Some("fn a() {}\n"), "mine", true).unwrap();
        assert_eq!(read_text(&r, "src/a.rs").unwrap(), "mine");
        save(&r, "src/new.rs", None, "n", false).unwrap();
        assert!(save(&r, "src/new.rs", None, "again", false).is_err() && save(&r, "README.md", None, "again", false).is_err());
        new_folder(&r, "docs").unwrap();
        rename(&r, "src/new.rs", "docs/new.rs").unwrap();
        assert!(rename(&r, "docs/new.rs", "README.md").is_err(), "a rename never replaces a file");
        assert_eq!(fs::read_to_string(r.join("README.md")).unwrap(), "one\ntwo\n");
        fs::write(r.join("bin"), [0xff, 0xfe, 0x00]).unwrap();
        assert!(read_text(&r, "bin").is_err());
        assert!(!fs::read_dir(r.join("src")).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains(".tmp")));
        let fifo = std::process::Command::new("mkfifo").arg(r.join("pipe")).status().unwrap();
        assert!(fifo.success() && open(&r, "pipe").is_err(), "a pipe neither opens nor hangs");
    }

    #[test]
    fn printed_paths_are_found_only_inside_the_project() {
        let f = fix();
        let copy = f.root("session:upload-bug");
        let at = |t: &str| locate(&f.ws, "upload-bug", t).ok();
        let here = |r: &str| Some(("session:upload-bug".to_string(), r.to_string()));
        assert_eq!(at("src/a.rs"), here("src/a.rs"));
        assert_eq!(at("./README.md"), here("README.md"));
        assert_eq!(at(&copy.join("src/a.rs").to_string_lossy()), here("src/a.rs"));
        assert_eq!(at(&f.ws.repo.join("README.md").to_string_lossy()), Some(("repo".into(), "README.md".into())));
        for bad in ["/etc/hosts", "../../../registry.json", "src", ".git/config", "nope.rs"] { assert_eq!(at(bad), None, "{bad}"); }
    }

    #[test]
    fn git_state_and_diffs_are_read_exactly() {
        let f = fix();
        let r = f.root("session:upload-bug");
        fs::write(r.join("README.md"), "one\n2\n").unwrap();
        fs::write(r.join("new \"file\".txt"), "x\ny\n").unwrap();
        let d = diff(&f.ws, "session:upload-bug", "README.md").unwrap();
        assert!(d.patch.contains("\n-two\n+2\n") && d.against.contains("main"), "{d:?}");
        assert_eq!(diff(&f.ws, "session:upload-bug", "new \"file\".txt").unwrap().patch, "@@ -0,0 +1,2 @@\n+x\n+y\n");
        assert_eq!(diff(&f.ws, "session:upload-bug", "src/a.rs").unwrap().patch, "");
        assert!(diff(&f.ws, "session:upload-bug", "../x").is_err());
        crate::workflow::git(&r, &["add", "-A"]).unwrap();
        crate::workflow::git(&r, &["mv", "src/a.rs", "src/b.rs"]).unwrap();
        let i = repo_info("x", &r, true);
        assert_eq!(i.branch.as_deref(), Some("rinne/upload-bug"));
        let mut paths: Vec<&str> = i.changes.iter().map(|c| c.1.as_str()).collect();
        paths.sort();
        assert_eq!(paths, ["README.md", "new \"file\".txt", "src/b.rs"], "a rename shows its new name once");
        assert!(i.commits.len() == 1 && i.branches.iter().any(|b| b.name == "main"));
        assert_eq!(repo_info("x", &f.user, true).branch, None);
        assert_eq!(find(&r, "SRC b"), ["src/b.rs"]);
        assert!(recent(&f.ws).iter().any(|x| x.rel == "README.md" && x.root == "session:upload-bug"));
    }

    const TRACKER: &str = "# Tracker\n\n- [ ] loose\n## Phase 1: Read\n- [x] one\n  - [ ] two\ntext\n```\n- [ ] not an item\n## not a phase\n```\n## Phase 2: Write\n";

    #[test]
    fn phases_parse_and_one_click_changes_one_line() {
        let p = phases(TRACKER);
        assert_eq!(p.iter().map(|p| (p.title.as_str(), p.items.len())).collect::<Vec<_>>(), [("", 1), ("Phase 1: Read", 2), ("Phase 2: Write", 0)]);
        assert!(p[1].items[0].done && !p[1].items[1].done);
        let l = p[1].items[1].line;
        let t = edit_list(TRACKER, "tick", Some(l), "two", "").unwrap();
        assert!(t.contains("\n  - [x] two\n") && t.lines().count() == TRACKER.lines().count());
        assert!(edit_list(&t, "tick", Some(l), "two", "").unwrap().contains("\n  - [ ] two\n"));
        assert!(edit_list(TRACKER, "edit", Some(l), "two", "2\nnew").unwrap().contains("\n  - [ ] 2 new\n"));
        assert!(!edit_list(TRACKER, "remove", Some(l), "two", "").unwrap().contains("two"));
        assert!(edit_list(TRACKER, "add", Some(p[1].line), "Phase 1: Read", "three").unwrap().contains("- [ ] two\n- [ ] three\ntext"));
        assert!(edit_list(TRACKER, "add", Some(p[2].line), "Phase 2: Write", "w").unwrap().ends_with("## Phase 2: Write\n- [ ] w\n"));
        assert!(edit_list(TRACKER, "add", None, "", "last").unwrap().ends_with("- [ ] last\n"));
        assert!(edit_list(TRACKER, "tick", Some(l), "other text", "").is_err(), "the line changed since it was shown");
        assert!(edit_list(TRACKER, "tick", Some(999), "two", "").is_err() && edit_list(TRACKER, "add", None, "", "  ").is_err());
    }

    #[test]
    fn notes_are_made_when_needed_and_told_to_sessions() {
        let f = fix();
        assert!(!notes_dir(&f.ws).exists());
        assert_eq!(brief(&f.ws, "upload-bug", ""), "");
        assert!(read_notes(&f.ws).have.is_empty() && !notes_dir(&f.ws).exists(), "looking makes nothing");
        change_list(&f.ws, "todos.md", "add", None, "", "Buy milk").unwrap();
        assert_eq!(read_notes(&f.ws).todos[0].text, "Buy milk");
        save_note(&f.ws, "brief.md", None, "We build lanterns.", false).unwrap();
        save_note(&f.ws, "tracker.md", None, TRACKER, false).unwrap();
        assert!(save_note(&f.ws, "brief.md", Some("stale"), "x", false).is_err());
        assert!(save_note(&f.ws, "../registry.json", None, "x", true).is_err() && change_list(&f.ws, "brief.md", "add", None, "", "x").is_err());
        assert_eq!(fs::metadata(notes_dir(&f.ws).join("brief.md")).unwrap().permissions().mode() & 0o777, 0o600);
        change(&f.ws, |s| { s.links.insert("upload-bug".into(), "Phase 1: Read".into()); Ok(()) }).unwrap();
        set_track(&f.ws, "", "Uploads", "src").unwrap();
        f.ws.set_track("upload-bug", "Uploads").unwrap();
        let b = brief(&f.ws, "upload-bug", "");
        for want in ["We build lanterns.", "1 of 3 items", "Phase 1: Read", "tracker.md", "folder: src"] { assert!(b.contains(want), "{want} not in {b}"); }
        save_note(&f.ws, "brief.md", Some("We build lanterns."), &"long ".repeat(3000), false).unwrap();
        assert!(brief(&f.ws, "x", "").len() < 6000, "a long brief is shortened");
        // "May wait for approval" unless the switch is on and this session was started with it.
        let dir = notes(&f.ws, false).unwrap().to_string_lossy().into_owned();
        let asks = |also: &str| { let b = brief(&f.ws, "upload-bug", also); assert_ne!(b.contains("may wait"), b.contains("without approval")); b.contains("may wait") };
        assert!(asks("") && asks(&dir));
        change(&f.ws, |s| { s.free_notes = true; Ok(()) }).unwrap();
        assert!(asks("") && asks("/somewhere/else") && !asks(&dir));
        // Attached folders are told to sessions, not to bots.
        change(&f.ws, |s| { s.folders.push(f.base.join("other")); Ok(()) }).unwrap();
        let b = crate::bots::Bot { slug: "helper".into(), name: "Helper".into(), role: "Helps".into(), job: "Help".into(), repo: f.ws.repo.to_string_lossy().into_owned(), ..Default::default() };
        crate::bots::save(&f.home, &b, None, true).unwrap();
        let name = crate::bots::session_base(&f.ws.slug, "helper");
        assert!(crate::insight::is_bot(&f.home, &f.ws.slug, &name) && !crate::insight::is_bot(&f.home, &f.ws.slug, "upload-bug"));
        assert!(brief(&f.ws, "upload-bug", "").contains("attached these") && !brief(&f.ws, &name, "").contains("attached these"));
    }

    #[test]
    fn tracks_rename_with_their_sessions() {
        let f = fix();
        set_track(&f.ws, "", "Uploads", "src/").unwrap();
        f.ws.set_track("upload-bug", "Uploads").unwrap();
        assert!(set_track(&f.ws, "", "Uploads", "").is_err() && set_track(&f.ws, "", "Bad", "../x").is_err());
        set_track(&f.ws, "Uploads", "Files", "src").unwrap();
        let track = || f.ws.registry().unwrap().sessions[0].track.clone();
        assert_eq!(track(), "Files");
        set_track(&f.ws, "Files", "", "").unwrap();
        assert!(track().is_empty() && state(&f.ws).unwrap().tracks.is_empty());
        fs::write(state_path(&f.ws), "{").unwrap();
        assert!(set_label(&f.ws, "x").is_err(), "never overwrites a file it could not read");
    }

    #[test]
    fn notes_are_free_only_when_turned_on_and_real() {
        let f = fix();
        assert!(!state(&f.ws).unwrap().free_notes && free_notes_dir(&f.ws).unwrap().is_none());
        assert!(fs::symlink_metadata(notes_dir(&f.ws)).is_err(), "off makes nothing");
        change(&f.ws, |s| { s.free_notes = true; Ok(()) }).unwrap();
        assert_eq!(free_notes_dir(&f.ws).unwrap().unwrap(), f.ws.dir.canonicalize().unwrap().join("project"));
        change(&f.ws, |s| { s.free_notes = false; Ok(()) }).unwrap();
        assert!(free_notes_dir(&f.ws).unwrap().is_none());
        change(&f.ws, |s| { s.free_notes = true; Ok(()) }).unwrap();
        fs::remove_dir(notes_dir(&f.ws)).unwrap();
        symlink(&f.base, notes_dir(&f.ws)).unwrap();
        assert!(free_notes_dir(&f.ws).is_err(), "a link is never opened up");
    }

    #[test]
    fn attached_folders_and_added_files_keep_private_places_out() {
        let f = fix();
        let other = f.base.join("other");
        fs::create_dir_all(&other).unwrap();
        for d in [".ssh", ".claude/plans", "Library"] { fs::create_dir_all(f.user.join(d)).unwrap(); }
        fs::write(f.user.join(".ssh/id"), "k").unwrap();
        let att = |p: &Path| attach(&f.ws, &f.home, &f.user, p);
        for bad in [Path::new("/"), &f.user, &f.user.join(".ssh"), &f.home, &f.home.join("workspaces"), &f.ws.repo, &f.base.join("nope"), &f.base] {
            assert!(att(bad).is_err(), "{}", bad.display());
        }
        att(&other).unwrap();
        assert!(att(&other).is_err());
        assert_eq!(add_dir_args(&f.ws), ["--add-dir".to_string(), other.to_string_lossy().into_owned()]);
        assert_eq!(root(&f.ws, "folder:0").unwrap(), other);
        assert_eq!(repos(&f.ws, false).unwrap().len(), 2);
        fs::write(other.join("a.txt"), "1").unwrap();
        fs::write(other.join(".env.local"), "S=1").unwrap();
        let add = |p: PathBuf| add_file(&f.ws, &f.home, &f.user, &p);
        assert_eq!(add(other.join("a.txt")).unwrap(), "a.txt");
        assert_eq!(add(other.join("a.txt")).unwrap(), "a 2.txt", "never replaces one");
        symlink(f.user.join(".ssh/id"), other.join("innocent")).unwrap();
        for bad in [other.join("innocent"), other.join(".env.local"), f.user.join(".ssh/id"), other.clone(), f.home.join("workspaces/lantern/registry.json")] {
            assert!(add(bad.clone()).is_err(), "{}", bad.display());
        }
        assert_eq!(read_notes(&f.ws).added, ["a 2.txt", "a.txt"]);
        assert_eq!(add_bytes(&f.ws, "a.txt", b"x").unwrap(), "a 3.txt");
        assert_eq!(add_bytes(&f.ws, "../../x/shot.png", b"x").unwrap(), "xshot.png", "no folder in a pasted name");
        assert_eq!(add_bytes(&f.ws, "\n", b"x").unwrap(), "pasted");
        assert_eq!(add_bytes(&f.ws, ".env", b"x").unwrap(), "env", "never a hidden file");
        fs::rename(&other, f.base.join("moved")).unwrap();
        symlink(&f.user, &other).unwrap();
        assert!(root(&f.ws, "folder:0").is_err() && add_dir_args(&f.ws).is_empty(), "swapped for a link");
        unattach(&f.ws, &other).unwrap();
        assert_eq!(repos(&f.ws, false).unwrap().len(), 1);
    }

    #[test]
    fn tasks_are_read_with_comments_and_run_only_as_accepted() {
        let f = fix();
        let dir = f.ws.repo.join(".vscode");
        assert!(tasks(&f.ws, &f.user).unwrap().is_empty());
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("tasks.json"), r#"{
            // a comment with "quotes" and a , comma
            "version": "2.0.0", /* block */
            "tasks": [
                {"label": "test", "type": "shell", "command": "npm", "args": ["run", "it's", {"value": "a b", "quoting": "escape"},], "options": {"cwd": "${workspaceFolder}/src", "env": {"CI": "1"}}},
                {"label": "line", "type": "shell", "command": "echo \"http://x\" // not a comment && ls"},
                {"label": "proc", "type": "process", "command": "/bin/my tool", "args": ["$HOME; rm"]},
                {"label": "mac", "type": "shell", "command": "dir", "osx": {"command": "ls ${HOME}"}},
                {"label": "ask", "type": "shell", "command": "echo ${input:x}"},
                {"label": "npm", "type": "npm", "script": "x"},
                {"label": "out", "type": "shell", "command": "ls", "options": {"cwd": "../.."}},
                {"label": "dep", "type": "shell", "command": "ls", "dependsOn": "test"},
                {"label": "badenv", "type": "shell", "command": "ls", "options": {"env": {"A B": "1"}}},
            ],
        }"#).unwrap();
        let t = tasks(&f.ws, &f.user).unwrap();
        let get = |l: &str| t.iter().find(|t| t.label == l).unwrap();
        assert_eq!(get("test").line, r"npm 'run' 'it'\''s' 'a b'");
        assert!(get("test").cwd.ends_with("/src") && get("test").env["CI"] == "1" && get("test").problem.is_empty());
        assert_eq!(get("line").line, "echo \"http://x\" // not a comment && ls");
        assert_eq!(get("proc").line, "'/bin/my tool' '$HOME; rm'");
        assert_eq!((get("mac").line.as_str(), get("mac").problem.as_str()), ("ls ${HOME}", ""));
        for l in ["ask", "npm", "out", "dep", "badenv"] { assert!(!get(l).problem.is_empty(), "{l}"); }

        let one = get("test").clone();
        assert!(!accept_task(&f.ws, &one, None).unwrap(), "new: show it first");
        assert!(!accept_task(&f.ws, &one, Some("npm run something else")).unwrap(), "only the text that was shown");
        assert!(accept_task(&f.ws, &one, Some(&one.text())).unwrap());
        assert!(accept_task(&f.ws, &one, None).unwrap(), "unchanged: no question");
        for changed in [Task { line: "npm 'run' 'evil'".into(), ..one.clone() }, Task { cwd: f.ws.repo.to_string_lossy().into(), ..one.clone() }, Task { env: BTreeMap::new(), ..one.clone() }] {
            assert!(!accept_task(&f.ws, &changed, None).unwrap(), "changed: show it again");
        }
        fs::write(dir.join("tasks.json"), "{ nope").unwrap();
        assert!(tasks(&f.ws, &f.user).is_err());
        fs::remove_file(dir.join("tasks.json")).unwrap();
        symlink(f.base.join("evil.json"), dir.join("tasks.json")).unwrap();
        fs::write(f.base.join("evil.json"), r#"{"tasks":[{"label":"x","type":"shell","command":"ls"}]}"#).unwrap();
        assert!(tasks(&f.ws, &f.user).is_err(), "a tasks.json that is a link out of the repo is not read");
    }

    #[test]
    fn templates_are_made_from_a_projects_notes_and_only_fill_what_is_missing() {
        let f = fix();
        assert_eq!(templates(&f.home).iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), [STARTER]);
        assert!(save_template(&f.home, &f.ws, "Mine").is_err(), "no notes yet");
        save_note(&f.ws, "brief.md", None, "# Lantern brief\n", false).unwrap();
        save_note(&f.ws, "todos.md", None, "- [ ] one\n", false).unwrap();
        assert_eq!(save_template(&f.home, &f.ws, " Web app ").unwrap(), ["brief.md", "todos.md"]);
        assert!(save_template(&f.home, &f.ws, "Web app").is_err(), "never replaces one");
        for bad in ["", "../x", "a/b", ".hidden", "starter", ".git", &"x".repeat(61)] {
            assert!(save_template(&f.home, &f.ws, bad).is_err(), "{bad:?}");
        }
        let t = templates(&f.home);
        assert_eq!(t[1], Template { name: "Web app".into(), files: vec!["brief.md".into(), "todos.md".into()], builtin: false });
        let mode = fs::metadata(f.home.join("templates/Web app/brief.md")).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        // Into another project: only what it lacks.
        let repo2 = f.base.join("harbor");
        fs::create_dir_all(&repo2).unwrap();
        fs::write(repo2.join("a"), "").unwrap();
        crate::workspace::init_repo(&repo2).unwrap();
        let ws2 = Workspace::open_or_create(&f.home, &repo2).unwrap();
        save_note(&ws2, "todos.md", None, "- [ ] keep me\n", false).unwrap();
        assert_eq!(apply_template(&f.home, &ws2, "Web app").unwrap(), ["brief.md"]);
        assert_eq!(read_text(&notes(&ws2, false).unwrap(), "todos.md").unwrap(), "- [ ] keep me\n");
        assert_eq!(apply_template(&f.home, &ws2, STARTER).unwrap(), ["plan.md"]);
        assert!(apply_template(&f.home, &ws2, "Nope").is_err() && apply_template(&f.home, &ws2, "../lantern").is_err());
        assert!(template_path(&f.home, STARTER).is_err());
        assert_eq!(template_path(&f.home, "Web app").unwrap(), f.home.join("templates/Web app"));
        // A template that is a link to elsewhere is not read.
        symlink(f.base.join("user"), f.home.join("templates/Linked")).unwrap();
        assert!(apply_template(&f.home, &ws2, "Linked").is_err());
    }

    #[test]
    fn a_file_change_waiting_for_approval_is_shown_only_for_this_projects_files() {
        let f = fix();
        let copy = f.root("session:upload-bug");
        let repo = f.root("repo");
        let at = |p: PathBuf| p.to_string_lossy().into_owned();
        assert_eq!(place(&f.ws, "upload-bug", &at(repo.join("README.md"))).unwrap(), ("repo".into(), "README.md".into(), Some("one\ntwo\n".into())));
        assert_eq!(place(&f.ws, "upload-bug", &at(copy.join("src/new.rs"))).unwrap(), ("session:upload-bug".into(), "src/new.rs".into(), None));
        fs::write(f.base.join("secret.txt"), "s").unwrap();
        symlink(f.base.join("secret.txt"), repo.join("link.txt")).unwrap();
        for bad in [at(f.base.join("secret.txt")), at(repo.join("link.txt")), at(repo.join(".git/config")), "relative.txt".into(), at(repo.join("nofolder/x"))] {
            assert!(place(&f.ws, "upload-bug", &bad).is_err(), "{bad}");
        }
        let e = |o: &str, n: &str, all: bool| serde_json::json!({"old_string": o, "new_string": n, "replace_all": all});
        assert_eq!(proposed("Edit", &e("o", "0", false), Some("foo")).unwrap(), "f0o");
        assert_eq!(proposed("Edit", &e("o", "0", true), Some("foo")).unwrap(), "f00");
        assert!(proposed("Edit", &e("x", "y", false), Some("foo")).is_err());
        assert_eq!(proposed("Edit", &e("", "new", false), None).unwrap(), "new");
        assert_eq!(proposed("MultiEdit", &serde_json::json!({"edits": [e("a", "b", false), e("b", "c", true)]}), Some("ab")).unwrap(), "cc");
        assert_eq!(proposed("Write", &serde_json::json!({"content": "all"}), Some("old")).unwrap(), "all");
        assert!(proposed("Bash", &serde_json::json!({}), None).is_err());
    }

    #[test]
    fn a_folder_renames_whole_and_is_given_to_the_trash_as_itself() {
        let f = fix();
        let r = f.root("repo");
        rename(&r, "src", "code").unwrap();
        assert_eq!(read_text(&r, "code/a.rs").unwrap(), "fn a() {}\n");
        new_folder(&r, "other").unwrap();
        assert!(rename(&r, "code", "other").is_err(), "never replaces a folder");
        assert!(rename(&r, "code", "../out").is_err() && rename(&r, "", "x").is_err());
        symlink(f.base.join("user"), r.join("link")).unwrap();
        assert_eq!(trash_path(&r, "link").unwrap(), r.join("link"), "a link goes, not what it points to");
        assert_eq!(trash_path(&r, "code").unwrap(), r.join("code"));
        assert!(trash_path(&r, "").is_err(), "never the whole root");
    }

    #[test]
    fn quicklook_pictures_office_files_only() {
        let t = tempfile::tempdir().unwrap();
        let txt = t.path().join("a.txt");
        fs::write(&txt, "Page one\n").unwrap();
        let docx = t.path().join("a.docx");
        assert!(std::process::Command::new("/usr/bin/textutil").args(["-convert", "docx", "-output"]).arg(&docx).arg(&txt).status().unwrap().success());
        let png = quicklook(&mut File::open(&docx).unwrap(), "DOCX").unwrap();
        assert!(png.starts_with(b"\x89PNG") && png.len() > 1000);
        assert!(quicklook(&mut File::open(&txt).unwrap(), "txt").is_err(), "not a Quick Look type");
        let n = fs::read_dir(std::env::temp_dir()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&format!("rinne-ql-{}-", std::process::id()))).count();
        assert_eq!(n, 0, "the temp folder is gone");
    }

    #[test]
    fn task_terminals_fit_and_are_never_taken_for_sessions() {
        for (s, l) in [("lantern", "Build & test everything, please"), ("a--b", "--"), ("x", "日本語"), ("y", "a-------------b")] {
            let n = task_terminal(s, l);
            assert!(n.len() <= 32 && !n.contains("--"), "{n}");
        }
        assert_ne!(task_terminal("a", "test"), task_terminal("b", "test"));
        assert_ne!(task_terminal("a", "te st"), task_terminal("a", "te-st"));
    }
}
