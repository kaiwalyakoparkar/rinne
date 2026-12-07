//! Self-update: every hour, ask GitHub for the Latest release; when it is newer, download and verify it in the
//! background, so the user's Update click is only a restart. The swap itself is install.sh's, done by a small script
//! that outlives us: wait for Rinne to quit, old app to the Trash, new app in its place, open it. Sessions keep
//! running across it (they live in hc).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::process::Command;

const REPO: &str = "kaiwalyakoparkar/rinne";
const ASSET: &str = "Rinne-macos-arm64.zip";
/// SHA-1 of Rinne's release certificate (scripts/sign.sh holds the key). An update must be signed with it: anyone can
/// put the bundle id on an app, but not this signature. install.sh pins the same one.
const RELEASE_CERT: &str = "5C1BB0AC22FAB585D75D2558C447F47D17A8B3CF";
/// In the data folder: what was installed, so the next launch can say "updated to …" with its notes.
const INSTALLED: &str = "update-installed.json";
const AGAIN: &str = "Rinne will try again in an hour.";

#[derive(Clone, Serialize, Debug, PartialEq)]
struct Release {
    version: String,
    notes: String,
    published_at: String,
    url: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Installed {
    from: String,
    to: String,
    notes: String,
    url: String,
}

/// What the UI sees, sent whole as the `update` event on every change.
#[derive(Clone, Serialize)]
pub struct Status {
    current: String,
    /// idle | checking | downloading | ready | installing | error
    phase: &'static str,
    latest: Option<Release>,
    error: Option<String>,
    checked_at: Option<u64>,
    just_updated: Option<Installed>,
}

pub struct Updates {
    s: Mutex<Status>,
    /// Held by a check (and its download) and by install: one at a time, so a check never clears the folder being installed.
    busy: tokio::sync::Mutex<()>,
}

/// Not in a dev build, the self-test, or a binary outside a .app (nothing to swap).
fn enabled() -> bool {
    !cfg!(debug_assertions) && !crate::selftest::enabled() && bundle().is_some()
}

/// The running .app: …/Rinne.app/Contents/MacOS/rinne. Wherever it was installed, never assumed to be /Applications.
fn bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let app = exe.parent()?.parent()?.parent()?;
    (app.extension()? == "app").then(|| app.to_path_buf())
}

/// The state, with last install's note when this launch is that version. A swap that failed left a note for a
/// version that is not running: it goes.
pub fn init(app: &AppHandle) {
    let current = app.package_info().version.to_string();
    let f = crate::loops::home().join(INSTALLED);
    let just = std::fs::read(&f).ok().and_then(|b| serde_json::from_slice::<Installed>(&b).ok()).filter(|j| j.to == current);
    if just.is_none() {
        let _ = std::fs::remove_file(&f);
    }
    let s = Status { current, phase: "idle", latest: None, error: None, checked_at: None, just_updated: just };
    app.manage(Updates { s: Mutex::new(s), busy: Default::default() });
}

/// Only in the Rinne that owns this data folder (as the schedule timer).
pub fn run(app: AppHandle) {
    if !enabled() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            check(&app).await;
            // ponytail: fixed hourly interval, no backoff; one GET an hour is nothing to GitHub. A failed download
            // is retried here too.
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    });
}

fn set(app: &AppHandle, f: impl FnOnce(&mut Status)) {
    let s = {
        let mut s = app.state::<Updates>().inner().s.lock().unwrap();
        f(&mut s);
        s.clone()
    };
    let _ = app.emit("update", &s);
}

fn now() -> Option<u64> {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_secs())
}

