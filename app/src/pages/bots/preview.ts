// Dev-only (imported by preview.tsx): sample bots, chats and channels that really change when you click, so every part
// of the Bots page can be walked through in the browser. ?limit shows a usage limit, ?plan a plan, ?folder a folder question.
import { EMPTY_BOT } from "./types";

type Any = any;
const q = location.search;
const now = Date.now();
const iso = (minAgo: number) => new Date(now - minAgo * 60e3).toISOString();
const bot = (o: Any) => ({ ...EMPTY_BOT, repo: "/Users/you/code/lantern", memory: "", workspace: "lantern", terminal: `lantern--bot-${o.slug}`, state: null, activity: null, copy: `/Users/you/Rinne/workspaces/lantern/sessions/bot-${o.slug}/copy`, folder: "", muted: false, hidden: false, unread: false, last: "", last_at: "", asking: false, folder_ask: null, queued: 0, ...o });
const bots: Any[] = [
  bot({ slug: "triage-bot", name: "Triage bot", role: "Sorts new issues", colour: "gold", face: "0", tools: ["shell"], job: "When I ask, read new issues and suggest labels and a priority.", pinned: true, memory: "- Labels: bug, docs\n- P0 means data loss", state: "live", activity: q.includes("working") ? "working" : "blocked", asking: !q.includes("working") && !q.includes("limit"), last: "Three new issues. The crash looks urgent.", last_at: iso(4), backup_model: "haiku" }),
  bot({ slug: "review-partner", name: "Review partner", role: "Reads changes before you merge", colour: "blue", face: "2", model: "opus", effort: "high", job: "When I name a branch, read the changes.", state: "live", activity: "working", unread: true, last: "Reading the upload branch now.", last_at: iso(11), folder: "Code", queued: 1 }),
  bot({ slug: "docs-keeper", name: "Docs keeper", role: "Keeps the docs true", colour: "green", face: "4", job: "Compare the docs with the code.", state: "finished", last: "Two pages were out of date.", last_at: iso(60 * 26), folder: "Writing", muted: true }),
  bot({ slug: "release-notes", name: "Release notes", role: "Writes what changed", colour: "red", face: "7", job: "Write release notes.", terminal: null, workspace: null, copy: null, folder: "Writing" }),
  bot({ slug: "old-helper", name: "Old helper", role: "Retired", colour: "grey", face: "", job: "Nothing now.", hidden: true }),
];
// ?bc=working|run|history: Meow, a bot that replies in meows, with a schedule "How are you" (s9). Its first turn is its
// old job prompt, which the chat hides. working: you just sent a message; run: two runs of s9, the second still working.
const bc = new URLSearchParams(q).get("bc");
const sched = (p: string) => `${p}\n\n(Started by a Rinne schedule s9. If there is nothing to tell the user, reply with only [[no-update]])`;
const secs = (sAgo: number) => new Date(now - sAgo * 1000).toISOString();
const at = (id: string, kind: string, text: string, sAgo: number) => ({ id, kind, text, at: secs(sAgo), step: null });
if (bc) {
  bots.forEach((b) => (b.pinned = false));
  bots.unshift(bot({ slug: "meow", name: "Meow", role: "Replies in meows", colour: "gold", face: "1", job: "Reply to everything only in meows.", pinned: true, state: "live", activity: bc === "history" ? "done" : "working", last: "Mrrrow.", last_at: secs(12) }));
}
export const meowRuns = { first: now - 20 * 60e3 - 1000, second: now - 12e3 };
const meowItems = bc === "working" ? [
  at("j1", "user", "Reply to everything only in meows.", 3600), at("j2", "bot", "Meow.", 3598),
  at("m1", "user", "yo", 130), at("m2", "bot", "Meow! 😺 *tail flick* Mrrp?", 128),
  at("m3", "user", "what are you up to?", 12),
] : [
  at("j1", "user", "Reply to everything only in meows.", 3600), at("j2", "bot", "Meow.", 3598),
  at("m1", "user", "yo", 22 * 60), at("m2", "bot", "Meow! 😺 *tail flick* Mrrp?", 22 * 60 - 2),
  at("r1", "user", sched("How are you"), 20 * 60), at("r2", "bot", "Meow! 😺 *stretches* Mrrp mrrp. Meow?", 20 * 60 - 6),
  at("m3", "user", "haha ok", 16 * 60), at("m4", "bot", "Mrrrow. 🐾", 16 * 60 - 2),
  at("r3", "user", sched("How are you"), 12),
];
let folders = ["Code", "Writing"];
const memories: Record<string, string[]> = { "triage-bot": ["- Labels: bug, docs, feature", "- P0 means data loss for everyone", "- Ask before closing anything", "- The cache folder bug is #451", "- Reporter names stay out of summaries", "- Uploads over 2 GB fail on Safari"] };
const step = (id: string, text: string, tool: string, min: number, ms: number | null, o: Any = {}) => ({ id, kind: "step", text, at: iso(min), step: { tool, input: o.input ?? "file_path: issues/451.md", output: o.output ?? "# 451 Crash when the cache folder is missing\n\nSteps: delete the folder, then upload.", ms, failed: !!o.failed } });
const item = (id: string, kind: string, text: string, min: number) => ({ id, kind, text, at: iso(min), step: null });
const reply = "Three new issues. **#451 looks urgent.**\n\n| Issue | Label | Priority |\n|---|---|---|\n| #450 docs typo | docs | P3 |\n| #451 crash when the cache folder is missing | bug | P1 |\n| #452 search fails over 2 GB | bug | P2 |\n\n1. I read all three issues\n2. I checked `src/upload/chunk.ts`, where #451 starts\n   - the folder is created only once\n\n```ts\nif (!existsSync(cache)) mkdirSync(cache);\n```\n\n> The reporter says it happens on every start.\n\nSee https://example.com/issues/451 for the log. <b>This is text, not HTML.</b>";
const chats: Record<string, Any> = {
  "triage-bot": {
    id: "11111111-2222-4333-8444-555555555555",
    items: [
      item("y1", "user", "Good morning. Anything left from yesterday?", 60 * 24 + 20), item("y2", "bot", "Nothing open. Yesterday I labelled four issues.", 60 * 24 + 19),
      { ...item("u1", "user", "[Image #1]Any new issues today?\n\nAttached files:\n/Users/you/Rinne/bots/triage-bot/attachments/crash log.txt", 9), files: ["/Users/you/Rinne/bots/triage-bot/attachments/screenshot.png"] }, item("b0", "bot", "Let me look.", 9),
      step("s1", "Read issues/450.md", "Read", 8, 400), step("s2", "Read issues/451.md", "Read", 8, 900), step("s3", "Run `gh issue view 452`", "Bash", 7, 42000, { input: "command: gh issue view 452", output: "gh: not signed in", failed: true }), step("s4", "Read src/upload/chunk.ts", "Read", 6, 1200),
      item("b1", "bot", reply, 4),
      item("c1", "user", "[#release-room a1b2c3d4] You are in the channel #Release room as @triage-bot.\n\nLatest messages:\nThe user: @triage-bot is anything blocking the release?", 3), item("c2", "bot", "Only #451. @review-partner is the fix on the upload branch?", 2),
    ],
    asking: q.includes("plan") ? { id: "t9", questions: [], plan: "## Fix #451\n\n1. Create the cache folder on start\n2. Add a test\n3. Update the docs" } : q.includes("working") || q.includes("limit") ? null : { id: "t9", plan: null, questions: [
      { question: "Which label fits issue 451?", header: "Label", multiSelect: false, options: [{ label: "Bug", description: "Something is broken" }, { label: "Docs", description: "Text only" }, { label: "Feature request", description: "New behaviour" }] },
      { question: "Which areas should I check first?", header: "Areas", multiSelect: true, options: [{ label: "Upload", description: "src/upload" }, { label: "Search", description: "src/search" }] }] },
    limit: q.includes("limit") ? "You've hit your session limit · resets 3pm" : null, used: 164000, window: 1000000, model: "claude-sonnet-5-5",
  },
  "review-partner": { id: "21111111-2222-4333-8444-555555555555", items: [item("r1", "user", "Please read the upload branch", 14), step("rs1", "Read src/upload/chunk.ts", "Read", 13, 800), step("rs2", "Run `cargo test`", "Bash", 12, null, { output: "" }), item("r2", "bot", "Reading the upload branch now.", 11)], asking: null, limit: null, used: 870000, window: 1000000, model: "claude-opus-5-5" },
  meow: { id: "81111111-2222-4333-8444-555555555555", items: meowItems, asking: null, limit: null, used: 60000, window: 1000000, model: "claude-sonnet-5-5" },
  "docs-keeper": { id: "31111111-2222-4333-8444-555555555555", items: [item("d1", "user", "Check the config page", 60 * 27), item("d2", "bot", "Two pages were out of date.", 60 * 26)], asking: null, limit: null, used: 42000, window: 1000000, model: "claude-sonnet-5-5" },
};
const marks: Record<string, Any> = {};
const m = (slug: string) => (marks[slug] ??= { reactions: slug === "triage-bot" ? { b1: ["👍"] } : {}, pins: slug === "triage-bot" ? ["b1"] : [], hidden: [], queue: slug === "review-partner" ? [{ id: "q1", text: "Then look at the retry code as well" }] : [], n: 0, model_now: "" });
const earlier: Record<string, Any> = { "41111111-2222-4333-8444-555555555555": { title: "Label clean-up in October", archived: false, at_ms: now - 20 * 864e5, size: 48000, resumable: true }, "51111111-2222-4333-8444-555555555555": { title: "First run", archived: true, at_ms: now - 40 * 864e5, size: 9000, resumable: false } };
const names: Record<string, Any> = {};
const of = (slug: string) => bots.find((b) => b.slug === slug)!;
const say = (slug: string, text: string) => {
  const c = (chats[slug] ??= { id: crypto.randomUUID(), items: [], asking: null, limit: null, used: 12000, window: 1000000, model: "claude-sonnet-5-5" });
  c.items = [...c.items, { ...item(`n${Date.now()}`, "user", text, 0), at: new Date().toISOString() }];
  m(slug).n++;
  of(slug).activity = "working";
  setTimeout(() => {
    const at = new Date().toISOString();
    c.items = [...c.items, { ...step(`ns${Date.now()}`, "Read README.md", "Read", 0, 700), at }, { ...item(`nb${Date.now()}`, "bot", `You said: *${text.slice(0, 80)}*. This is sample data.`, 0), at }];
    Object.assign(of(slug), { activity: "done", last: "You said something.", last_at: at });
    m(slug).n++;
    const next = m(slug).queue.shift();
    if (next) say(slug, next.text);
  }, 3500);
};
const channels: Any[] = [{ channel: { slug: "release-room", name: "Release room", bots: ["triage-bot", "review-partner", "docs-keeper"] }, memory: "- Releases go out on Thursdays", max_hops: 6, running: null, messages: [
  { id: "1", from: "you", text: "@triage-bot is anything blocking the release?", at_ms: now - 180e3, hop: 0 }, { id: "2", from: "triage-bot", text: "Only **#451**. @review-partner is the fix on the upload branch?", at_ms: now - 150e3, hop: 0 }, { id: "3", from: "review-partner", text: "Yes, commit `e4f5a6b`. Tests pass.", at_ms: now - 100e3, hop: 1 }, { id: "4", from: "", text: "@docs-keeper did not answer. It was busy for 10 minutes.", at_ms: now - 60e3, hop: 0 }] }];
