//! Tables (H1): small typed grids that you and bots keep. Shared ones live in <home>/tables/<id>.json, a bot's own in
//! <home>/bots/<slug>/tables/<id>.json. One file per table, written whole (temp + rename) under a lock file, because the
//! app and the sessions MCP server (a separate process) both write them. Every cell is a string, checked against its
//! column's kind.

use crate::bots::{self, write_private};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const KINDS: &[&str] = &["text", "number", "date", "choice", "checkbox", "link"];
pub const MAX_COLUMNS: usize = 40;
pub const MAX_ROWS: usize = 5000;
pub const MAX_CELL: usize = 10_000;
pub const MAX_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_TABLES: usize = 200;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Column {
    pub id: String,
    pub name: String,
    /// text | number | date (YYYY-MM-DD) | choice | checkbox ("true"/"") | link (http, https, mailto)
    pub kind: String,
    pub choices: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Row {
    pub id: String,
    /// column id → value
    pub cells: BTreeMap<String, String>,
}

/// A saved way to look at the table. Sorting and filtering happen in the page.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct View {
    pub name: String,
    /// "grid" | "board"
    pub layout: String,
    pub sort: String,
    pub desc: bool,
    pub filter: String,
    /// Board: the choice column whose values are the lanes.
    pub group: String,
    pub hidden: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Table {
    pub id: String,
    pub name: String,
    pub columns: Vec<Column>,
    pub rows: Vec<Row>,
    pub views: Vec<View>,
    /// Bots that may change this table without an Inbox card. Off (empty) by default.
    pub free: Vec<String>,
    /// Goes up with every write.
    pub rev: u64,
}

/// Where tables live: one bot's, or shared ("").
pub fn dir(home: &Path, bot: &str) -> Result<PathBuf> {
    if bot.is_empty() {
        return Ok(home.join("tables"));
    }
    bots::valid_slug(bot)?;
    Ok(bots::dir(home, bot).join("tables"))
}

/// Ids name a file: lower-case letters, digits and dashes only.
pub fn valid_id(id: &str) -> Result<()> {
    if id.is_empty() || id.len() > 60 || id.starts_with('-') || !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        bail!("No table named {id:?}.");
    }
    Ok(())
}

pub fn path(home: &Path, bot: &str, id: &str) -> Result<PathBuf> {
    valid_id(id)?;
    Ok(dir(home, bot)?.join(format!("{id}.json")))
}

fn short_id() -> String {
    bots::uuid()[..8].to_owned()
}

/// A plain cell value, or why it does not fit the column.
pub fn check_cell(c: &Column, v: &str) -> Result<String> {
    let v = v.trim();
    if v.chars().count() > MAX_CELL {
        bail!("{}: keep a cell under {MAX_CELL} characters.", c.name);
    }
    if v.is_empty() {
        return Ok(String::new());
    }
    let bad = |what: &str| anyhow::anyhow!("{}: {v:?} is not {what}.", c.name);
    Ok(match c.kind.as_str() {
        "text" => v.to_owned(),
        "number" => {
            let n: f64 = v.replace(',', "").parse().map_err(|_| bad("a number"))?;
            if !n.is_finite() { return Err(bad("a number")); }
            v.replace(',', "")
        }
        "date" => {
            let ok = v.len() == 10 && v.as_bytes()[4] == b'-' && v.as_bytes()[7] == b'-'
                && v[..4].parse::<u16>().is_ok() && v[5..7].parse::<u8>().is_ok_and(|m| (1..=12).contains(&m)) && v[8..].parse::<u8>().is_ok_and(|d| (1..=31).contains(&d));
            if !ok { return Err(bad("a date like 2026-12-31")); }
            v.to_owned()
        }
        "choice" => c.choices.iter().find(|x| x.eq_ignore_ascii_case(v)).cloned().ok_or_else(|| anyhow::anyhow!("{v} is not a {} choice: {}.", c.name, c.choices.join(", ")))?,
        "checkbox" => match v.to_lowercase().as_str() {
            "true" | "yes" | "x" | "1" | "✓" => "true".into(),
            "false" | "no" | "0" => String::new(),
            _ => return Err(bad("yes or no")),
        },
        "link" => {
            let l = v.to_lowercase();
            if !(l.starts_with("https://") || l.starts_with("http://") || l.starts_with("mailto:")) || v.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err(bad("a web or mailto link"));
            }
            v.to_owned()
        }
        k => bail!("Unknown column kind {k:?}."),
    })
}

