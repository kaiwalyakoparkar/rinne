//! Sessions in own copies (spec §4), against a real temporary git repo.
use rinne_core::workspace::{MergeResult, Workspace};
use std::fs;
use std::path::Path;
use std::process::Command;

fn git(dir: &Path, args: &[&str]) -> String {
    let o = Command::new("git").arg("-C").arg(dir).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).output().unwrap();
    assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
    String::from_utf8_lossy(&o.stdout).into_owned()
}

fn repo(root: &Path) -> std::path::PathBuf {
    let r = root.join("lantern");
    fs::create_dir_all(&r).unwrap();
    git(&r, &["init", "-q", "-b", "main"]);
    fs::write(r.join("a.txt"), "one\n").unwrap();
    fs::write(r.join("b.txt"), "two\n").unwrap();
    git(&r, &["add", "-A"]);
    git(&r, &["commit", "-q", "-m", "start"]);
    r
}

#[test]
fn sessions_get_own_copies_and_see_each_other() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let ws = Workspace::open_or_create(&home, &repo(t.path())).unwrap();
    let a = ws.new_session("upload-bug", "Fix the upload").unwrap();
    let b = ws.new_session("docs-fix", "Fix the docs").unwrap();
    assert!(a.copy.join("a.txt").exists());
    assert_eq!(git(&a.copy, &["branch", "--show-current"]).trim(), "rinne/upload-bug");
    assert!(ws.new_session("upload-bug", "again").is_err(), "names are unique");
    assert!(ws.new_session("../x", "bad").is_err());

    fs::write(a.copy.join("a.txt"), "changed by a\n").unwrap();
    fs::write(b.copy.join("a.txt"), "changed by b\n").unwrap();
    assert_eq!(ws.changes("upload-bug").unwrap(), ["a.txt"]);
    let o = ws.overlaps().unwrap();
    assert_eq!(o.get("a.txt").map(|v| v.len()), Some(2));

    let brief = ws.brief("upload-bug").unwrap();
    assert!(brief.contains("docs-fix") && brief.contains("Fix the docs") && brief.contains("a.txt"));
    assert!(!brief.contains("Fix the upload"), "a session's brief lists the others");
}

#[test]
fn merge_back_replays_on_main_and_detects_conflicts() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let r = repo(t.path());
    let ws = Workspace::open_or_create(&home, &r).unwrap();
    let a = ws.new_session("one", "a").unwrap();
    let b = ws.new_session("two", "b").unwrap();
    fs::write(a.copy.join("a.txt"), "from one\n").unwrap();
    fs::write(b.copy.join("a.txt"), "from two\n").unwrap();
    assert_eq!(ws.ahead("one").unwrap(), 0);

    assert!(matches!(ws.merge("one").unwrap(), MergeResult::Merged { .. }));
    assert_eq!(fs::read_to_string(r.join("a.txt")).unwrap(), "from one\n");

    match ws.merge("two").unwrap() {
        MergeResult::Conflict(files) => assert_eq!(files, ["a.txt"]),
        other => panic!("expected conflict, got {other:?}"),
    }
    // work is intact after the failed replay
    assert_eq!(fs::read_to_string(b.copy.join("a.txt")).unwrap(), "from two\n");
    assert_eq!(fs::read_to_string(r.join("a.txt")).unwrap(), "from one\n");
}

#[test]
fn messages_land_in_the_peer_inbox_and_threads_escalate() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let ws = Workspace::open_or_create(&home, &repo(t.path())).unwrap();
    ws.new_session("one", "a").unwrap();
    ws.new_session("two", "b").unwrap();
    assert!(ws.message("one", "nobody", "hi").is_err());
    ws.message("one", "two", "I am editing a.txt").unwrap();
    let news = ws.take_news("two").unwrap();
    assert!(news.contains("one") && news.contains("I am editing a.txt"));
    assert_eq!(ws.take_news("two").unwrap(), "", "read once");
    for i in 0..5 {
        ws.message("two", "one", &format!("reply {i}")).unwrap();
        ws.message("one", "two", &format!("again {i}")).unwrap();
    }
    assert!(!ws.escalations().unwrap().is_empty(), "long threads go to the user");
}

#[test]
fn rinne_git_in_a_copy_never_runs_repo_configured_code() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let r = repo(t.path());
    let ws = Workspace::open_or_create(&home, &r).unwrap();
    let a = ws.new_session("one", "a").unwrap();
    let marker = t.path().join("ran");
    let script = t.path().join("fsm.sh");
    fs::write(&script, format!("#!/bin/sh\ntouch {}\n", marker.display())).unwrap();
    Command::new("chmod").arg("+x").arg(&script).status().unwrap();
    git(&a.copy, &["config", "core.fsmonitor", script.to_str().unwrap()]);
    fs::write(a.copy.join("a.txt"), "x\n").unwrap();
    ws.changes("one").unwrap();
    ws.ahead("one").unwrap();
    assert!(!marker.exists(), "fsmonitor configured in the repo must not run");
}