const ch = (slug: string) => channels.find((c) => c.channel.slug === slug)!;
const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const chatRows = (slug: string) => {
  const c = chats[slug];
  return [...(c ? [{ id: c.id, title: c.items[0]?.text ?? "New chat", archived: false, at_ms: now - 240e3, size: 120000, current: true, resumable: true, text: c.items }] : []), ...(slug === "triage-bot" ? Object.entries(earlier).map(([id, e]) => ({ id, current: false, text: [item("e1", "user", "Which labels are unused?", 999)], ...e })) : [])].map((r) => ({ ...r, ...names[r.id] }));
};
if (q.includes("folder")) of("triage-bot").folder_ask = "/Users/you/data/specs";

// Tables: keyed by "<bot>/<id>" ("" = shared).
const col = (id: string, name: string, kind = "text", choices: string[] = []) => ({ id, name, kind, choices });
const STATUS = ["New", "Talking", "Waiting", "Customer", "Past"];
const tables: Record<string, Any> = {
  "/people-1a2b": { id: "people-1a2b", name: "People", rev: 3, free: [], columns: [col("n", "Name"), col("c", "Company"), col("e", "Email", "link"), col("s", "Status", "choice", STATUS), col("d", "Next step date", "date"), col("x", "Notes")],
    views: [{ name: "Status board", layout: "board", sort: "", desc: false, filter: "", group: "s", hidden: [] }],
    rows: [{ id: "r1", cells: { n: "Ada Lovelace", c: "Analytical", e: "mailto:ada@example.com", s: "Talking", d: "2026-12-04" } }, { id: "r2", cells: { n: "Grace Hopper", c: "Navy", s: "Customer" } }, { id: "r3", cells: { n: "Alan Turing", s: "New", x: "Met at the meetup" } }] },
  "triage-bot/labels-9f8e": { id: "labels-9f8e", name: "Labels", rev: 1, free: [], columns: [col("l", "Label"), col("u", "Uses", "number"), col("k", "Kept", "checkbox")], views: [], rows: [{ id: "a", cells: { l: "bug", u: "41", k: "true" } }, { id: "b", cells: { l: "docs", u: "12", k: "true" } }, { id: "c", cells: { l: "later", u: "2" } }] },
};
const tkey = (bot: string, id: string) => `${bot}/${id}`;
const tget = (bot: string, id: string) => { const t = tables[tkey(bot, id)]; if (!t) throw "No such table."; return t; };
const tbump = (t: Any) => { t.rev++; return JSON.parse(JSON.stringify(t)); };
const tnew = (bot: string, name: string, columns: Any[], rows: Any[] = [], views: Any[] = []) => { const id = `${slugOf(name)}-${Math.random().toString(16).slice(2, 6)}`; tables[tkey(bot, id)] = { id, name, rev: 1, free: [], columns: columns.length ? columns : [col("n", "Name")], rows, views }; return id; };
const tableHandlers: Record<string, (a: Any) => unknown> = {
  table_list: ({ bot }) => Object.entries(tables).filter(([k]) => k.startsWith(`${bot}/`)).map(([, t]) => ({ id: t.id, name: t.name, rows: t.rows.length, columns: t.columns.length, free: t.free })),
  table_get: ({ bot, id }) => JSON.parse(JSON.stringify(tget(bot, id))),
  table_create: ({ bot, name, columns }) => tnew(bot, name, columns),
  table_contacts: ({ bot }) => [tnew(bot, "People", [col("n", "Name"), col("s", "Status", "choice", STATUS), col("d", "Next step date", "date")], [], [{ name: "Status board", layout: "board", sort: "", desc: false, filter: "", group: "s", hidden: [] }]), tnew(bot, "Companies", [col("n", "Name"), col("w", "Website", "link")]), tnew(bot, "Activity log", [col("d", "Date", "date"), col("w", "What happened")])],
  table_save: ({ bot, table }) => { const t = tget(bot, table.id); if (table.rev !== t.rev) throw "This table changed meanwhile (a bot or another window wrote to it). Look again, then retry."; Object.assign(t, { ...table, rows: t.rows, columns: table.columns.map((c: Any, i: number) => ({ ...c, id: c.id || `c${Date.now()}${i}` })) }); return tbump(t); },
  table_row: ({ bot, id, row, cells }) => { const t = tget(bot, id); const r = t.rows.find((x: Any) => x.id === row); const set = Object.fromEntries(Object.entries(cells).map(([k, v]) => [t.columns.find((c: Any) => c.id === k || c.name === k)?.id ?? k, v])); if (r) Object.assign(r.cells, set); else t.rows.push({ id: row || `r${Date.now()}`, cells: set }); return tbump(t); },
  table_row_delete: ({ bot, id, row }) => { const t = tget(bot, id); t.rows = t.rows.filter((r: Any) => r.id !== row); return tbump(t); },
  table_delete: ({ bot, id }) => { delete tables[tkey(bot, id)]; return null; },
  table_import_csv: ({ bot }) => tnew(bot, "Imported", [col("a", "Title"), col("b", "Owner")], [{ id: "i1", cells: { a: "From a CSV", b: "you" } }]),
  table_export_csv: () => true,
  table_write_preview: () => ({ bot: "Triage bot", table: "People", columns: ["Name", "Company", "Status", "Next step date"], changes: [
    { action: "add", cells: ["Linus Torvalds", "Kernel", "Lead", ""], changed: [0, 1, 2], problem: "", bad: [[2, "Lead is not a Status choice: New, Talking, Waiting, Customer, Past."]] },
    { action: "edit", cells: ["Ada Lovelace", "Analytical", "Customer", "2026-12-09"], changed: [2, 3], problem: "", bad: [] },
    { action: "delete", cells: ["Alan Turing", "", "New", ""], changed: [], problem: "", bad: [] }], fails: "Lead is not a Status choice: New, Talking, Waiting, Customer, Past." }),
};

