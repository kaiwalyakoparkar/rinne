import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav } from "../shell/nav";
import { failed } from "../api";
import { t } from "../i18n";

type Step = { text: string; review: boolean };
type Input = { was: string; name: string };
export type Draft = { name: string; task: string; inputs: Input[]; steps: Step[]; rules: string[] };

/** W1 · Save a session as a workflow: side sheet over Sessions. */
export function SaveWorkflow({ slug, session, onClose, onError }: { slug: string; session: string; onClose: () => void; onError: (m: string) => void }) {
  const go = useNav();
  const [d, setD] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    invoke<Draft>("session_draft", { slug, name: session })
      .then((x) => setD({ ...x, name: "", inputs: [{ was: "", name: "" }] }))
      .catch((e) => { onError(String(e)); onClose(); });
  }, [slug, session]);
  if (!d) return null;
  const set = (p: Partial<Draft>) => setD({ ...d, ...p });
  const missing = !d.name.trim() ? t("Name") : d.inputs.some((i) => i.was && !i.name.trim()) ? t("a name for each input") : d.inputs.some((i) => i.was && !d.task.includes(i.was)) ? t("inputs that appear in the task") : null;
  async function save() {
    setBusy(true);
    try {
      const name = await invoke<string>("workflow_save_draft", { draft: { ...d, inputs: d!.inputs.filter((i) => i.was.trim()) } });
      onClose();
      go({ page: "workflow", name, tab: "run" });
    } catch (e) { onError(failed(t("save the workflow"), e)); } finally { setBusy(false); }
  }
  return (
    <aside role="dialog" aria-modal="true" aria-labelledby="sw-h" onKeyDown={(e) => { if (e.key === "Escape") onClose(); if (e.metaKey && e.key === "s" && !missing) { e.preventDefault(); save(); } }}
      style={{ position: "fixed", top: 40, right: 0, bottom: 0, width: 520, background: "var(--surface)", borderLeft: "1px solid var(--line)", boxShadow: "var(--elev)", zIndex: 20, display: "flex", flexDirection: "column" }}>
      <div className="row" style={{ padding: "16px 24px", borderBottom: "1px solid var(--line)" }}><h2 id="sw-h">{t("Save as workflow")}</h2><button className="btn btn--ghost btn--sm" style={{ marginLeft: "auto" }} onClick={onClose} aria-label={t("Close")}>✕</button></div>
      <div style={{ flex: 1, overflow: "auto", padding: 24, display: "flex", flexDirection: "column", gap: 24 }}>
        <label className="field">{t("Name")}<input className="input" autoFocus value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={t("Issue triage")} /></label>
        <label className="field">{t("The task, from your first message")}<textarea className="textarea" rows={3} value={d.task} onChange={(e) => set({ task: e.target.value })} /></label>
        <div className="stack">
          <b style={{ fontSize: 13 }}>{t("What changes each run")}</b>
          {d.inputs.map((i, n) => (
            <div key={n} className="row">
              <input className="input mono" style={{ width: 160 }} placeholder="#451" value={i.was} onChange={(e) => set({ inputs: d.inputs.map((x, k) => (k === n ? { ...x, was: e.target.value } : x)) })} aria-label={t("Value in this session")} />
              <span className="small">→</span>
              <input className="input" style={{ flex: 1 }} placeholder={t("Issue number")} value={i.name} onChange={(e) => set({ inputs: d.inputs.map((x, k) => (k === n ? { ...x, name: e.target.value } : x)) })} aria-label={t("Input name")} />
            </div>
          ))}
          <button className="btn btn--ghost btn--sm" style={{ alignSelf: "flex-start" }} onClick={() => set({ inputs: [...d.inputs, { was: "", name: "" }] })}>{t("+ Another input")}</button>
        </div>
        <div className="stack">
          <div className="row"><b style={{ fontSize: 13 }}>{t("Steps")}</b><span className="small">{t("Steps that left your copy pause for your review.")}</span></div>
          {d.steps.length === 0 && <span className="small">{t("No tool calls found in this session.")}</span>}
          {d.steps.map((s, n) => (
            <div key={n} className="row">
              <span className="small" style={{ width: 20 }}>{n + 1}</span>
              <input className="input" style={{ flex: 1 }} value={s.text} onChange={(e) => set({ steps: d.steps.map((x, k) => (k === n ? { ...x, text: e.target.value } : x)) })} />
              <button className={`chip ${s.review ? "chip--warn" : "chip--neutral"}`} style={{ border: 0, cursor: "pointer" }} aria-pressed={s.review} onClick={() => set({ steps: d.steps.map((x, k) => (k === n ? { ...x, review: !x.review } : x)) })}>{s.review ? t("Review stop") : t("Automatic")}</button>
              <button className="btn btn--ghost btn--sm" aria-label={t("Remove step {x}", { x: n + 1 })} onClick={() => set({ steps: d.steps.filter((_, k) => k !== n) })}>✕</button>
            </div>
          ))}
        </div>
        <div className="stack">
          <b style={{ fontSize: 13 }}>{t("Rules it learned from you")}</b>
          {d.rules.length === 0 && <span className="small">{t("None: you didn’t correct it in this session.")}</span>}
          {d.rules.map((r, n) => (
            <div key={n} className="row">
              <input className="input" style={{ flex: 1 }} value={r} onChange={(e) => set({ rules: d.rules.map((x, k) => (k === n ? e.target.value : x)) })} />
              <button className="btn btn--ghost btn--sm" aria-label={t("Remove rule")} onClick={() => set({ rules: d.rules.filter((_, k) => k !== n) })}>✕</button>
            </div>
          ))}
        </div>
      </div>
      <div className="row" style={{ padding: "16px 24px", borderTop: "1px solid var(--line)" }}>
        <span className="mono">~/Rinne/workflows/{d.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || t("<name>")}/</span>
        <button className="btn btn--primary" style={{ marginLeft: "auto" }} disabled={busy || !!missing} title={missing ? t("Fill in {missing}", { missing: missing }) : undefined} onClick={save}>{t("Save workflow")}{" "}<kbd style={{ border: 0 }}>{t("⌘S")}</kbd></button>
      </div>
    </aside>
  );
}
