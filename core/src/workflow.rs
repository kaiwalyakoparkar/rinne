//! A workflow on disk (spec §8):
//!   <root>/workflows/<name>/{workflow.md, failures.md, loop.json}   own git repo; runs/ ignored
//!   <root>/workflows/<name>/worker/   CLAUDE.md, .claude/settings.json, cache/, scratch/
//!   <root>/workflows/<name>/cases/<id>.json   training inputs only {id, created, input}
//!   <root>/workflows/<name>/runs/  <root>/workflows/<name>/tuner/{journal.md, proposals.md}
//!   <root>/vault/<name>/{labels.enc, holdout.enc, score.py.enc}

use crate::vault::{open, seal, VaultKey};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// One labelled example as the user supplies it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaseRow {
    pub id: String,
    pub created: String,
    pub input: String,
    pub label: serde_json::Value,
}

/// What the worker may see of a case.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Case {
    pub id: String,
    pub created: String,
    pub input: String,
}

pub struct Workflow {
    pub name: String,
    pub dir: PathBuf,
    pub vault: PathBuf,
}

/// Default worker permissions: no web, no shell. Users widen this via tuner/proposals.md, never the tuner.
const WORKER_SETTINGS: &str = r#"{
  "permissions": {
    "deny": ["WebFetch", "WebSearch", "Bash", "Read(~/.ssh/**)", "Read(~/.aws/**)", "Read(~/Rinne/**)", "Read(./.env*)"]
  }
}
"#;

impl Workflow {
    pub fn open(root: &Path, name: &str) -> Result<Workflow> {
        let wf = Workflow { name: name.into(), dir: root.join("workflows").join(name), vault: root.join("vault").join(name) };
        if !wf.dir.join("worker").is_dir() {
            bail!("no workflow named {name} in {}", root.display());
        }
        Ok(wf)
    }

    /// Lay out a new workflow. The newest `n_holdout` rows by `created` become the sealed holdout.
    pub fn create(root: &Path, name: &str, instructions: &str, score_py: &str, rows: &[CaseRow], n_holdout: usize, key: &VaultKey) -> Result<Workflow> {
        if rows.len() <= n_holdout {
            bail!("need more cases than the holdout ({} cases, holdout {n_holdout})", rows.len());
        }
        let wf = Self::scaffold(root, name, instructions, &format!("# {name}\n"))?;
        wf.add_cases(score_py, rows, n_holdout, key)?;
        Ok(wf)
    }

    /// A workflow with no labelled cases yet (e.g. saved from a session). The harness adds cases later.
    pub fn scaffold(root: &Path, name: &str, instructions: &str, workflow_md: &str) -> Result<Workflow> {
        if name.is_empty() || name.contains(['/', '.', ' ']) {
            bail!("workflow name must be a plain word, like issue-triage: {name:?}");
        }
        let wf = Workflow { name: name.into(), dir: root.join("workflows").join(name), vault: root.join("vault").join(name) };
        if wf.dir.exists() {
            bail!("workflow {name} already exists");
        }
        for d in ["worker/.claude", "worker/cache", "worker/scratch", "cases", "runs", "tuner"] {
            fs::create_dir_all(wf.dir.join(d))?;
        }
        fs::write(wf.dir.join("worker/CLAUDE.md"), instructions)?;
        fs::write(wf.dir.join("worker/.claude/settings.json"), WORKER_SETTINGS)?;
        fs::write(wf.dir.join("worker/scratch/.keep"), "")?;
        fs::write(wf.dir.join("worker/cache/.keep"), "")?;
        fs::write(wf.dir.join("cases/.keep"), "")?;
        fs::write(wf.dir.join("workflow.md"), workflow_md)?;
        fs::write(wf.dir.join("failures.md"), "# Failures\n\nOne line per failure, tagged (F1), (F2)… Worker rules end with the tag they come from.\n")?;
        fs::write(wf.dir.join("tuner/journal.md"), "# Journal\n")?;
        fs::write(wf.dir.join("tuner/proposals.md"), "# Proposals\n")?;
        fs::write(wf.dir.join(".gitignore"), "runs/\nworker/scratch/*\n!worker/scratch/.keep\n")?;
        git(&wf.dir, &["init", "-q", "-b", "main"])?;
        commit(&wf.dir, "start")?;
        Ok(wf)
    }

