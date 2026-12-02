//! Tables (H1, H2) for the page: a bot's own (`bot` = its slug) or shared (`bot` = ""). Bots change them only through
//! the sessions server's table tools, which the gate holds for your approval (rinne-hook).

use crate::bots::{e, trash};
use crate::loops::home;
use rinne_core::tables::{self, Column, Table};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
pub struct Summary {
    id: String,
    name: String,
    rows: usize,
    columns: usize,
    free: Vec<String>,
}

fn owner_ok(bot: &str) -> Result<(), String> {
    if !bot.is_empty() {
        rinne_core::bots::read(&home(), bot).map_err(e)?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn table_list(bot: String) -> Result<Vec<Summary>, String> {
    owner_ok(&bot)?;
    Ok(tables::list(&home(), &bot).into_iter().map(|t| Summary { rows: t.rows.len(), columns: t.columns.len(), id: t.id, name: t.name, free: t.free }).collect())
}

#[tauri::command(async)]
pub fn table_get(bot: String, id: String) -> Result<Table, String> {
    tables::read(&home(), &bot, &id).map_err(e)
}

/// A new table with these columns (or a Name column). Returns its id.
#[tauri::command(async)]
pub fn table_create(bot: String, name: String, columns: Vec<Column>) -> Result<String, String> {
    owner_ok(&bot)?;
    let cols = if columns.is_empty() { vec![Column { name: "Name".into(), kind: "text".into(), ..Column::default() }] } else { columns };
    let mut t = Table::new(&name, cols);
    t.check().map_err(e)?;
    tables::create(&home(), &bot, &mut t).map_err(e)?;
    Ok(t.id)
}

/// H2: People, Companies and Activity log, ready to use.
#[tauri::command(async)]
pub fn table_contacts(bot: String) -> Result<Vec<String>, String> {
    owner_ok(&bot)?;
    let mut ids = vec![];
    for mut t in tables::contacts() {
        tables::create(&home(), &bot, &mut t).map_err(e)?;
        ids.push(t.id);
    }
    Ok(ids)
}

/// Name, columns, views and who may change it freely, made against version `table.rev`; rows as they are now on disk.
/// `free` may name only bots that exist, and a bot's own table only that bot.
#[tauri::command(async)]
pub fn table_save(bot: String, table: Table) -> Result<Table, String> {
    let all: Vec<String> = rinne_core::bots::list(&home()).into_iter().map(|b| b.slug).collect();
    if let Some(x) = table.free.iter().find(|f| !all.contains(f) || (!bot.is_empty() && **f != bot)) {
        return Err(format!("{x} can't be let change this table."));
    }
    tables::update(&home(), &bot, &table.id.clone(), Some(table.rev), move |t| {
        let rows = std::mem::take(&mut t.rows);
        *t = Table { rows, rev: t.rev, ..table };
        Ok(())
    }).map(|x| x.1).map_err(e)
}

/// One row in or changed: `row` "" = a new row; `cells` by column id or name. A row you deleted comes back the same way.
#[tauri::command(async)]
pub fn table_row(bot: String, id: String, row: String, cells: BTreeMap<String, String>) -> Result<Table, String> {
    tables::update(&home(), &bot, &id, None, |t| t.put(&row, &cells)).map(|x| x.1).map_err(e)
}

#[tauri::command(async)]
pub fn table_row_delete(bot: String, id: String, row: String) -> Result<Table, String> {
    tables::update(&home(), &bot, &id, None, |t| t.remove(&row).map(|_| ())).map(|x| x.1).map_err(e)
}

#[derive(Serialize)]
pub struct WritePreview {
    /// The bot's name ("" = a session that is no bot).
    bot: String,
    table: String,
    columns: Vec<String>,
    changes: Vec<tables::Change>,
    /// Why approving it as it is would fail (same checks as the write); "" = it would go through.
    fails: String,
}

/// For an Inbox card: what a waiting table_write would do, in the table's own words. `session` is the gate's
/// "<workspace>--<session>"; the table is found as the sessions server finds it (the bot's own first, then shared).
#[tauri::command(async)]
pub fn table_write_preview(session: String, input: serde_json::Value) -> Result<WritePreview, String> {
    let bot = rinne_core::bots::list(&home()).into_iter().find(|b| crate::bots::bot_terminal(&b.slug).is_ok_and(|t| t == session));
    let slug = bot.as_ref().map(|b| b.slug.clone()).unwrap_or_default();
    let (_, t) = tables::find(&home(), &slug, input["table"].as_str().unwrap_or("")).map_err(e)?;
    Ok(WritePreview { bot: bot.map(|b| b.name).unwrap_or_default(), table: t.name.clone(), columns: t.columns.iter().map(|c| c.name.clone()).collect(), changes: tables::preview(&t, &input), fails: tables::dry_run(&t, &input).unwrap_or_default() })
}

/// The table's file → Trash.
#[tauri::command(async)]
pub fn table_delete(bot: String, id: String) -> Result<(), String> {
    let p = tables::path(&home(), &bot, &id).map_err(e)?;
    tables::read(&home(), &bot, &id).map_err(e)?;
    trash(&p)
}

/// A new table from a CSV file you pick in macOS's dialog (the path never comes from the page). None = cancelled.
#[tauri::command(async)]
pub fn table_import_csv(bot: String, app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    owner_ok(&bot)?;
    let Some(f) = app.dialog().file().set_title("Import a CSV file").add_filter("CSV", &["csv", "txt"]).blocking_pick_file() else { return Ok(None) };
    let p = f.into_path().map_err(e)?;
    if std::fs::metadata(&p).map_err(e)?.len() > tables::MAX_BYTES as u64 {
        return Err("That file is over 5 MB.".into());
    }
    let text = String::from_utf8(std::fs::read(&p).map_err(e)?).map_err(|_| "That file is not UTF-8 text. Save it as CSV UTF-8 and try again.")?;
    let name = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Imported".into());
    let mut t = tables::from_csv(&name, &text).map_err(e)?;
    tables::create(&home(), &bot, &mut t).map_err(e)?;
    Ok(Some(t.id))
}

/// Save the table as CSV where you choose. false = cancelled.
#[tauri::command(async)]
pub fn table_export_csv(bot: String, id: String, app: tauri::AppHandle) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let t = tables::read(&home(), &bot, &id).map_err(e)?;
    let Some(f) = app.dialog().file().set_title("Export as CSV").set_file_name(format!("{}.csv", t.name.replace(['/', ':'], "-"))).blocking_save_file() else { return Ok(false) };
    let p = f.into_path().map_err(e)?;
    std::fs::write(&p, tables::to_csv(&t)).map_err(e)?;
    Ok(true)
}
