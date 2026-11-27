//! Bots (spec §5, canvas A15): <home>/bots/<slug>/bot.md (front matter + job) and memory.md.

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bot {
    #[serde(default)]
    pub slug: String,
    pub name: String,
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
    #[serde(default)]
    pub effort: String,
    #[serde(default)]
    pub pinned: bool,
}

pub fn dir(home: &Path, slug: &str) -> PathBuf {
    home.join("bots").join(slug)
}

pub fn slugify(name: &str) -> String {
    let s: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-").chars().take(40).collect()
}

/// Writes bot.md (and memory.md when given). `create` refuses an existing bot. Returns the slug.
pub fn save(home: &Path, b: &Bot, memory: Option<&str>, create: bool) -> Result<String> {
    let missing: Vec<&str> = [("Name", b.name.trim().is_empty()), ("What should it do?", b.job.trim().is_empty()), ("Repo", b.repo.trim().is_empty())]
        .iter().filter(|(_, m)| *m).map(|(n, _)| *n).collect();
    if !missing.is_empty() {
        bail!("Fill in: {}", missing.join(", "));
    }
    let slug = if b.slug.is_empty() { slugify(&b.name) } else { b.slug.clone() };
    if slug.is_empty() {
        bail!("Name needs at least one letter or digit.");
    }
    let d = dir(home, &slug);
    if create && d.exists() {
        bail!("A bot named {} already exists.", b.name);
    }
    fs::create_dir_all(&d)?;
    let one = |s: &str| s.replace('\n', " ");
    let md = format!(
        "---\nname: {}\nrole: {}\ncolour: {}\nrepo: {}\nmodel: {}\neffort: {}\npinned: {}\ntools: {}\n---\n{}\n",
        one(&b.name), one(&b.role), one(&b.colour), one(&b.repo), one(&b.model), one(&b.effort), b.pinned, b.tools.join(", "), b.job.trim_end()
    );
    fs::write(d.join("bot.md"), md)?;
    if let Some(m) = memory {
        fs::write(d.join("memory.md"), m)?;
    } else if !d.join("memory.md").exists() {
        fs::write(d.join("memory.md"), "")?;
    }
    Ok(slug)
}

pub fn read(home: &Path, slug: &str) -> Result<Bot> {
    let text = fs::read_to_string(dir(home, slug).join("bot.md"))?;
    let rest = text.strip_prefix("---\n").ok_or_else(|| anyhow::anyhow!("bot.md has no front matter"))?;
    let (front, job) = rest.split_once("\n---\n").ok_or_else(|| anyhow::anyhow!("bot.md front matter is not closed"))?;
    let get = |k: &str| front.lines().find_map(|l| l.strip_prefix(&format!("{k}:")).map(|v| v.trim().to_owned())).unwrap_or_default();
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
    })
}

pub fn list(home: &Path) -> Vec<Bot> {
    let mut v: Vec<Bot> = fs::read_dir(home.join("bots")).into_iter().flatten().flatten()
        .filter_map(|e| read(home, &e.file_name().to_string_lossy()).ok()).collect();
    v.sort_by(|a, b| b.pinned.cmp(&a.pinned).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bot_md_roundtrips_and_memory_is_kept() {
        let t = tempfile::tempdir().unwrap();
        let b = Bot { slug: String::new(), name: "Triage bot".into(), role: "Sorts new issues".into(), colour: "gold".into(), repo: "/r/lantern".into(), model: "sonnet".into(), tools: vec!["shell".into()], job: "When I ask, read new issues.
Suggest labels.".into(), effort: "high".into(), pinned: true };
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
    fn missing_fields_are_named() {
        let t = tempfile::tempdir().unwrap();
        let b = Bot { slug: String::new(), name: "".into(), role: "".into(), colour: "".into(), repo: "".into(), model: "sonnet".into(), tools: vec![], job: "".into(), effort: String::new(), pinned: false };
        let e = save(t.path(), &b, None, true).unwrap_err().to_string();
        assert!(e.contains("Name") && e.contains("What should it do") && e.contains("Repo"), "{e}");
    }
}
