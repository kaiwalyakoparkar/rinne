import { invoke } from "@tauri-apps/api/core";
import type { Preview } from "../../api";
import type { SessInfo, WsInfo } from "../Sessions";

export type Track = { name: string; folder: string };
export type ProjState = { label: string; snooze_until: number; done: boolean; kept_active?: boolean; tracks: Track[]; folders: string[]; links: Record<string, string>; tasks_ok: Record<string, string>; free_notes?: boolean; ide?: boolean };
export type Check = { line: number; text: string; done: boolean };
export type Phase = { line: number; title: string; items: Check[] };
export type Notes = { have: string[]; phases: Phase[]; todos: Check[]; added: string[]; dir: string };
export type Info = { state: ProjState; notes: Notes };
export type FileNode = { name: string; rel: string; dir: boolean };
export type Opened = Preview & { at_ms: number; size: number; editable: boolean };
export type RepoInfo = { root: string; name: string; path: string; branch: string | null; changes: [string, string][]; branches: { name: string; current: boolean; at_ms: number }[]; commits: { hash: string; subject: string; author: string; at_ms: number }[] };
export type TaskInfo = { label: string; line: string; cwd: string; env: Record<string, string>; problem: string; terminal: string; state: string | null; exit_code: number | null };
export type Place = { slug: string; at: string; rel: string };

/** What the Sessions page gives each tab. `onNewSession` may return the new session's terminal, so a phase can be linked to it. */
export type TabProps = { ws: WsInfo; onError: (m: string) => void; onOpenSession: (term: string) => void; onNewSession: (opts?: { track?: string; prompt?: string }) => void | Promise<string | null | void>; /** A call of it waits for approval. */ waiting?: (s: SessInfo) => boolean; /** Show the Git tab, with this session picked when one is named. */ onOpenGit?: (session?: string) => void };

/** Done: you marked it so, or every session of it is merged and you did not mark it active. */
export const isDone = (ws: WsInfo, s?: ProjState) => !!s?.done || (!s?.kept_active && ws.sessions.length > 0 && !ws.sessions.some((x) => x.status === "active"));

