import { ReactNode, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { failed } from "../api";
import { pick } from "../pick";
import { useNav } from "../shell/nav";
import { ACTIONS, FIXED, keyLabel, loadPrefs, Prefs, pressed, SessionDefaults, setPref, shortcuts, themeNow, usePrefs } from "../prefs";
import { TestNotice } from "./Setup";
import { MODELS, MODES } from "./sessions/NewSession";
import { LANGUAGES, t } from "../i18n";

const PLACES: [string, string][] = [["top-left", t("Top left")], ["top-center", t("Top centre")], ["top-right", t("Top right")], ["bottom-left", t("Bottom left")], ["bottom-center", t("Bottom centre")], ["bottom-right", t("Bottom right")], ["left-center", t("Left edge")], ["right-center", t("Right edge")]];
const ACCENTS:[string, string][] = [["gold", t("Gold")], ["blue", t("Blue")], ["green", t("Green")], ["violet", t("Violet")], ["red", t("Red")], ["teal", t("Teal")]];

function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <button role="switch" aria-checked={on} aria-label={label} disabled={disabled} className="st-switch" onClick={() => onChange(!on)}><span /></button>;
}
function Line({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return <div className="li st-line"><span className="st-what"><b>{title}</b>{sub && <span className="small">{sub}</span>}</span><span className="st-set">{children}</span></div>;
}
function Section({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return <section className="stack" aria-label={title}><div className="row" style={{ flexWrap: "wrap", rowGap: 4 }}><h2>{title}</h2>{sub && <span className="small">{sub}</span>}</div><div className="card card--list">{children}</div></section>;
}

/** Saved when the field loses focus or on Return; Esc puts the saved name back. */
function NameInput({ name, onSave }: { name: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(name);
  const save = () => { const n = v.trim(); if (n !== name) onSave(n); else setV(name); };
  return <input className="input" aria-label={t("Your name")} placeholder={t("You")} maxLength={40} autoComplete="name" spellCheck={false} value={v} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { setV(name); requestAnimationFrame(() => (e.target as HTMLInputElement).blur()); } }} style={{ width: 220 }} />;
}

/** Settings: how Rinne looks, tells you things and starts sessions. Connections holds sign-ins and tool servers. */
export function Settings({ onError }: { onError: (m: string) => void }) {
  const go = useNav();
  const p = usePrefs();
  const [shells, setShells] = useState<string[]>(["/bin/zsh"]);
  useEffect(() => { loadPrefs(); invoke<string[]>("settings_shells").then((l) => { if (l?.length) setShells(l); }).catch(() => {}); }, []);
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K] | null) => setPref(k, v).catch((e) => onError(failed(t("save the setting"), e)));
  const level = p.notify === false || p.notify === "none" ? "none" : p.notify === "needs" ? "needs" : "all";
  const pick1 = (value: string | number, options: [string | number, string][], label: string, onChange: (v: string) => void) => (
    <select className="input" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
  );
  return (
    <div className="main--centered"><div>
      <header className="titles stack" style={{ gap: 8 }}><h1>{t("Settings")}</h1><p className="sub">{t("Saved on this Mac. Sign-ins and tool servers are in")}{" "}<a onClick={() => go({ page: "connections" })}>{t("Connections")}</a>.</p></header>
      <Section title={t("You")}>
        <Line title={t("Your name")} sub={t("Shown at the bottom of the sidebar. Empty shows You.")}><NameInput key={p.name ?? ""} name={p.name ?? ""} onSave={(v) => set("name", v || null)} /></Line>
      </Section>
      <Section title={t("Look")}>
        <Line title={t("Theme")} sub={t("System follows macOS.")}>
          <span className="seg" role="radiogroup" aria-label={t("Theme")}>{(["system", "light", "dark"] as const).map((t) => <button key={t} role="radio" aria-checked={(p.theme ?? themeNow(p)) === t} aria-selected={(p.theme ?? themeNow(p)) === t} onClick={() => set("theme", t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}</span>
        </Line>
        <Line title={t("Accent")}>
          <span className="row" role="radiogroup" aria-label={t("Accent")} style={{ gap: 8 }}>{ACCENTS.map(([id, name]) => <button key={id} role="radio" aria-checked={(p.accent ?? "gold") === id} aria-label={name} title={name} className="st-dot" data-accent={id} onClick={() => set("accent", id)}><span /></button>)}</span>
        </Line>
        <Line title={t("Language")} sub={t("System follows macOS. Words not translated yet stay in English.")}>{pick1(p.language ?? "system", LANGUAGES, t("Language"), (v) => setPref("language", v).then(() => location.reload(), (e) => onError(failed(t("save the setting"), e))))}</Line>
        <Line title={t("Text size")} sub={t("The whole window, terminals included.")}>{pick1(p.text_size ?? 100, [90, 100, 110, 120, 130].map((n) => [n, n === 100 ? t("Normal") : `${n} %`]), t("Text size"), (v) => set("text_size", Number(v)))}</Line>
        <Line title={t("Terminal colours")}>{pick1(p.term_theme ?? "match", [["dark", t("Dark")], ["light", t("Light")], ["match", t("Same as the app")], ["contrast", t("High contrast")]], t("Terminal colours"), (v) => set("term_theme", v as Prefs["term_theme"]))}</Line>
        <Line title={t("Terminal text size")}>{pick1(p.term_font ?? 13, [10, 11, 12, 13, 14, 15, 16, 18, 20].map((n) => [n, `${n} px`]), t("Terminal text size"), (v) => set("term_font", Number(v)))}</Line>
      </Section>
      <Section title={t("Notifications")} sub={t("Only while Rinne is in the background. The Dock icon always counts what needs you.")}>
        <Line title={t("Tell me about")} sub={t("Needs me: approvals, trust questions, failed runs and your flows’ own notifications.")}>{pick1(level, [["all", t("Everything")], ["needs", t("Only what needs me")], ["none", t("Nothing")]], t("Tell me about"), (v) => set("notify", v as "all" | "needs" | "none"))}</Line>
        <Line title={t("Sound")} sub={t("Play a sound with each notification.")}><Switch on={p.sound === true} label={t("Sound")} onChange={(v) => set("sound", v)} /></Line>
        <Line title={t("Try it")} sub={t("Shows one even when notifications are set to Nothing.")}><TestNotice /></Line>
      </Section>
      <Keys onError={onError} />
      <Section title={t("This Mac")}>
        <LoginItem onError={onError} />
        <Line title={t("Keep the Mac awake while agents work")} sub={t("The screen can still turn off. Closing the lid still sleeps.")}><Switch on={p.keep_awake === true} label={t("Keep awake")} onChange={(v) => set("keep_awake", v)} /></Line>
        <Line title={t("Shell")} sub={t("For plain terminal sessions. Claude Code itself always starts from zsh.")}>{pick1(p.shell ?? "/bin/zsh", shells.map((x) => [x, x]), t("Shell"), (v) => set("shell", v))}</Line>
      </Section>
      <Section title={t("At a glance")} sub={t("What works, what needs you and what just finished, while Rinne is open.")}>
        <Line title={t("Menu bar icon")} sub={t("Shows how many need you. Its menu opens each one, Rinne, or quits.")}><Switch on={p.menu_bar === true} label={t("Menu bar icon")} onChange={(v) => set("menu_bar", v)} /></Line>
        <Line title={t("Floating panel")} sub={t("A small window that stays on top of other apps. Click a row to open it.")}><Switch on={p.dock_panel === true} label={t("Floating panel")} onChange={(v) => set("dock_panel", v)} /></Line>
        <Line title={t("Panel place")}>{pick1(p.dock_place ?? "top-center", PLACES, t("Panel place"), (v) => set("dock_place", v))}</Line>
        <Line title={t("Open links from chats in")} sub={t("Rinne’s browser keeps its own cookies and data, apart from your browser’s.")}>{pick1(p.links_in ?? "browser", [["browser", t("Your default browser")], ["rinne", t("Rinne’s browser")]], t("Open links in"), (v) => set("links_in", v as "browser" | "rinne"))}</Line>
        <Line title={t("Hide the panel when nothing is going on")}><Switch on={p.dock_hide_idle === true} label={t("Hide the panel when idle")} onChange={(v) => set("dock_hide_idle", v)} /></Line>
      </Section>
      <Limits onError={onError} />
      <Defaults onError={onError} />
    </div></div>
  );
}

function LoginItem({ onError }: { onError: (m: string) => void }) {
  const [state, setState] = useState("");
  useEffect(() => { invoke<string>("login_item", { on: null }).then(setState).catch(() => setState("no")); }, []);
  const set = (on: boolean) => invoke<string>("login_item", { on }).then(setState, (e) => onError(failed(t("change open at login"), e)));
  const sub = state === "no" ? t("Only the Rinne in your Applications folder can be opened at login.") : state === "ask" ? t("macOS wants your OK: System Settings → General → Login Items.") : t("Opens Rinne when you sign in, so schedules run.");
  return <Line title={t("Open at login")} sub={sub}><Switch on={state === "on" || state === "ask"} label={t("Open at login")} disabled={!state || state === "no"} onChange={set} /></Line>;
}

function Keys({ onError }: { onError: (m: string) => void }) {
  const p = usePrefs();
  const now = shortcuts(p);
  const [rec, setRec] = useState<string | null>(null);
  const [problem, setProblem] = useState<[string, string] | null>(null);
  const save = async (id: string, k: string | null) => {
    const keys = { ...(p.keys ?? {}) };
    if (k === null) delete keys[id]; else keys[id] = k;
    setRec(null);
    try { await setPref("keys", Object.keys(keys).length ? keys : null); setProblem(null); } catch (e) { setProblem([id, String(e)]); }
  };
  // While listening, the menu bar gives its shortcuts up; otherwise it would take the keys before this page sees them.
  useEffect(() => {
    if (!rec) return;
    invoke("keys_recording", { on: true }).catch(() => {});
    const key = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === "Escape") return setRec(null);
      const k = pressed(e);
      if (k) save(rec, k);
    };
    const off = () => setRec(null);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", off);
    return () => { window.removeEventListener("keydown", key, true); window.removeEventListener("blur", off); invoke("keys_recording", { on: false }).catch(() => {}); };
  }, [rec]);
  return (
    <Section title={t("Keyboard shortcuts")} sub={t("The menu bar follows.")}>
      {ACTIONS.map(([id, what, d]) => (
        <Line key={id} title={what} sub={problem?.[0] === id ? <span role="alert" style={{ color: "var(--danger)" }}>{problem[1].replace(/^Error:\s*/, "")}</span> : undefined}>
          {(p.keys?.[id] ?? d) !== d && <button className="btn btn--ghost btn--sm" title={d ? t("Back to {keyLabel}", { keyLabel: keyLabel(d) }) : t("Back to none")} onClick={() => save(id, null)}>{t("Reset")}</button>}
          {now[id] && rec !== id && <button className="btn btn--ghost btn--sm" aria-label={t("Remove the shortcut of {what}", { what: what })} onClick={() => save(id, "")}>✕</button>}
          <button className="btn btn--secondary btn--sm st-key" aria-label={t("Shortcut for {what}: {x}. Change", { what: what, x: now[id] ? keyLabel(now[id]) : "none" })} onClick={() => { setProblem(null); setRec(rec === id ? null : id); }}>{rec === id ? t("Press keys… (Esc)") : now[id] ? keyLabel(now[id]) : t("None")}</button>
        </Line>
      ))}
      {FIXED.map(([k, what]) => <Line key={k} title={what} sub={t("Can’t be changed.")}><kbd>{keyLabel(k)}</kbd></Line>)}
      {!!p.keys && <div className="li"><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={() => setPref("keys", null).catch((e) => onError(failed(t("reset the shortcuts"), e)))}>{t("Reset all")}</button></div>}
    </Section>
  );
}