#[test]
fn tracks_scope_sessions_and_the_user_can_message_them() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let ws = Workspace::open_or_create(&home, &repo(t.path())).unwrap();
    ws.new_session("one", "a").unwrap();
    ws.set_track("one", "src/upload/").unwrap();
    assert_eq!(ws.registry().unwrap().sessions[0].track, "src/upload/");
    assert!(ws.brief("one").unwrap().contains("src/upload/"));
    ws.message("you", "one", "Coordinate with two before editing a.txt").unwrap();
    assert!(ws.take_news("one").unwrap().contains("Message from session you"));
}

#[test]
fn typed_paths_with_tilde_quotes_and_spaces_work() {
    use rinne_core::workspace::clean_path;
    let home = std::env::var("HOME").unwrap();
    assert_eq!(clean_path("~/code/x"), std::path::PathBuf::from(format!("{home}/code/x")));
    assert_eq!(clean_path("  '/tmp/my repo'  "), std::path::PathBuf::from("/tmp/my repo"));
    assert_eq!(clean_path("\"/tmp/a\"\n"), std::path::PathBuf::from("/tmp/a"));
    assert_eq!(clean_path("/tmp/a\\ b"), std::path::PathBuf::from("/tmp/a b"));
    assert_eq!(clean_path("file:///tmp/a%20b/"), std::path::PathBuf::from("/tmp/a b/"));
}

#[test]
fn a_plain_folder_can_be_set_up_and_repos_are_found() {
    use rinne_core::workspace::init_repo;
    let t = tempfile::tempdir().unwrap();
    let plain = t.path().join("notes");
    fs::create_dir_all(plain.join("sub")).unwrap();
    fs::write(plain.join("a.md"), "x").unwrap();
    let home = t.path().join("Rinne");
    let err = Workspace::open_or_create(&home, &plain).unwrap_err().to_string();
    assert!(err.contains("not a git repository"), "{err}");
    init_repo(&plain).unwrap();
    let ws = Workspace::open_or_create(&home, &plain).unwrap();
    assert_eq!(ws.base, "main");
    assert!(init_repo(&plain).is_err(), "never re-initialises an existing repo");
}

#[test]
fn removing_a_repo_from_rinne_keeps_the_repo() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let r = repo(t.path());
    let ws = Workspace::open_or_create(&home, &r).unwrap();
    let a = ws.new_session("one", "a").unwrap();
    assert!(ws.detach().unwrap_err().to_string().contains("one"), "active sessions block it and are named");
    fs::write(a.copy.join("a.txt"), "done\n").unwrap();
    ws.merge("one").unwrap();
    ws.detach().unwrap();
    assert!(!ws.dir.exists(), "Rinne's records are gone");
    assert!(!a.copy.exists(), "Rinne's own copy is gone");
    assert!(r.join("a.txt").exists() && r.join(".git").exists(), "the repo is untouched");
    assert_eq!(fs::read_to_string(r.join("a.txt")).unwrap(), "done\n", "merged work stays");
    assert!(Workspace::list(&home).is_empty());
    assert!(git(&r, &["worktree", "list"]).lines().count() == 1, "no dangling worktree");
}

#[test]
fn unread_messages_ask_for_a_wake_until_read_or_the_thread_is_too_long() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("Rinne");
    let ws = Workspace::open_or_create(&home, &repo(t.path())).unwrap();
    ws.new_session("one", "a").unwrap();
    ws.new_session("two", "b").unwrap();
    assert_eq!(ws.wake_needed("two"), None);
    ws.message("one", "two", "hi").unwrap();
    let w = ws.wake_needed("two").expect("unread message wants a wake");
    ws.message("one", "two", "and more").unwrap();
    assert_ne!(ws.wake_needed("two"), Some(w), "a new message is a new wake");
    ws.take_news("two").unwrap();
    assert_eq!(ws.wake_needed("two"), None, "read: nothing to wake for");
    // A thread past the limit goes to the user; no more automatic wakes.
    for i in 0..10 { ws.message("two", "one", &format!("r{i}")).unwrap(); ws.take_news("one").unwrap(); }
    ws.message("two", "one", "one more").unwrap();
    assert_eq!(ws.wake_needed("one"), None);
}