/// Ask for the Latest release; download it when it is newer. A check already running: nothing to do.
async fn check(app: &AppHandle) {
    let u = app.state::<Updates>().inner();
    let Ok(_busy) = u.busy.try_lock() else { return };
    // A ready update stays on screen while we look again.
    set(app, |s| if s.phase != "ready" { (s.phase, s.error) = ("checking", None) });
    let current = app.package_info().version.to_string();
    let rel = match latest().await {
        Err(x) => return set(app, |s| if s.phase != "ready" { (s.phase, s.error) = ("error", Some(x)) }),
        // newer() also makes the version safe as a folder name: digits and dots only.
        Ok(r) => r.filter(|r| newer(&r.version, &current)),
    };
    let Some(rel) = rel else {
        return set(app, |s| (s.phase, s.latest, s.error, s.checked_at) = ("idle", None, None, now()));
    };
    let have = { let s = u.s.lock().unwrap(); s.phase == "ready" && s.latest.as_ref() == Some(&rel) };
    if have {
        return set(app, |s| s.checked_at = now());
    }
    let version = rel.version.clone();
    set(app, |s| (s.phase, s.latest, s.error, s.checked_at) = ("downloading", Some(rel), None, now()));
    let r = match dir(app, &version) {
        Ok(d) => fetch(&d, &version).await,
        Err(x) => Err(x),
    };
    set(app, |s| match r {
        Ok(()) => s.phase = "ready",
        Err(x) => (s.phase, s.error) = ("error", Some(x)),
    });
}

/// ~/Library/Caches/<identifier>/update/<version>/
fn dir(app: &AppHandle, version: &str) -> Result<PathBuf, String> {
    app.path().app_cache_dir().map(|d| d.join("update").join(version)).map_err(|_| "Rinne could not find its cache folder.".to_string())
}

/// A program with no shell, stdin closed and a time limit (as github.rs). Ok(stdout), or Err(stderr) for us only:
/// the UI gets plain sentences, never this.
async fn exec(c: &mut Command, secs: u64) -> Result<String, String> {
    if let Some(p) = crate::loops::login_path() {
        c.env("PATH", p);
    }
    c.env("GH_PROMPT_DISABLED", "1").stdin(Stdio::null()).kill_on_drop(true);
    let out = tokio::time::timeout(Duration::from_secs(secs), c.output()).await.map_err(|_| "timed out".to_string())?.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).into_owned());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// releases/latest through the user's gh (it sees the private repo), else plain curl (once the repo is public).
async fn latest() -> Result<Option<Release>, String> {
    let path = format!("repos/{REPO}/releases/latest");
    let mut signed_out = false;
    if let Some(gh) = crate::loops::which("gh") {
        match exec(Command::new(gh).args(["api", &path]), 60).await {
            Ok(j) => return Ok(parse(&j)),
            Err(x) => signed_out = x.contains("auth login"),
        }
    }
    match exec(Command::new("/usr/bin/curl").args(["-fsSL", "--max-time", "60", &format!("https://api.github.com/{path}")]), 70).await {
        Ok(j) => Ok(parse(&j)),
        Err(_) if signed_out => Err("GitHub CLI is not signed in, so Rinne cannot see new versions. Run gh auth login.".into()),
        Err(_) => Err(format!("Could not reach GitHub. {AGAIN}")),
    }
}

/// A release counts only with the macOS zip attached (release.sh uploads it; a release without it is not ours to install).
fn parse(json: &str) -> Option<Release> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    v["assets"].as_array()?.iter().find(|a| a["name"] == ASSET)?;
    let tag = v["tag_name"].as_str()?;
    let text = |k: &str| v[k].as_str().unwrap_or("").to_owned();
    Some(Release { version: tag.strip_prefix('v').unwrap_or(tag).to_owned(), notes: text("body"), published_at: text("published_at"), url: text("html_url") })
}

fn triple(s: &str) -> Option<(u64, u64, u64)> {
    let mut p = s.split('.').map(|x| x.parse::<u64>().ok());
    let t = (p.next()??, p.next()??, p.next()??);
    p.next().is_none().then_some(t)
}

/// Strictly newer, major.minor.patch as numbers. Anything else is not newer.
fn newer(v: &str, than: &str) -> bool {
    matches!((triple(v), triple(than)), (Some(a), Some(b)) if a > b)
}