impl Table {
    pub fn new(name: &str, columns: Vec<Column>) -> Table {
        let id = format!("{}-{}", bots::slugify(name).chars().take(40).collect::<String>().trim_end_matches('-'), short_id()).trim_start_matches('-').to_owned();
        let mut t = Table { id, name: name.trim().into(), columns, ..Table::default() };
        t.fill_ids();
        t
    }

    fn fill_ids(&mut self) {
        for c in self.columns.iter_mut().filter(|c| c.id.is_empty()) {
            c.id = format!("c{}", short_id());
        }
        for r in self.rows.iter_mut().filter(|r| r.id.is_empty()) {
            r.id = format!("r{}", short_id());
        }
    }

    /// Everything a table file must hold before it is written: names, kinds, sizes, cells that fit their columns.
    pub fn check(&mut self) -> Result<()> {
        valid_id(&self.id)?;
        self.name = self.name.trim().chars().filter(|c| !c.is_control()).take(80).collect();
        if self.name.is_empty() {
            bail!("Give the table a name.");
        }
        if self.columns.is_empty() || self.columns.len() > MAX_COLUMNS {
            bail!("A table has 1 to {MAX_COLUMNS} columns.");
        }
        if self.rows.len() > MAX_ROWS {
            bail!("A table holds at most {MAX_ROWS} rows.");
        }
        self.fill_ids();
        let mut names: Vec<String> = vec![];
        for c in &mut self.columns {
            c.name = c.name.trim().chars().filter(|c| !c.is_control()).take(60).collect();
            if c.name.is_empty() {
                bail!("Every column needs a name.");
            }
            if names.contains(&c.name.to_lowercase()) {
                bail!("Two columns are named {}.", c.name);
            }
            names.push(c.name.to_lowercase());
            if !KINDS.contains(&c.kind.as_str()) {
                bail!("{}: unknown kind {:?}.", c.name, c.kind);
            }
            c.choices = c.choices.iter().map(|x| x.trim().chars().take(60).collect::<String>()).filter(|x| !x.is_empty()).collect();
            c.choices.dedup();
            if c.kind == "choice" && c.choices.is_empty() {
                bail!("{}: list its choices.", c.name);
            }
        }
        let ids: Vec<String> = self.columns.iter().map(|c| c.id.clone()).collect();
        let mut seen = std::collections::HashSet::new();
        for r in &mut self.rows {
            if !seen.insert(r.id.clone()) {
                bail!("Two rows share the id {}.", r.id);
            }
            r.cells.retain(|k, _| ids.contains(k)); // a removed column's cells go with it
            for c in &self.columns {
                if let Some(v) = r.cells.get(&c.id) {
                    let v = check_cell(c, v)?;
                    if v.is_empty() { r.cells.remove(&c.id); } else { r.cells.insert(c.id.clone(), v); }
                }
            }
        }
        self.free.retain(|b| bots::valid_slug(b).is_ok());
        for v in &mut self.views {
            v.name = v.name.trim().chars().take(60).collect();
            if !["grid", "board"].contains(&v.layout.as_str()) {
                v.layout = "grid".into();
            }
        }
        Ok(())
    }

    pub fn column(&self, name_or_id: &str) -> Option<&Column> {
        self.columns.iter().find(|c| c.id == name_or_id).or_else(|| self.columns.iter().find(|c| c.name.eq_ignore_ascii_case(name_or_id.trim())))
    }

    /// Put a row in (new id = add), its cells given by column name or id. Cells not named stay as they were.
    pub fn put(&mut self, id: &str, cells: &BTreeMap<String, String>) -> Result<String> {
        let mut set = BTreeMap::new();
        for (k, v) in cells {
            let c = self.column(k).ok_or_else(|| anyhow::anyhow!("No column named {k:?}. Columns: {}.", self.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>().join(", ")))?;
            set.insert(c.id.clone(), check_cell(c, v)?);
        }
        let id = if id.is_empty() { format!("r{}", short_id()) } else { id.to_owned() };
        match self.rows.iter_mut().find(|r| r.id == id) {
            Some(r) => r.cells.extend(set),
            None => {
                if self.rows.len() >= MAX_ROWS {
                    bail!("{} is full ({MAX_ROWS} rows).", self.name);
                }
                self.rows.push(Row { id: id.clone(), cells: set });
            }
        }
        if let Some(r) = self.rows.iter_mut().find(|r| r.id == id) {
            r.cells.retain(|_, v| !v.is_empty());
        }
        Ok(id)
    }

