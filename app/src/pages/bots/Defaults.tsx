// H7: what New bot starts with, and house rules every bot is told.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { failed } from "../../api";
import { ModelEffort } from "./Form";
import { MODES } from "./Settings";
import { EMPTY_BOT } from "./types";
import { t } from "../../i18n";

export type BotDefaults = { model: string; effort: string; mode: string; notify: string; when_busy: string; rules: string };
export const loadDefaults = () => invoke<BotDefaults | null>("bot_defaults_get");

export function DefaultsDialog({ onClose, onError }: { onClose: () => void; onError: (m: string) => void }) {
  const [d, setD] = useState<BotDefaults | null>(null);
  const [problem, setProblem] = useState("");
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { loadDefaults().then((x) => setD(x ?? { model: EMPTY_BOT.model, effort: EMPTY_BOT.effort, mode: "", notify: "", when_busy: "", rules: "" }), (e) => { onError(failed(t("read the defaults"), e)); onClose(); }); }, []);
  useEffect(() => { const el = ref.current; if (d && el && !el.open) el.showModal(); }, [d]);
  if (!d) return null;
  const save = () => invoke("bot_defaults_set", { defaults: d }).then(onClose, (e) => setProblem(failed(t("save the defaults"), e)));
  const sel = (label: string, value: string, opts: [string, string][], f: (v: string) => void) => <label className="field">{label}<select className="input" value={value} onChange={(e) => f(e.target.value)}>{opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>;
  return (
    <dialog ref={ref} className="card card--pad bt-dialog bt-import" aria-label={t("Defaults for new bots")} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2>{t("Defaults for new bots")}</h2>
      <div className="stack bt-import-body">
        <span className="small">{t("New bot starts with these. Each bot can change them in its settings.")}</span>
        <ModelEffort b={{ ...EMPTY_BOT, model: d.model, effort: d.effort }} set={(b) => setD({ ...d, model: b.model, effort: b.effort })} />
        {sel(t("Permission mode"), d.mode, MODES.map(([k, l]) => [k, l]), (mode) => setD({ ...d, mode }))}
        {sel(t("Notify me about"), d.notify, [["", t("Everything")], ["needs", t("Only when it needs me")], ["none", t("Nothing")]], (notify) => setD({ ...d, notify }))}
        {sel(t("While it works, a new message"), d.when_busy, [["", t("Waits until the turn ends")], ["interrupt", t("Stops it and is sent now")]], (when_busy) => setD({ ...d, when_busy }))}
        <label className="field">{t("House rules")}<textarea className="textarea" rows={5} maxLength={4000} value={d.rules} onChange={(e) => setD({ ...d, rules: e.target.value })} placeholder={t("e.g. Answer in plain English. Never close an issue without asking.")} /><span className="small" style={{ fontWeight: 400 }}>{t("Every bot reads these at the start of each new chat, existing bots too.")}</span></label>
        {problem && <p role="alert" className="small" style={{ color: "var(--danger)" }}>{problem}</p>}
      </div>
      <div className="row" style={{ justifyContent: "flex-end" }}><button className="btn btn--ghost btn--sm" onClick={onClose}>{t("Cancel")}</button><button className="btn btn--primary btn--sm" onClick={save}>{t("Save defaults")}</button></div>
    </dialog>
  );
}
