import { KeyboardEvent, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../../shell/nav";
import { failed } from "../../api";
import { usePending } from "../Inbox";
import { Over } from "../Search";
import { listWorkspaces, sessStatus, sessTitle, WsInfo } from "../Sessions";
import { StatusChip } from "../../status";
import { t, t as tr } from "../../i18n";

/** ⌘⇧G anywhere: every live session of every project, with the end of its screen. */
export function AllSessions({ off, onError }: { off?: boolean; onError: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (off) return;
    const toggle = () => setOpen((o) => !o);
    const f = (e: globalThis.KeyboardEvent) => {
      if (!e.metaKey || !e.shiftKey || e.ctrlKey || e.altKey || e.code !== "KeyG" || e.repeat) return;
      // Another dialog keeps the keyboard; this one closes on the same keys.
      if (document.querySelector("[role=dialog]") && !document.querySelector(".sx-all")) return;
      e.preventDefault(); e.stopPropagation();
      toggle();
    };
    window.addEventListener("keydown", f, true); // before a focused terminal sees it
    window.addEventListener("rinne-all-sessions", toggle);
    return () => { window.removeEventListener("keydown", f, true); window.removeEventListener("rinne-all-sessions", toggle); };
  }, [off]);
  return open && !off ? <Grid onClose={() => setOpen(false)} onError={onError} /> : null;
}

function Grid({ onClose, onError }: { onClose: () => void; onError: (m: string) => void }) {
  const go = useNav();
  const pending = usePending();
  const [list, setList] = useState<WsInfo[] | null>(null);
  const [screens, setScreens] = useState<Record<string, string[]>>({});
  useEffect(() => {
    let on = true;
    const load = (first: boolean) => Promise.all([listWorkspaces(), invoke<[string, string[]][]>("session_screens")])
      .then(([l, s]) => { if (on) { setList(l); setScreens(Object.fromEntries(s ?? [])); } })
      .catch((e) => { if (on && first) { onError(failed(tr("list the sessions"), e)); onClose(); } });
    load(true);
    const t = setInterval(() => load(false), 3000);
    return () => { on = false; clearInterval(t); };
  }, []);
  const live = (list ?? []).flatMap((w) => w.sessions.filter((s) => s.state === "live" && s.status !== "merged").map((s) => ({ w, s })));
  const pickOne = (term: string, beside: boolean) => { onClose(); go({ page: "sessions", session: term, ...(beside ? { beside } : {}) }); };
  const arrows = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button")], i = all.indexOf(document.activeElement as HTMLElement);
    const cols = all.filter((b) => b.offsetTop === all[0]?.offsetTop).length || 1;
    const d = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols } as Record<string, number>)[e.key];
    if (!d) return;
    e.preventDefault();
    all[i < 0 ? 0 : Math.min(all.length - 1, Math.max(0, i + d))]?.focus();
  };
  return (
    <div className="sx-all" onKeyDown={arrows}>
      <Over title={t("All live sessions")} onClose={onClose}>
        <div className="in-dbody">
          {!list ? <p className="small">{t("Reading the screens…")}</p> : live.length === 0 ? <p className="small">{t("No session is running. Start one on the Sessions page.")}</p> : <>
            <p className="small" style={{ marginBottom: 12 }}>{t("Click to open, ⌘-click to open beside, Esc to leave.")}</p>
            <div className="sx-grid">
              {live.map(({ w, s }) => (
                <button key={s.terminal} className="card sx-cell" onClick={(e) => pickOne(s.terminal, e.metaKey)} title={`${w.slug} · ${s.name}`}>
                  <span className="row" style={{ gap: 8, minWidth: 0 }}><b className="sx-trunc" style={{ flex: 1, minWidth: 0 }}>{sessTitle(s)}</b><StatusChip s={sessStatus(s, pending.some((p) => p.session === s.terminal))} live /></span>
                  <span className="small sx-trunc">{w.slug} · {s.name}</span>
                  <pre className="sx-screen">{screens[s.terminal]?.join("\n") || t("Nothing on its screen yet.")}</pre>
                </button>
              ))}
            </div>
          </>}
        </div>
      </Over>
    </div>
  );
}