    pub fn remove(&mut self, id: &str) -> Result<Row> {
        let i = self.rows.iter().position(|r| r.id == id).ok_or_else(|| anyhow::anyhow!("No row {id}."))?;
        Ok(self.rows.remove(i))
    }

    /// Rows as {column name: value}, with their id: what a bot reads.
    pub fn named_rows(&self, q: &str, limit: usize) -> Vec<BTreeMap<String, String>> {
        let q = q.trim().to_lowercase();
        self.rows.iter().filter(|r| q.is_empty() || r.cells.values().any(|v| v.to_lowercase().contains(&q))).take(limit).map(|r| {
            let mut m: BTreeMap<String, String> = self.columns.iter().filter_map(|c| Some((c.name.clone(), r.cells.get(&c.id)?.clone()))).collect();
            m.insert("_row".into(), r.id.clone());
            m
        }).collect()
    }
}

pub fn read(home: &Path, bot: &str, id: &str) -> Result<Table> {
    let p = path(home, bot, id)?;
    let b = fs::read(&p).with_context(|| format!("No table {id}."))?;
    serde_json::from_slice(&b).with_context(|| format!("{} cannot be read. Fix or move that file.", p.display()))
}

/// (bot or "", table) of every table in that scope.
pub fn list(home: &Path, bot: &str) -> Vec<Table> {
    let Ok(d) = dir(home, bot) else { return vec![] };
    let mut v: Vec<Table> = fs::read_dir(d).into_iter().flatten().flatten().filter_map(|e| {
        let n = e.file_name().into_string().ok()?;
        read(home, bot, n.strip_suffix(".json")?).ok()
    }).collect();
    v.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    v
}

/// One lock per table file, across processes (the app and the sessions MCP server).
struct Lock(fs::File);

impl Lock {
    fn take(p: &Path) -> Result<Lock> {
        use std::os::unix::io::AsRawFd;
        fs::create_dir_all(p.parent().unwrap_or(Path::new(".")))?;
        let f = fs::OpenOptions::new().create(true).truncate(false).write(true).open(p.with_extension("lock"))?;
        if unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_EX) } != 0 {
            bail!("Could not lock {}.", p.display());
        }
        Ok(Lock(f))
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        use std::os::unix::io::AsRawFd;
        unsafe { libc::flock(self.0.as_raw_fd(), libc::LOCK_UN) };
    }
}

fn write(home: &Path, bot: &str, t: &mut Table) -> Result<()> {
    t.check()?;
    let bytes = serde_json::to_vec_pretty(t)?;
    if bytes.len() > MAX_BYTES {
        bail!("{} would be over {} MB. Remove rows or long cells first.", t.name, MAX_BYTES / 1024 / 1024);
    }
    write_private(&path(home, bot, &t.id)?, &bytes)
}

/// A new table. Refuses an id that exists, and more than MAX_TABLES in one place.
pub fn create(home: &Path, bot: &str, t: &mut Table) -> Result<()> {
    let p = path(home, bot, &t.id)?;
    let _l = Lock::take(&p)?;
    if p.exists() {
        bail!("A table with the id {} already exists.", t.id);
    }
    if list(home, bot).len() >= MAX_TABLES {
        bail!("There are already {MAX_TABLES} tables here.");
    }
    t.rev = 1;
    write(home, bot, t)
}

/// Read, change, write under the table's lock. `rev`: the version the change was made against (the page), None = now
/// (row changes, which never undo someone else's).
pub fn update<T>(home: &Path, bot: &str, id: &str, rev: Option<u64>, f: impl FnOnce(&mut Table) -> Result<T>) -> Result<(T, Table)> {
    let p = path(home, bot, id)?;
    let _l = Lock::take(&p)?;
    let mut t = read(home, bot, id)?;
    if rev.is_some_and(|r| r != t.rev) {
        bail!("{} changed meanwhile (a bot or another window wrote to it). Look again, then retry.", t.name);
    }
    let out = f(&mut t)?;
    t.id = id.into();
    t.rev += 1;
    write(home, bot, &mut t)?;
    Ok((out, t))
}