/// Download v<version>'s zip (that tag, not "latest": a release published meanwhile must not slip in unverified),
/// unpack it and verify it. One already here and verified (from before a restart) is kept.
async fn fetch(dir: &Path, version: &str) -> Result<(), String> {
    let app = dir.join("Rinne.app");
    if verify(&app, version).await.is_ok() {
        return Ok(());
    }
    // Older downloads and a broken one of this version go: only one update waits on disk.
    if let Some(up) = dir.parent() {
        for e in std::fs::read_dir(up).into_iter().flatten().flatten() {
            if e.path().is_dir() {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    std::fs::create_dir_all(dir).map_err(|_| format!("Rinne could not make room for the update. {AGAIN}"))?;
    let (tag, zip) = (format!("v{version}"), dir.join(ASSET));
    let by_gh = match crate::loops::which("gh") {
        Some(gh) => exec(Command::new(gh).args(["release", "download", &tag, "-R", REPO, "-p", ASSET, "--clobber", "-D"]).arg(dir), 600).await.is_ok(),
        None => false,
    };
    if !by_gh {
        let url = format!("https://github.com/{REPO}/releases/download/{tag}/{ASSET}");
        exec(Command::new("/usr/bin/curl").args(["-fsSL", "-o"]).arg(&zip).arg(url), 600).await.map_err(|_| format!("Could not download the new version. {AGAIN}"))?;
    }
    exec(Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(&zip).arg(dir), 120).await.map_err(|_| format!("Could not unpack the new version. {AGAIN}"))?;
    let _ = std::fs::remove_file(&zip);
    verify(&app, version).await
}

/// What a real Rinne meets: its bundle id, signed with Rinne's release certificate.
fn requirement() -> String {
    format!(r#"identifier "com.kaiwalyakoparkar.rinne" and certificate leaf = H"{RELEASE_CERT}""#)
}

/// install.sh's and release.sh's checks: a valid signature by Rinne's release certificate, and the version the release says.
async fn verify(app: &Path, version: &str) -> Result<(), String> {
    let bad = |_| "The downloaded update did not pass its signature check, so it was not installed.".to_string();
    exec(Command::new("/usr/bin/codesign").args(["--verify", "--deep", "--strict"]).arg(format!("-R={}", requirement())).arg(app), 120).await.map_err(bad)?;
    let plist = app.join("Contents/Info.plist");
    let v = exec(Command::new("/usr/libexec/PlistBuddy").args(["-c", "Print CFBundleShortVersionString"]).arg(plist), 30).await.map_err(bad)?;
    if v.trim() != version {
        return Err(format!("The downloaded update is not version {version}, so it was not installed."));
    }
    Ok(())
}

/// Runs after we quit, from a process of its own. Args: our pid, our .app, the verified new Rinne.app.
const SWAP: &str = r#"#!/bin/sh
# Rinne's self-update (update.rs): wait for the old Rinne to quit, put the new one in its place, open it.
pid=$1 app=$2 new=$3
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  [ $i -lt 300 ] || exit 1 # still open after 60 s: touch nothing
  sleep 0.2
done
# The old app goes to the Trash, as install.sh does, so it can be put back. Without access to the Trash it waits beside
# this script instead; if it cannot move at all, it opens again unchanged.
old="$HOME/.Trash/Rinne $(date +%Y-%m-%d\ %H.%M.%S).app"
mv "$app" "$old" 2>/dev/null || { old="${0%/*}/Rinne previous.app"; rm -rf "$old"; mv "$app" "$old"; } || { open "$app"; exit 1; }
if ditto "$new" "$app"; then
  xattr -dr com.apple.quarantine "$app" 2>/dev/null || true
  rm -rf "${new%/*}"
else
  rm -rf "$app"
  mv "$old" "$app"
fi
open "$app"
"#;

#[tauri::command]
pub fn update_status(u: State<'_, Updates>) -> Status {
    u.s.lock().unwrap().clone()
}

/// Look now (and download a newer one). Returns at once with the state when a check is already running.
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Status {
    if enabled() {
        check(&app).await;
    }
    app.state::<Updates>().s.lock().unwrap().clone()
}

/// Swap in the downloaded update and restart. `app.exit` goes straight to RunEvent::Exit, not through the Quit alert
/// (native.rs `quit` only runs for ⌘Q and the Dock's Quit), and stop_hc_if_idle there keeps hc up while sessions live.
#[tauri::command(async)]
pub fn update_install(app: AppHandle) -> Result<(), String> {
    let u = app.state::<Updates>();
    let _busy = u.busy.try_lock().map_err(|_| "Rinne is checking for updates. Try again in a moment.".to_string())?;
    let (from, rel) = {
        let s = u.s.lock().unwrap();
        (s.current.clone(), s.latest.clone().filter(|_| s.phase == "ready"))
    };
    let rel = rel.ok_or("There is no downloaded update to install yet.")?;
    let bundle = bundle().ok_or("This copy of Rinne cannot update itself. Run install.sh instead.")?;
    let dir = dir(&app, &rel.version)?;
    let note = Installed { from, to: rel.version, notes: rel.notes, url: rel.url };
    let fail = || "Rinne could not start the update. Try again.".to_string();
    std::fs::write(crate::loops::home().join(INSTALLED), serde_json::to_vec(&note).map_err(|_| fail())?).map_err(|_| fail())?;
    let script = dir.with_file_name("swap.sh");
    std::fs::write(&script, SWAP).map_err(|_| fail())?;
    use std::os::unix::process::CommandExt;
    std::process::Command::new("/bin/sh")
        .arg(&script)
        .arg(std::process::id().to_string())
        .arg(&bundle)
        .arg(dir.join("Rinne.app"))
        .process_group(0) // its own group: nothing sent to ours on quit reaches it
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| fail())?;
    set(&app, |s| s.phase = "installing");
    app.exit(0);
    Ok(())
}

/// The "updated to …" note was read: forget it.
#[tauri::command]
pub fn update_dismiss(app: AppHandle) {
    let _ = std::fs::remove_file(crate::loops::home().join(INSTALLED));
    set(&app, |s| s.just_updated = None);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_strictly_newer_versions_count() {
        assert!(newer("0.1.10", "0.1.9"));
        assert!(newer("1.0.0", "0.9.99"));
        assert!(!newer("0.1.2", "0.1.2"));
        assert!(!newer("0.1.1", "0.1.2"));
        assert!(!newer("0.1", "0.0.9"));
        assert!(!newer("0.1.3-beta", "0.1.2"));
        assert!(!newer("../1.2.3", "0.1.2"));
        assert!(!newer("0.1.3.1", "0.1.2"));
    }

    /// The attack the pin stops: anyone can sign an app ad-hoc with Rinne's bundle id and the right version.
    #[tokio::test]
    async fn an_app_with_rinnes_id_but_not_its_certificate_is_refused() {
        let t = std::env::temp_dir().join(format!("rinne-forged-{}", std::process::id()));
        let app = t.join("Rinne.app");
        std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        std::fs::copy("/bin/echo", app.join("Contents/MacOS/rinne")).unwrap();
        let plist = r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>rinne</string><key>CFBundleIdentifier</key><string>com.kaiwalyakoparkar.rinne</string><key>CFBundleShortVersionString</key><string>9.9.9</string></dict></plist>"#;
        std::fs::write(app.join("Contents/Info.plist"), plist).unwrap();
        let signed = std::process::Command::new("/usr/bin/codesign").args(["--force", "--sign", "-", "--identifier", "com.kaiwalyakoparkar.rinne"]).arg(&app).status().unwrap();
        assert!(signed.success());
        // The old check (a valid signature with Rinne's id) passes it: the pin is what stops it.
        let old = std::process::Command::new("/usr/bin/codesign").args(["--verify", "--deep", "--strict", r#"-R=identifier "com.kaiwalyakoparkar.rinne""#]).arg(&app).status().unwrap();
        assert!(old.success());
        let refused = verify(&app, "9.9.9").await.is_err();
        let _ = std::fs::remove_dir_all(&t);
        assert!(refused);
    }

    #[test]
    fn parses_a_release_only_with_the_mac_zip() {
        let with = r#"{"tag_name":"v0.1.3","body":"- Fixed a\n- Fixed b","published_at":"2026-12-05T05:24:16Z",
            "html_url":"https://github.com/kaiwalyakoparkar/rinne/releases/tag/v0.1.3",
            "assets":[{"name":"notes.txt"},{"name":"Rinne-macos-arm64.zip"}]}"#;
        assert_eq!(
            parse(with),
            Some(Release {
                version: "0.1.3".into(),
                notes: "- Fixed a\n- Fixed b".into(),
                published_at: "2026-12-05T05:24:16Z".into(),
                url: "https://github.com/kaiwalyakoparkar/rinne/releases/tag/v0.1.3".into(),
            })
        );
        assert_eq!(parse(r#"{"tag_name":"v0.1.3","body":"x","assets":[{"name":"Rinne.dmg"}]}"#), None);
        assert_eq!(parse(r#"{"tag_name":"v0.1.3","assets":[]}"#), None);
        assert_eq!(parse("not json"), None);
    }
}