export const botHandlers: Record<string, (a: Any) => unknown> = {
  ...tableHandlers,
  bot_list: () => bots.map((b) => ({ ...b, queued: m(b.slug).queue.length, memory: (memories[b.slug] ?? []).join("\n") })),
  bot_folders: () => folders,
  bot_folder: ({ old, new: n }) => { folders = !old ? [...folders, n] : n ? folders.map((f) => (f === old ? n : f)) : folders.filter((f) => f !== old); bots.forEach((b) => { if (b.folder === old && old) b.folder = n; }); return folders; },
  bot_roster_set: ({ slug, patch: { seen: _seen, ...p } }) => { Object.assign(of(slug), p); return null; },
  bot_save: ({ bot: b, create }) => { if (!b.name || !b.job || !b.repo) throw `Fill in: ${[!b.name && "Name", !b.job && "What should it do?", !b.repo && "Repo"].filter(Boolean).join(", ")}`; const slug = create ? slugOf(b.name) : b.slug; if (create) bots.push(bot({ ...b, slug, state: null })); else Object.assign(of(slug), b); return slug; },
  bot_duplicate: ({ slug }) => { const b = of(slug); bots.push(bot({ ...b, slug: `${slug}-copy`, name: `${b.name} copy`, pinned: false, state: null, last: "", last_at: "" })); return `${slug}-copy`; },
  bot_delete: ({ slug }) => { bots.splice(bots.indexOf(of(slug)), 1); return null; },
  bot_start: ({ slug }) => { Object.assign(of(slug), { state: "live", activity: "idle", workspace: "lantern", terminal: `lantern--bot-${slug}` }); return ""; },
  bot_stop: ({ slug }) => { Object.assign(of(slug), { state: null, activity: null }); return null; },
  bot_pause: ({ slug }) => { of(slug).activity = "done"; return null; },
  bot_resume: ({ slug }) => { say(slug, "Continue where you stopped."); return null; },
  bot_new_chat: ({ slug }) => { const c = chats[slug]; if (c) earlier[c.id] = { title: c.items[0]?.text ?? "Chat", archived: false, at_ms: Date.now(), size: 1000, resumable: true }; chats[slug] = { id: crypto.randomUUID(), items: [], asking: null, limit: null, used: 0, window: 1000000, model: "" }; Object.assign(of(slug), { state: "live", activity: "idle", asking: false }); m(slug).n++; return null; },
  bot_chat_open: ({ slug }) => { m(slug).n++; return null; },
  bot_use_backup: ({ slug }) => { chats[slug].limit = null; m(slug).model_now = of(slug).backup_model; m(slug).n++; return null; },
  bot_thread: () => [],
  bot_chat: ({ slug, chat, stamp }) => {
    const c = chats[slug], k = m(slug), old = chat && chat !== c?.id ? earlier[chat] : null;
    const s = `${slug}|${chat}|${k.n}|${c?.items.length}|${JSON.stringify(k)}|${!!c?.asking}`;
    if (s === stamp) return null;
    if (old) return { stamp: s, id: chat, current: false, title: names[chat]?.name ?? old.title, items: [item("e1", "user", "Which labels are unused?", 30000), item("e2", "bot", "Three: `wontfix`, `legacy` and `later`.", 29999)], model: "claude-sonnet-5-5", used: 22000, window: 1000000, asking: null, limit: null, ...k };
    return { stamp: s, id: c?.id ?? "", current: true, title: names[c?.id]?.name ?? c?.items.find((i: Any) => i.kind === "user" && i.text !== of(slug).job)?.text.slice(0, 50) ?? "New chat", items: c?.items ?? [], model: c?.model ?? "", used: c?.used ?? 0, window: c?.window ?? 1000000, asking: c?.asking ?? null, limit: c?.limit ?? null, ...k, queue: [...k.queue], pins: [...k.pins], hidden: [...k.hidden], reactions: { ...k.reactions } };
  },
  bot_chats: ({ slug, q: w }) => chatRows(slug).map(({ text, ...r }) => ({ ...r, title: r.name ?? r.title, hits: w ? text.filter((i: Any) => i.kind !== "step" && i.text.toLowerCase().includes(w.toLowerCase())).slice(0, 5).map((i: Any) => [i.id, i.text.slice(0, 80)]) : [] })).filter((r) => !w || r.hits.length || r.title.toLowerCase().includes(w.toLowerCase())),
  bot_chat_name: ({ id, name, archived }) => { names[id] = { name, archived }; return null; },
  bot_mark: ({ slug, kind, id, value }) => { const k = m(slug), t = (l: string[], x: string) => (l.includes(x) ? l.filter((y) => y !== x) : [...l, x]); if (kind === "react") k.reactions = { ...k.reactions, [id]: t(k.reactions[id] ?? [], value) }; else if (kind === "pin") k.pins = t(k.pins, id); else k.hidden = t(k.hidden, id); return null; },
  bot_say: ({ slug, text }) => { say(slug, text); return null; },
  bot_post: ({ slug, text }) => { const b = of(slug); if (b.activity === "working" && b.when_busy !== "interrupt") { m(slug).queue.push({ id: crypto.randomUUID(), text }); return "queued"; } say(slug, text); return "sent"; },
  bot_queue_set: ({ slug, id, text }) => { const k = m(slug); k.queue = text ? k.queue.map((x: Any) => (x.id === id ? { id, text } : x)) : k.queue.filter((x: Any) => x.id !== id); return null; },
  bot_queue_now: ({ slug, id }) => { const k = m(slug), x = k.queue.find((y: Any) => y.id === id); k.queue = k.queue.filter((y: Any) => y.id !== id); if (x) say(slug, x.text); return null; },
  bot_answer: ({ slug, answers }) => { chats[slug].asking = null; of(slug).asking = false; say(slug, `(answered ${JSON.stringify(answers)})`); return null; },
  bot_answer_skip: ({ slug }) => { chats[slug].asking = null; Object.assign(of(slug), { asking: false, activity: "done" }); m(slug).n++; return null; },
  bot_plan: ({ slug, approve }) => { chats[slug].asking = null; of(slug).asking = false; say(slug, approve ? "(plan approved)" : "(keep planning)"); return null; },
  bot_allow_folder: ({ slug }) => { of(slug).folder_ask = null; return null; },
  bot_side_question: () => new Promise((r) => setTimeout(() => r("About **two minutes** per issue, going by this chat."), 1200)),
  bot_memories: ({ slug }) => memories[slug] ?? [],
  bot_memory_set: ({ slug, old, new: n }) => { const l = memories[slug] ?? []; memories[slug] = old ? l.flatMap((x) => (x === old ? (n ? [`- ${n}`] : []) : [x])) : [...l, `- ${n}`]; return memories[slug]; },
  bot_skills: () => [["changelog", "Yours"], ["code-review", "Yours"], ["deploy", "This repo"], ["docs:style", "Plugin docs"], ["pdf", "Yours"], ["qa:smoke", "Plugin qa"]],
  bot_files: () => ({ copy: "/Users/you/Rinne/workspaces/lantern/sessions/bot-triage-bot/copy", changes: ["src/upload/chunk.ts"], attachments: [["crash log.txt", 8400], ["screenshot.png", 420000]], chats: 3, chat_bytes: 1770000 }),
  bot_attach: () => ["/Users/you/Rinne/bots/triage-bot/attachments/crash log.txt"],
  bot_attachment_remove: () => null, bot_reveal: () => null, bot_dictate: () => null, bot_attach_dropped: () => [], bot_attach_bytes: ({ name }) => `/Users/you/Rinne/bots/triage-bot/attachments/${name}`, bot_attachment_thumb: ({ path }) => (/\.png$/.test(path) ? `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"><rect width="4" height="3" fill="#d97757"/><rect x="0.5" y="0.5" width="1.5" height="2" fill="#fff"/></svg>')}` : null),
  bot_export: () => true,
  bot_defaults_get: () => null, bot_defaults_set: () => null,
  bot_past_chats: () => [{ id: "61111111-2222-4333-8444-555555555555", title: "Why does the upload retry three times?", at_ms: now - 3 * 864e5, size: 52000, imported: false }, { id: "71111111-2222-4333-8444-555555555555", title: "Set up the release script", at_ms: now - 9 * 864e5, size: 18000, imported: true }],
  bot_past_import: () => null,
  bot_teach_draft: () => new Promise((r) => setTimeout(() => r("---\nname: label-new-issues\ndescription: Label new issues the way this team does\n---\n\n# Label new issues\n\n## When\nThe user asks to sort new issues.\n\n## Steps\n1. Read each issue.\n2. Pick one of: bug, docs, feature.\n3. Give a priority and one line why.\n\n## Watch out\n- P0 means data loss for everyone.\n"), 1200)),
  bot_taught: () => [{ name: "label-new-issues", text: "---\nname: label-new-issues\n---" }],
  bot_teach_save: ({ name }) => name,
  bot_taught_delete: () => null,
  bot_import_pick: () => ({ token: "t1", name_free: true, pack: { bot: { ...EMPTY_BOT, name: "Standup helper", role: "Writes the daily standup", face: "5", colour: "teal", job: "Each morning, read yesterday's merged pull requests and write a three-line standup.", mode: "plan" }, memory: "- Keep it to three lines\n- Mention blockers first\n", tables: [{ id: "people-1", name: "People", rows: [{}, {}], columns: [], views: [], free: [], rev: 1 }], routines: [{ name: "Morning standup", prompt: "Write today's standup.", when: { kind: "weekdays", time: 540 } }], skills: [["standup-format", "---\nname: standup-format\n---"]] } }),
  bot_import: ({ name }) => { const slug = slugOf(name); bots.push(bot({ slug, name, role: "Writes the daily standup", colour: "teal", face: "5", job: "Each morning, write a standup.", mode: "plan" })); return { slug, routines: [] }; },
  bot_history_delete: () => { for (const k in earlier) delete earlier[k]; return 2; },
  channel_list: () => channels.map((c) => c.channel),
  channel_save: ({ channel: c }) => { const slug = c.slug || slugOf(c.name); if (c.slug) ch(slug).channel = c; else channels.push({ channel: { ...c, slug }, memory: "", max_hops: 6, running: null, messages: [] }); return slug; },
  channel_open: ({ slug }) => ({ ...ch(slug), messages: [...ch(slug).messages] }),
  channel_memory_set: ({ slug, text }) => { ch(slug).memory = text; return null; },
  channel_delete: ({ slug }) => { channels.splice(channels.indexOf(ch(slug)), 1); return null; },
  channel_stop: ({ slug }) => { ch(slug).running = null; return null; },
  channel_post: ({ slug, text }) => {
    const c = ch(slug), to = c.channel.bots.filter((b: string) => text.includes(`@${b}`) || text.includes("@all"));
    c.messages.push({ id: crypto.randomUUID(), from: "you", text, at_ms: Date.now(), hop: 0 });
    to.forEach((b: string, i: number) => { setTimeout(() => { c.running = { bot: b, hops: 0 }; }, i * 3000 + 100); setTimeout(() => { c.messages.push({ id: crypto.randomUUID(), from: b, text: `Sample answer from ${b}.`, at_ms: Date.now(), hop: 0 }); if (i === to.length - 1) c.running = null; }, i * 3000 + 3000); });
    return to;
  },
};