    pub fn has_cases(&self) -> bool {
        self.vault.join("labels.enc").exists()
    }

    /// Seal labelled cases: training inputs to cases/, labels + holdout + score code to the vault. Once only.
    pub fn add_cases(&self, score_py: &str, rows: &[CaseRow], n_holdout: usize, key: &VaultKey) -> Result<()> {
        if self.has_cases() {
            bail!("{} already has sealed cases; the holdout can be used only once", self.name);
        }
        if rows.len() <= n_holdout {
            bail!("need more cases than the holdout ({} cases, holdout {n_holdout})", rows.len());
        }
        fs::create_dir_all(&self.vault)?;
        let mut sorted = rows.to_vec();
        sorted.sort_by(|a, b| a.created.cmp(&b.created));
        let (train, hold) = sorted.split_at(sorted.len() - n_holdout);
        let mut labels = BTreeMap::new();
        for r in train {
            let c = Case { id: r.id.clone(), created: r.created.clone(), input: r.input.clone() };
            fs::write(self.dir.join("cases").join(format!("{}.json", safe_id(&r.id)?)), serde_json::to_vec_pretty(&c)?)?;
            labels.insert(r.id.clone(), r.label.clone());
        }
        fs::write(self.vault.join("labels.enc"), seal(key, &serde_json::to_vec(&labels)?)?)?;
        fs::write(self.vault.join("holdout.enc"), seal(key, &serde_json::to_vec(hold)?)?)?;
        fs::write(self.vault.join("score.py.enc"), seal(key, score_py.as_bytes())?)?;
        commit(&self.dir, "add cases")
    }

    pub fn cases(&self) -> Result<Vec<Case>> {
        let mut out = Vec::new();
        for e in fs::read_dir(self.dir.join("cases"))? {
            let p = e?.path();
            if p.extension().is_some_and(|x| x == "json") {
                out.push(serde_json::from_slice(&fs::read(&p)?).with_context(|| p.display().to_string())?);
            }
        }
        out.sort_by(|a: &Case, b| a.id.cmp(&b.id));
        Ok(out)
    }

    pub fn labels(&self, key: &VaultKey) -> Result<BTreeMap<String, serde_json::Value>> {
        Ok(serde_json::from_slice(&open(key, &fs::read(self.vault.join("labels.enc"))?)?)?)
    }

    pub fn holdout(&self, key: &VaultKey) -> Result<Vec<CaseRow>> {
        Ok(serde_json::from_slice(&open(key, &fs::read(self.vault.join("holdout.enc"))?)?)?)
    }

    pub fn score_code(&self, key: &VaultKey) -> Result<String> {
        Ok(String::from_utf8(open(key, &fs::read(self.vault.join("score.py.enc"))?)?)?)
    }
}

fn safe_id(id: &str) -> Result<&str> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        bail!("case id must be letters, digits, - or _: {id:?}");
    }
    Ok(id)
}

pub fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let out = Command::new("git").arg("-C").arg(dir).args(args).output().context("running git")?;
    if !out.status.success() {
        bail!("git {}: {}", args.join(" "), String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

pub fn commit(dir: &Path, msg: &str) -> Result<()> {
    git(dir, &["add", "-A"])?;
    if git(dir, &["status", "--porcelain"])?.trim().is_empty() {
        return Ok(());
    }
    git(dir, &["-c", "user.name=Rinne", "-c", "user.email=rinne@localhost", "commit", "-q", "-m", msg])?;
    Ok(())
}
