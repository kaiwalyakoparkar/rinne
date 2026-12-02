// H4: attach by dropping files on the chat or pasting them into the message box; images show a small picture.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { failed } from "../../api";
import { useFileDrop } from "../../drop";
import { t } from "../../i18n";
import { IMG } from "./send";

/** While `on`, files dropped anywhere on the window go to this bot's attachments (drop.ts). Returns whether files are
 * over the window. */
export function useDrop(slug: string, on: boolean, add: (paths: string[]) => void, onError: (m: string) => void) {
  return useFileDrop(() => on, () => true,
    (id) => invoke<string[]>("bot_attach_dropped", { slug, id }).then((l) => l.length ? add(l) : onError(lost()), (x) => onError(failed(t("attach the dropped files"), x))),
    () => onError(lost()));
}

/** The dropped files did not arrive, or none was left to attach: said, never silently ignored. */
const lost = () => t("Rinne did not get the dropped files. Drop them again.");

const b64 = (f: File) => new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, "")); r.onerror = () => bad(r.error); r.readAsDataURL(f); });

/** Paste: files on the clipboard (a screenshot, copied files) are attached; plain text pastes as usual. */
export async function pasteFiles(slug: string, e: React.ClipboardEvent, add: (paths: string[]) => void, onError: (m: string) => void) {
  const files = [...e.clipboardData.files];
  if (!files.length) return;
  e.preventDefault();
  for (const f of files.slice(0, 10)) {
    if (f.size > 20 * 1024 * 1024) { onError(t("{x} is over 20 MB.", { x: f.name || t("The pasted file") })); continue; }
    const ext = f.type.split("/")[1]?.replace("jpeg", "jpg") ?? "bin";
    const name = f.name && f.name !== "image.png" ? f.name : `Pasted ${new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, ".")}.${ext}`; // i18n: English (a file name)
    try { add([await invoke<string>("bot_attach_bytes", { slug, name, b64: await b64(f) })]); } catch (x) { onError(failed(t("attach the pasted file"), x)); }
  }
}

/** One file about to be sent (with a way to take it out) or sent: its picture when it is an image, and its name. */
export function AttachChip({ slug, path, onRemove }: { slug: string; path: string; onRemove?: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const name = path.split("/").pop() ?? path;
  useEffect(() => { if (IMG.test(path)) invoke<string | null>("bot_attachment_thumb", { slug, path }).then(setSrc).catch(() => {}); }, [path]);
  return (
    <span className="chip chip--neutral bt-att" title={path}>
      {src ? <img src={src} alt="" className="bt-thumb" /> : null}
      <span className="sx-trunc" style={{ maxWidth: 180 }}>{name}</span>
      {onRemove && <button type="button" className="bt-x" aria-label={t("Do not send {name}", { name: name })} onClick={onRemove}>✕</button>}
    </span>
  );
}

/** The files sent with a message, under its words. `pictures`: pictures Claude Code took in without naming the file. */
export function SentFiles({ slug, files, pictures }: { slug: string; files: string[]; pictures: number }) {
  if (!files.length && !pictures) return null;
  return (
    <span className="row bt-sent">
      {files.map((f) => <AttachChip key={f} slug={slug} path={f} />)}
      {Array.from({ length: pictures }, (_, i) => <span key={i} className="chip chip--neutral bt-att">{t("Picture")}</span>)}
    </span>
  );
}
