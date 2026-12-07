import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { current, t } from "../i18n";
import { Markdown } from "../pages/Markdown";
import { icons } from "./Shell";

type Release = { version: string; notes: string; published_at: string; url: string };
type State = {
  current: string;
  phase: "idle" | "checking" | "downloading" | "ready" | "installing" | "error";
  latest: Release | null;
  error: string | null;
  checked_at: number | null;
  just_updated: { from: string; to: string; notes: string; url: string } | null;
};

/** The update notice in the title bar: a newer Rinne downloaded and ready (Restart), its download failed (Try again),
 *  or the first launch after an update (What's new). An update still being fetched shows nothing. */
export function UpdatePill() {
  const [s, setS] = useState<State | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false); // Restart pressed: Rinne is about to quit
  const [msg, setMsg] = useState("");
  const pill = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null), wrap = useRef<HTMLDivElement>(null);
  const head = useId();

  useEffect(() => {
    invoke<State>("update_status").then(setS).catch(() => {});
    const un = listen<State>("update", (e) => setS(e.payload));
    return () => { un.then((f) => f()); };
  }, []);

  const done = s?.just_updated ?? null;
  const rel = s?.latest && ["ready", "installing", "error"].includes(s.phase) ? s.latest : null;
  const kind = done ? "done" : rel ? (s!.phase === "error" ? "error" : "ready") : null;
  const restarting = kind === "ready" && (busy || s!.phase === "installing");

  /** Closing the What's new popover in any way is "seen": the pill goes away. */
  const close = (refocus: boolean) => {
    setOpen(false);
    if (kind === "done") { setS((x) => x && { ...x, just_updated: null }); invoke("update_dismiss").catch(() => {}); }
    else if (refocus) pill.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    pop.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(true); } };
    const down = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) close(false); };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", down);
    return () => { document.removeEventListener("keydown", key, true); document.removeEventListener("pointerdown", down); };
  }, [open, kind]);

  if (!s || !kind) { if (open) setOpen(false); return null; }

  const restart = () => {
    setBusy(true); setMsg("");
    invoke("update_install").catch((e) => { setBusy(false); setMsg(String(e)); }); // the backend's errors are whole sentences
  };
  const retry = () => { setMsg(""); invoke<State>("update_check").then(setS).catch((e) => setMsg(String(e))); };
  const openOut = (url: string) => invoke("open_link", { url, outside: true }).catch(() => {});

  const v = done ? done.to : rel!.version;
  const notes = done ?? rel!;
  const problem = msg || (kind === "error" ? s.error ?? "" : "");
  // English reads "5 Dec" (the app's English is British); other languages their own way.
  const day = rel ? new Date(rel.published_at).toLocaleDateString(current === "en" ? "en-GB" : current, { day: "numeric", month: "short" }) : "";

  return (
    <div ref={wrap} className="up-wrap">
      <button ref={pill} className={`up-pill ${kind === "done" ? "up-pill--ok" : kind === "error" ? "up-pill--warn" : ""} ${open ? "up-pill--on" : ""}`}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? close(false) : setOpen(true))}>
        {kind === "done" ? <>{icons.check}<span className="up-txt up-long">{t("Updated to {to}", { to: v })}</span><span className="up-txt up-short">{v}</span><span className="up-sep" /><span>{t("What’s new")}</span></>
          : kind === "error" ? <>{icons.alert}<span className="up-txt">{t("Rinne {version} · couldn’t download", { version: v })}</span></>
          : restarting ? <><span className="up-spin" />{t("Restarting…")}</>
          : <><span className="up-dot" /><span className="up-txt up-long">{t("Rinne {version} is ready", { version: v })}</span><span className="up-txt up-short">{t("Rinne {version}", { version: v })}</span><span className="up-sep" /><span className="up-quiet">{t("Restart")}</span></>}
      </button>
      {open && (
        <div ref={pop} className="up-pop" role="dialog" aria-labelledby={head} tabIndex={-1}>
          <div className="up-head">
            {done && <span className="chip chip--ok">{icons.check}{t("Updated")}</span>}
            <h2 id={head} className="up-ver">{done ? t("What’s new in {to}", { to: done.to }) : t("Rinne {version}", { version: v })}</h2>
            <span className="up-meta">{done ? t("You were on {from}", { from: done.from }) : t("You have {current} · released {date}", { current: s.current, date: day })}</span>
          </div>
          <div className="up-notes" tabIndex={0}><Markdown text={notes.notes} /></div>
          <a className="up-more" href={notes.url} onClick={(e) => { e.preventDefault(); openOut(notes.url); }}>{t("Full notes on GitHub")}{icons.external}</a>
          <div className="up-foot">
            {!done && (problem
              ? <div className="up-calm up-calm--bad" role="alert">{icons.alert}<span>{problem}</span></div>
              : <div className="up-calm">{icons.shield}<span>{t("Rinne closes and opens again in a few seconds. Your sessions keep running.")}</span></div>)}
            <div className="up-acts">
              {done ? <button className="btn btn--secondary btn--sm" onClick={() => close(true)}>{t("Done")}</button> : <>
                <button className="btn btn--ghost btn--sm" disabled={restarting} onClick={() => close(true)}>{t("Later")}</button>
                {kind === "error"
                  ? <button className="btn btn--primary btn--sm" onClick={retry}>{t("Try again")}</button>
                  : <button className="btn btn--primary btn--sm" disabled={restarting} onClick={restart}>{restarting ? <><span className="up-spin" />{t("Restarting…")}</> : t("Restart to update")}</button>}
              </>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