/// The table a bot means by `id`: its own first, then a shared one. Sessions that are no bot see shared ones only.
pub fn find(home: &Path, bot: &str, id: &str) -> Result<(String, Table)> {
    if !bot.is_empty() {
        if let Ok(t) = read(home, bot, id) {
            return Ok((bot.into(), t));
        }
    }
    read(home, "", id).map(|t| (String::new(), t)).map_err(|_| anyhow::anyhow!("No table {id:?}. Call table_list to see the tables you can use."))
}

// ---- what a table_write call would do, for its Inbox card ----

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Change {
    /// "add" | "edit" | "delete"
    pub action: String,
    /// One per column, in column order: a new row's values, an edited row as it would be, a deleted row as it is.
    pub cells: Vec<String>,
    /// Columns this change sets (edit: what differs from now).
    pub changed: Vec<usize>,
    /// Why this part would fail (no such row or column): the card says so instead of hiding it.
    pub problem: String,
    /// Cells that do not fit their column, by column index, and why ("Lead is not a Status choice: …").
    pub bad: Vec<(usize, String)>,
}

/// A table_write input applied to `t`: the one place both the sessions server's write and the Inbox card's dry run go
/// through. Returns (added, changed, deleted).
pub fn apply_write(t: &mut Table, a: &serde_json::Value) -> Result<(usize, usize, usize)> {
    let cells = |v: &serde_json::Value| -> BTreeMap<String, String> { v.as_object().into_iter().flatten().map(|(k, v)| (k.clone(), text(v))).collect() };
    let mut n = (0, 0, 0);
    for r in a["add"].as_array().into_iter().flatten() { t.put("", &cells(r))?; n.0 += 1; }
    for u in a["update"].as_array().into_iter().flatten() {
        let row = u["row"].as_str().unwrap_or("");
        if !t.rows.iter().any(|r| r.id == row) { bail!("No row {row:?}: read the table for row ids (_row)."); }
        t.put(row, &cells(&u["set"]))?;
        n.1 += 1;
    }
    for d in a["delete"].as_array().into_iter().flatten() { t.remove(d.as_str().unwrap_or(""))?; n.2 += 1; }
    Ok(n)
}

/// Why this write would fail if approved as it is, from a dry run on a copy (the same steps and checks as the write,
/// file size included). None = it would go through.
pub fn dry_run(t: &Table, a: &serde_json::Value) -> Option<String> {
    let mut c = t.clone();
    let r = apply_write(&mut c, a).and_then(|_| c.check()).and_then(|_| {
        let n = serde_json::to_vec_pretty(&c)?.len();
        if n > MAX_BYTES { bail!("{} would be over {} MB.", c.name, MAX_BYTES / 1024 / 1024) }
        Ok(())
    });
    r.err().map(|e| format!("{e:#}"))
}

fn text(v: &serde_json::Value) -> String {
    match v { serde_json::Value::String(s) => s.clone(), serde_json::Value::Null => String::new(), v => v.to_string() }
}

/// The rows of a table_write input ({add, update, delete}) as the table's columns would show them. Nothing is written.
pub fn preview(t: &Table, input: &serde_json::Value) -> Vec<Change> {
    let at = |name: &str| t.columns.iter().position(|c| c.id == name || c.name.eq_ignore_ascii_case(name.trim()));
    let mut out = vec![];
    let mut fill = |action: &str, base: Option<&Row>, set: Option<&serde_json::Value>, problem: String| {
        let mut cells: Vec<String> = t.columns.iter().map(|c| base.and_then(|r| r.cells.get(&c.id)).cloned().unwrap_or_default()).collect();
        let (mut changed, mut problem, mut bad) = (vec![], problem, vec![]);
        for (k, v) in set.and_then(|s| s.as_object()).into_iter().flatten() {
            match at(k) {
                Some(i) => {
                    let mut v = text(v);
                    // The same check the write makes; a value it would tidy ("talking") shows as it would be stored.
                    match check_cell(&t.columns[i], &v) { Ok(ok) => v = ok, Err(x) => bad.push((i, format!("{x:#}"))) }
                    if cells[i] != v { changed.push(i); }
                    cells[i] = v;
                }
                None if problem.is_empty() => problem = format!("No column named {k:?}."),
                None => {}
            }
        }
        out.push(Change { action: action.into(), cells, changed, problem, bad });
    };
    for r in input["add"].as_array().into_iter().flatten() {
        fill("add", None, Some(r), String::new());
    }
    for u in input["update"].as_array().into_iter().flatten() {
        let id = u["row"].as_str().unwrap_or("");
        let row = t.rows.iter().find(|r| r.id == id);
        fill("edit", row, Some(&u["set"]), if row.is_some() { String::new() } else { format!("No row {id:?}.") });
    }
    for d in input["delete"].as_array().into_iter().flatten() {
        let id = d.as_str().unwrap_or("");
        let row = t.rows.iter().find(|r| r.id == id);
        fill("delete", row, None, if row.is_some() { String::new() } else { format!("No row {id:?}.") });
    }
    out
}