export const proj = {
  read: (slug: string) => invoke<Info>("project_read", { slug }),
  marks: () => invoke<Record<string, ProjState>>("project_marks"),
  label: (slug: string, label: string) => invoke<void>("project_label", { slug, label }),
  snooze: (slug: string, until: number) => invoke<void>("project_snooze", { slug, until }),
  done: (slug: string, done: boolean) => invoke<void>("project_done", { slug, done }),
  track: (slug: string, from: string, to: string, folder: string) => invoke<void>("project_track", { slug, from, to, folder }),
  link: (slug: string, session: string, phase: string) => invoke<void>("project_link", { slug, session, phase }),
  attach: (slug: string, path: string) => invoke<void>("project_attach", { slug, path }),
  unattach: (slug: string, path: string) => invoke<void>("project_unattach", { slug, path }),
  addFile: (slug: string, path: string) => invoke<string>("project_add_file", { slug, path }),
  recent: (slug: string) => invoke<{ root: string; rel: string; at_ms: number }[]>("project_recent", { slug }),
  list: (slug: string, file: "tracker.md" | "todos.md", op: "tick" | "edit" | "remove" | "add", line: number | null, expect: string, value = "") => invoke<void>("project_list_change", { slug, file, op, line, expect, value }),
  noteSave: (slug: string, file: string, base: string | null, text: string, force: boolean) => invoke<void>("project_note_save", { slug, file, base, text, force }),
  tree: (slug: string, at: string, rel: string) => invoke<FileNode[]>("project_tree", { slug, at, rel }),
  find: (slug: string, at: string, q: string) => invoke<string[]>("project_find", { slug, at, q }),
  open: (slug: string, at: string, rel: string) => invoke<Opened>("project_open", { slug, at, rel }),
  stat: (slug: string, at: string, rel: string) => invoke<number | null>("project_stat", { slug, at, rel }),
  save: (slug: string, at: string, rel: string, base: string | null, text: string, force: boolean) => invoke<void>("project_save", { slug, at, rel, base, text, force }),
  newFolder: (slug: string, at: string, rel: string) => invoke<void>("project_new_folder", { slug, at, rel }),
  rename: (slug: string, at: string, from: string, to: string) => invoke<void>("project_rename", { slug, at, from, to }),
  trash: (slug: string, at: string, rel: string) => invoke<void>("project_trash", { slug, at, rel }),
  diff: (slug: string, at: string, rel: string) => invoke<{ against: string; patch: string }>("project_diff", { slug, at, rel }),
  finder: (slug: string, at: string, rel = "") => invoke<void>("project_finder", { slug, at, rel }),
  locate: (term: string, text: string) => invoke<Place>("project_locate", { term, text }),
  git: (slug: string, full: boolean) => invoke<RepoInfo[]>("project_git", { slug, full }),
  tasks: (slug: string) => invoke<TaskInfo[]>("task_list", { slug }),
  /** A string back = not started: show this exact text, then call again with it. */
  taskRun: (slug: string, label: string, accepted: string | null) => invoke<string | null>("task_run", { slug, label, accepted }),
  taskStop: (slug: string, label: string) => invoke<void>("task_stop", { slug, label }),
  taskOutput: (slug: string, label: string) => invoke<string>("task_output", { slug, label }),
  freeNotes: (slug: string, on: boolean) => invoke<void>("project_free_notes", { slug, on }),
  remove: (slug: string) => invoke<void>("project_remove", { slug }),
  ide: (slug: string, on: boolean) => invoke<void>("project_ide", { slug, on }),
  templates: () => invoke<Template[]>("template_list"),
  templateSave: (slug: string, name: string) => invoke<string[]>("template_save", { slug, name }),
  /** Returns the notes it wrote; ones the project has stay as they are. */
  templateApply: (slug: string, name: string) => invoke<string[]>("template_apply", { slug, name }),
  templateTrash: (name: string) => invoke<void>("template_trash", { name }),
};
export type Template = { name: string; files: string[]; builtin: boolean };

/** A change Claude Code proposes through the editor link (src-tauri/src/ide.rs), waiting for Accept or Reject. */
export type IdeDiff = { id: number; slug: string; session: string; at: string; rel: string; tab: string; patch: string; new_file: boolean };
export const ide = {
  diffs: () => invoke<IdeDiff[]>("ide_diffs"),
  answer: (id: number, accept: boolean) => invoke<void>("ide_answer", { id, accept }),
  /** Lines and characters from 0: [start line, start char, end line, end char]; null = just the open file. */
  selection: (slug: string, at: string, rel: string, sel: [number, number, number, number] | null, text: string) => invoke<void>("ide_selection", { slug, at, rel, sel, text }),
};
let selTimer: ReturnType<typeof setTimeout> | undefined;
/** A Viewer's onSelect for a file: tells the editor link a quarter second after the last change (Rinne sends it only to
 * a linked session whose own copy holds the file). */
export const ideSelect = (slug: string, at: string, rel: string) => (sel: [number, number, number, number] | null, text: string) => {
  clearTimeout(selTimer);
  selTimer = setTimeout(() => ide.selection(slug, at, rel, sel, text).catch(() => {}), 250);
};
/** Line and character (from 0) of a position in text. */
export const lineChar = (text: string, pos: number): [number, number] => { const before = text.slice(0, pos).split("\n"); return [before.length - 1, before[before.length - 1].length]; };

/** "src/a.rs" + "b.rs" = "src/b.rs" */
export const beside = (rel: string, name: string) => (rel.includes("/") ? `${rel.slice(0, rel.lastIndexOf("/"))}/${name}` : name);
export const base = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);
export const fileSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** A path in a terminal was clicked (SessionView): FilePanel opens it. */
export type OpenFile = { term: string; text: string; line?: number };
export const OPEN_FILE = "rinne-open-file";
