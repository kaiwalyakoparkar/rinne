import { open } from "@tauri-apps/plugin-dialog";
import { t } from "./i18n";

/** The self-test answers the next pick itself: the page can't click in a native dialog. */
export const pickAnswer: { next: string | null } = { next: null };

/** Native macOS picker. Returns the chosen path, or null if cancelled. */
export async function pick(kind: "folder" | "file", title: string): Promise<string | null> {
  if (pickAnswer.next !== null) { const p = pickAnswer.next; pickAnswer.next = null; return p; }
  const r = await open({ directory: kind === "folder", multiple: false, title });
  return typeof r === "string" ? r : null;
}

export function ChooseButton({ kind, title, onPick }: { kind: "folder" | "file"; title: string; onPick: (p: string) => void }) {
  return (
    <button type="button" className="btn btn--secondary btn--sm" onClick={async () => { const p = await pick(kind, title).catch(() => null); if (p) onPick(p); }}>
      {t("Choose…")}</button>
  );
}
