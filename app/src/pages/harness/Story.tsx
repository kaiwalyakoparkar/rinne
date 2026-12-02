// While it practises: what is happening, in plain sentences, newest at top.
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { t } from "../../i18n";
import { api, failed } from "../../api";
import { hx, StoryLine } from "./hx";
import { STORY_TONE, storyText } from "./words";
import { Diff } from "./parts";

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Progress lines replace the one before them, so the story reads one line per step. */
export const squash = (lines: StoryLine[]) => lines.filter((l, i) => !(l.kind === "trying" && lines[i + 1]?.kind === "trying"));
/** An idea waits for you when the last line that is not progress asks. */
export const waiting = (lines: StoryLine[]) => [...lines].reverse().find((l) => l.kind !== "trying")?.kind === "ask";

export function Story({ name, binary, running, onChanged, onError }: { name: string; binary: boolean; running: boolean; onChanged: () => void; onError: (m: string) => void }) {
  const [lines, setLines] = useState<StoryLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const load = () => hx.story(name).then(setLines).catch((e) => onError(failed(t("read what it is doing"), e)));
  useEffect(() => {
    load();
    const un = listen<{ name: string; line: StoryLine }>("harness-story", (e) => {
      if (e.payload.name !== name) return;
      setLines((l) => [...l, e.payload.line]);
      if (["kept", "undone", "blocked", "final", "stopped", "error"].includes(e.payload.line.kind)) onChanged();
    });
    // ponytail: also re-reads every 5 s while it runs, in case an event was missed (and so the preview moves).
    const h = running ? setInterval(load, 5000) : undefined;
    return () => { un.then((f) => f()); clearInterval(h); };
  }, [name, running]);
  const shown = squash(lines);
  const ask = running && waiting(lines);
  const pending = ask ? [...lines].reverse().find((l) => l.kind === "ask" || l.kind === "idea") : undefined;
  async function answer(keep: boolean) {
    setBusy(true);
    try { await hx.answerIdea(name, keep); await load(); onChanged(); } catch (e) { onError(failed(keep ? t("try the idea") : t("skip the idea"), e)); } finally { setBusy(false); }
  }
  async function stop() { try { await api.loopStop(name); await load(); onChanged(); } catch (e) { onError(failed(t("stop practising"), e)); } }
  if (!running && !lines.length) return null;
  return (
    <section className={`card card--pad hx-story${ask ? " card--attn" : ""}`} aria-labelledby="hx-story-h">
      <div className="row">
        {running && <span className="dot live-dot" style={{ background: "var(--accent)" }} aria-hidden />}
        <h2 id="hx-story-h">{running ? (ask ? t("It waits for you") : t("Practising now")) : t("What happened last time")}</h2>
        {running && <button type="button" className="btn btn--secondary btn--sm" style={{ marginLeft: "auto" }} onClick={stop}>{t("Stop")}</button>}
      </div>
      {running && <p className="small">{t("You can leave this page; it keeps going.")}</p>}
      {ask && pending && (
        <div className="hx-ask" role="group" aria-label={t("The coach's idea")}>
          <p>{t("The coach suggests this change to the instructions. Try it on your examples?")}</p>
          {pending.diff && <Diff diff={pending.diff} />}
          <div className="row" style={{ flexWrap: "wrap" }}>
            <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => answer(true)}>{t("Keep trying it")}</button>
            <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => answer(false)}>{t("Skip this idea")}</button>
            <span className="small">{t("If you try it, it is kept only when your examples show it helps.")}</span>
          </div>
        </div>
      )}
      <ol className="hx-lines" aria-live="polite">
        {[...shown].reverse().slice(0, running || all ? undefined : 3).map((l, i) => (
          <li key={`${l.at_ms}-${i}`} data-tone={STORY_TONE[l.kind]}>
            <span className="hx-mark" aria-hidden />
            <span className="hx-text">{storyText(l.text_key, l.vars, binary)}{l.diff && l.kind !== "ask" && <Diff diff={l.diff} />}</span>
            <time className="small" dateTime={new Date(l.at_ms).toISOString()}>{time(l.at_ms)}</time>
          </li>
        ))}
      </ol>
      {!running && shown.length > 3 && <button type="button" className="btn btn--ghost btn--sm" style={{ alignSelf: "flex-start" }} aria-expanded={all} onClick={() => setAll(!all)}>{all ? t("Show less") : t("Show the whole story ({n} steps)", { n: shown.length })}</button>}
    </section>
  );
}