function Limits({ onError }: { onError: (m: string) => void }) {
  const p = usePrefs();
  const l = p.list_limits ?? { count: 30, days: 30 };
  const set = (v: Partial<typeof l>) => setPref("list_limits", { ...l, ...v }).catch((e) => onError(failed(t("save the setting"), e)));
  const opt = (value: number, all: number[], unit: string, label: string, f: (n: number) => void) => <select className="input" aria-label={label} value={value} onChange={(e) => f(Number(e.target.value))}>{[...new Set([...all, value])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} {unit}</option>)}</select>;
  return (
    <Section title={t("Lists")} sub={t("Older sessions fold into “older”.")}>
      <Line title={t("Sessions shown before folding")}>{opt(l.count, [10, 20, 30, 50, 100, 200], "sessions", t("Sessions shown"), (count) => set({ count }))}</Line>
      <Line title={t("Fold sessions older than")}>{opt(l.days, [3, 7, 14, 30, 90, 365], "days", t("Days"), (days) => set({ days }))}</Line>
    </Section>
  );
}

function Defaults({ onError }: { onError: (m: string) => void }) {
  const p = usePrefs();
  const saved = JSON.stringify(p.session_defaults ?? {});
  const [d, setD] = useState<SessionDefaults>(p.session_defaults ?? {});
  const [problem, setProblem] = useState("");
  useEffect(() => { setD(JSON.parse(saved)); }, [saved]);
  const up = (v: Partial<SessionDefaults>) => { setProblem(""); setD({ ...d, ...v }); };
  const changed = JSON.stringify(d) !== saved;
  const dirs = d.add_dirs ?? [];
  const save = () => setPref("session_defaults", d).catch((e) => setProblem(failed(t("save the defaults"), e)));
  const addDir = async () => { const x = await pick("folder", t("Choose a folder sessions may also use")).catch((e) => { onError(String(e)); return null; }); if (x && !dirs.includes(x)) up({ add_dirs: [...dirs, x] }); };
  const sel = (label: string, value: string, options: string[][], f: (v: string) => void) => <label className="field">{label}<select className="input" value={value} onChange={(e) => f(e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>;
  return (
    <section className="stack" aria-label={t("New sessions")}>
      <div className="row" style={{ flexWrap: "wrap", rowGap: 4 }}><h2>{t("New sessions")}</h2><span className="small">{t("What New session starts with. A project can have its own. Rinne’s approvals apply in every mode.")}</span></div>
      <div className="card card--pad">
        <div className="grid2">
          {sel(t("Model"), d.model ?? "", MODELS.some(([m]) => m === (d.model ?? "")) ? MODELS : [...MODELS, [d.model!, d.model!]], (model) => up({ model }))}
          {sel(t("Effort"), d.effort ?? "", ["", "low", "medium", "high", "xhigh", "max"].map((v) => [v, v || t("Default")]), (effort) => up({ effort }))}
          {sel(t("Permission mode"), d.mode ?? "", MODES, (mode) => up({ mode }))}
          {sel(t("Chrome"), d.chrome == null ? "" : d.chrome ? "on" : "off", [["", t("Claude Code’s default")], ["on", t("On")], ["off", t("Off")]], (v) => up({ chrome: v === "" ? null : v === "on" }))}
        </div>
        <label className="field">{t("Command before claude (optional)")}<input className="input mono" value={d.pre ?? ""} onChange={(e) => up({ pre: e.target.value })} placeholder="aws-vault exec dev --" spellCheck={false} /></label>
        <div className="stack" style={{ gap: 8 }}>
          <span className="small" style={{ fontWeight: 600, color: "var(--ink-2)" }}>{t("Extra folders")}</span>
          {dirs.length === 0 && <span className="small">{t("None. Sessions work in their own copy.")}</span>}
          {dirs.map((x) => <div key={x} className="row"><span className="mono" style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{x}</span><button className="btn btn--ghost btn--sm" aria-label={t("Remove {x}", { x: x })} onClick={() => up({ add_dirs: dirs.filter((y) => y !== x) })}>{t("Remove")}</button></div>)}
          <div><button className="btn btn--secondary btn--sm" onClick={addDir}>{t("Add folder…")}</button></div>
        </div>
        {problem && <p role="alert" className="small" style={{ color: "var(--danger)" }}>{problem}</p>}
        <div className="row" style={{ justifyContent: "flex-end" }}>{changed && <button className="btn btn--ghost" onClick={() => { setProblem(""); setD(JSON.parse(saved)); }}>{t("Undo changes")}</button>}<button className="btn btn--primary" disabled={!changed} onClick={save}>{t("Save defaults")}</button></div>
      </div>
    </section>
  );
}