// ---- CSV (RFC 4180: quotes, doubled quotes, newlines in quotes) ----

pub fn csv_parse(text: &str) -> Vec<Vec<String>> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let (mut rows, mut row, mut cell, mut quoted, mut chars) = (vec![], vec![], String::new(), false, text.chars().peekable());
    while let Some(c) = chars.next() {
        match (c, quoted) {
            ('"', true) if chars.peek() == Some(&'"') => { chars.next(); cell.push('"'); }
            ('"', true) => quoted = false,
            ('"', false) if cell.is_empty() => quoted = true,
            (',', false) => row.push(std::mem::take(&mut cell)),
            ('\r', false) => {}
            ('\n', false) => { row.push(std::mem::take(&mut cell)); rows.push(std::mem::take(&mut row)); }
            (c, _) => cell.push(c),
        }
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        rows.push(row);
    }
    rows.retain(|r: &Vec<String>| r.iter().any(|c| !c.trim().is_empty()));
    rows
}

fn csv_cell(s: &str) -> String {
    // A leading = + - @ makes a spreadsheet run a formula: keep it text.
    let s = if s.starts_with(['=', '+', '-', '@']) && s.parse::<f64>().is_err() { format!("'{s}") } else { s.to_owned() };
    if s.contains([',', '"', '\n', '\r']) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s }
}

pub fn to_csv(t: &Table) -> String {
    let mut out = t.columns.iter().map(|c| csv_cell(&c.name)).collect::<Vec<_>>().join(",") + "\n";
    for r in &t.rows {
        out += &(t.columns.iter().map(|c| csv_cell(r.cells.get(&c.id).map_or("", |v| v))).collect::<Vec<_>>().join(",") + "\n");
    }
    out
}

/// A new table from CSV text: the first line names the columns; all text columns (change kinds after).
pub fn from_csv(name: &str, text: &str) -> Result<Table> {
    if text.len() > MAX_BYTES {
        bail!("That file is over {} MB.", MAX_BYTES / 1024 / 1024);
    }
    let mut rows = csv_parse(text).into_iter();
    let head = rows.next().ok_or_else(|| anyhow::anyhow!("That file has no lines."))?;
    let mut cols: Vec<Column> = vec![];
    for (i, h) in head.iter().enumerate() {
        let mut n = h.trim().to_owned();
        if n.is_empty() { n = format!("Column {}", i + 1); }
        while cols.iter().any(|c| c.name.eq_ignore_ascii_case(&n)) { n.push('\''); }
        cols.push(Column { name: n, kind: "text".into(), ..Column::default() });
    }
    let mut t = Table::new(name, cols);
    for r in rows {
        if t.rows.len() >= MAX_ROWS {
            bail!("That file has more than {MAX_ROWS} rows.");
        }
        let cells = t.columns.iter().zip(r).filter(|(_, v)| !v.trim().is_empty()).map(|(c, v)| (c.id.clone(), v.trim().to_owned())).collect();
        t.rows.push(Row { id: format!("r{}", short_id()), cells });
    }
    t.check()?;
    Ok(t)
}

// ---- H2: contacts ----

fn col(name: &str, kind: &str, choices: &[&str]) -> Column {
    Column { name: name.into(), kind: kind.into(), choices: choices.iter().map(|s| s.to_string()).collect(), ..Column::default() }
}

