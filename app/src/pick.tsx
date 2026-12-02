import { open } from "@tauri-apps/plugin-dialog";
import { t } from "./i18n";

/** Native macOS picker. Returns the chosen path, or null if cancelled. */
export async function pick(kind: "folder" | "file", title: string): Promise<string | null> {
  const r = await open({ directory: kind === "folder", multiple: false, title });
  return typeof r === "string" ? r : null;
}

export function ChooseButton({ kind, title, onPick }: { kind: "folder" | "file"; title: string; onPick: (p: string) => void }) {
  return (
    <button type="button" className="btn btn--secondary btn--sm" onClick={async () => { const p = await pick(kind, title).catch(() => null); if (p) onPick(p); }}>
      {t("Choose…")}</button>
  );
}