/// People, Companies and Activity, ready to use. People opens on a board by status.
pub fn contacts() -> Vec<Table> {
    const STATUS: &[&str] = &["New", "Talking", "Waiting", "Customer", "Past"];
    let board = |t: &Table| View { name: "Status board".into(), layout: "board".into(), group: t.column("Status").map(|c| c.id.clone()).unwrap_or_default(), ..View::default() };
    let mut people = Table::new("People", vec![
        col("Name", "text", &[]), col("Company", "text", &[]), col("Email", "link", &[]), col("Status", "choice", STATUS),
        col("Tags", "text", &[]), col("Next step", "text", &[]), col("Next step date", "date", &[]), col("Notes", "text", &[]),
    ]);
    people.views = vec![board(&people), View { name: "Next steps".into(), layout: "grid".into(), sort: people.column("Next step date").map(|c| c.id.clone()).unwrap_or_default(), ..View::default() }];
    let mut companies = Table::new("Companies", vec![col("Name", "text", &[]), col("Website", "link", &[]), col("Status", "choice", STATUS), col("Tags", "text", &[]), col("Notes", "text", &[])]);
    companies.views = vec![board(&companies)];
    let log = Table::new("Activity log", vec![col("Date", "date", &[]), col("Who", "text", &[]), col("What happened", "text", &[]), col("Kind", "choice", &["Call", "Email", "Meeting", "Note"])]);
    vec![people, companies, log]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t() -> Table {
        Table::new("Leads", vec![col("Name", "text", &[]), col("Size", "number", &[]), col("When", "date", &[]), col("Stage", "choice", &["New", "Won"]), col("Done", "checkbox", &[]), col("Site", "link", &[])])
    }

    #[test]
    fn cells_must_fit_their_column() {
        let mut t = t();
        let id = t.put("", &[("name", "Ada"), ("Size", "1,200"), ("When", "2026-12-31"), ("stage", "won"), ("Done", "yes"), ("Site", "https://a.b")].iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()).unwrap();
        let r = &t.rows[0];
        assert_eq!(r.id, id);
        let v = |n: &str| r.cells[&t.column(n).unwrap().id].clone();
        assert_eq!((v("Size"), v("Stage"), v("Done")), ("1200".into(), "Won".into(), "true".into()));
        for (c, bad) in [("Size", "lots"), ("Size", "inf"), ("When", "31/12/2026"), ("When", "2026-13-01"), ("Stage", "Lost"), ("Done", "maybe"), ("Site", "javascript:alert(1)"), ("Site", "file:///etc/passwd"), ("Nope", "x")] {
            assert!(t.put(&id, &BTreeMap::from([(c.to_string(), bad.to_string())])).is_err(), "{c} {bad}");
        }
        t.put(&id, &BTreeMap::from([("Size".to_string(), "".to_string())])).unwrap();
        assert!(!t.rows[0].cells.contains_key(&t.column("Size").unwrap().id), "an empty cell is cleared");
        assert_eq!(t.named_rows("ada", 10)[0]["Name"], "Ada");
        assert!(t.named_rows("zed", 10).is_empty());
    }

    #[test]
    fn files_are_atomic_versioned_and_stay_in_their_folder() {
        let d = tempfile::tempdir().unwrap();
        let home = d.path();
        bots::save(home, &bots::Bot { name: "B".into(), repo: "/r".into(), job: "j".into(), ..Default::default() }, None, true).unwrap();
        let mut a = t();
        create(home, "b", &mut a).unwrap();
        assert!(create(home, "b", &mut a.clone()).is_err(), "no overwrite");
        let (_, after) = update(home, "b", &a.id, Some(1), |t| t.put("", &BTreeMap::from([("Name".into(), "x".into())]))).unwrap();
        assert_eq!(after.rev, 2);
        assert!(update(home, "b", &a.id, Some(1), |_| Ok(())).is_err(), "a stale page edit is refused");
        assert_eq!(list(home, "b").len(), 1);
        assert!(list(home, "").is_empty());
        assert_eq!(find(home, "b", &a.id).unwrap().0, "b");
        assert!(find(home, "", &a.id).is_err(), "a bot's own table is not shared");
        for bad in ["", "../x", "a/b", "A", ".x", "-x"] {
            assert!(path(home, "b", bad).is_err(), "{bad}");
        }
        assert!(dir(home, "../b").is_err());
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(path(home, "b", &a.id).unwrap()).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn limits_hold() {
        let mut big = t();
        big.rows = (0..=MAX_ROWS).map(|i| Row { id: format!("r{i}"), ..Row::default() }).collect();
        assert!(big.check().is_err());
        let mut long = t();
        long.put("", &BTreeMap::from([("Name".into(), "x".repeat(MAX_CELL + 1))])).unwrap_err();
        let mut dup = t();
        dup.columns[1].name = "name".into();
        assert!(dup.check().is_err());
        let mut nochoice = t();
        nochoice.columns[3].choices.clear();
        assert!(nochoice.check().is_err());
    }

    #[test]
    fn csv_roundtrips_and_disarms_formulas() {
        let text = "Name,Note\r\n\"Lovelace, Ada\",\"said \"\"hi\"\"\nthen left\"\n=cmd|' /c calc'!A1,-5\n\n";
        let t = from_csv("Imported", text).unwrap();
        assert_eq!(t.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["Name", "Note"]);
        assert_eq!(t.rows.len(), 2);
        assert_eq!(t.named_rows("", 9)[0]["Note"], "said \"hi\"\nthen left");
        let out = to_csv(&t);
        assert!(out.contains("\"Lovelace, Ada\"") && out.contains("'=cmd") && out.contains(",-5\n"), "{out}");
        let back = from_csv("Again", &out).unwrap();
        let strip = |t: &Table| t.named_rows("", 9).into_iter().map(|mut r| { r.remove("_row"); r }).collect::<Vec<_>>();
        assert_eq!(strip(&back)[0], strip(&t)[0], "the formula row comes back as text, on purpose");
        assert!(from_csv("x", "").is_err());
        assert_eq!(from_csv("x", "A,A,\n1,2,3\n").unwrap().columns.len(), 3, "duplicate and empty headers get names");
    }

    #[test]
    fn a_write_reads_as_rows_before_it_happens() {
        let mut t = t();
        let id = t.put("", &BTreeMap::from([("Name".into(), "Ada".into()), ("Stage".into(), "New".into())])).unwrap();
        let input = serde_json::json!({"add": [{"name": "Bob", "Size": 3}], "update": [{"row": id, "set": {"Stage": "Won"}}, {"row": "gone", "set": {}}], "delete": [id], "x": 1});
        let p = preview(&t, &input);
        assert_eq!(p.iter().map(|c| c.action.as_str()).collect::<Vec<_>>(), ["add", "edit", "edit", "delete"]);
        assert_eq!((p[0].cells[0].as_str(), p[0].cells[1].as_str()), ("Bob", "3"));
        assert_eq!((p[1].cells[0].as_str(), p[1].cells[3].as_str(), p[1].changed.clone()), ("Ada", "Won", vec![3]));
        assert!(p[2].problem.contains("No row"));
        assert_eq!(p[3].cells[0], "Ada");
        assert!(preview(&t, &serde_json::json!({"add": [{"Nope": "x"}]}))[0].problem.contains("No column"));
        assert!(t.rows.len() == 1, "nothing is written");
    }

    #[test]
    fn a_write_that_would_fail_says_so_before_you_approve_it() {
        let mut t = t();
        let ok = serde_json::json!({"add": [{"Name": "Ada", "Stage": "won", "Size": "1,200"}]});
        assert_eq!(dry_run(&t, &ok), None);
        let p = preview(&t, &ok);
        assert!(p[0].bad.is_empty());
        assert_eq!((p[0].cells[3].as_str(), p[0].cells[1].as_str()), ("Won", "1200"), "shown as it would be stored");
        let lead = serde_json::json!({"add": [{"Name": "Bob", "Stage": "Lead", "Size": "lots"}]});
        let p = preview(&t, &lead);
        assert_eq!(p[0].bad.iter().map(|b| b.0).collect::<Vec<_>>(), [1, 3]);
        assert!(p[0].bad.iter().any(|b| b.1 == "Lead is not a Stage choice: New, Won."), "{:?}", p[0].bad);
        let why = dry_run(&t, &lead).unwrap();
        assert!(why.contains("not a number") || why.contains("Stage choice"), "{why}");
        // The dry run and the real write agree, and the dry run changed nothing.
        assert_eq!(apply_write(&mut t.clone(), &lead).unwrap_err().to_string(), why);
        assert!(t.rows.is_empty());
        assert!(dry_run(&t, &serde_json::json!({"update": [{"row": "nope", "set": {}}]})).unwrap().contains("No row"));
        assert!(dry_run(&t, &serde_json::json!({"delete": ["nope"]})).is_some());
        assert_eq!(apply_write(&mut t, &ok).unwrap(), (1, 0, 0));
    }

    #[test]
    fn contacts_are_ready_tables() {
        for mut t in contacts() {
            t.check().unwrap();
        }
        let p = &contacts()[0];
        assert_eq!(p.views[0].layout, "board");
        assert_eq!(p.column(&p.views[0].group).unwrap().name, "Status");
    }
}
