// H4: attach by dropping files on the chat or pasting them into the message box; images show a small picture.
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { failed } from "../../api";
import { t } from "../../i18n";

/** While `on`, files dropped on the window go to this bot's attachments. Returns whether files are over the window. */
export function useDrop(slug: string, on: boolean, add: (paths: string[]) => void, onError: (m: string) => void) {
  const [over, setOver] = useState(false);
  const cur = useRef({ slug, on, add, onError });
  cur.current = { slug, on, add, onError };
  useEffect(() => {
    if (!isTauri()) return;
    const un = getCurrentWebview().onDragDropEvent((e) => {
      const c = cur.current;
      if (e.payload.type === "over" || e.payload.type === "enter") setOver(c.on);
      else if (e.payload.type === "leave") setOver(false);
      else if (e.payload.type === "drop") {
        setOver(false);
        if (c.on) invoke<string[]>("bot_attach_dropped", { slug: c.slug }).then((l) => l.length && c.add(l), (x) => c.onError(failed(t("attach the dropped files"), x)));
      }
    });
    return () => { un.then((f) => f()); };
  }, []);
  return over;
}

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

const IMG = /\.(png|jpe?g|gif|webp)$/i;

/** One file about to be sent: its picture when it is an image, its name, and a way to take it out. */
export function AttachChip({ slug, path, onRemove }: { slug: string; path: string; onRemove: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const name = path.split("/").pop() ?? path;
  useEffect(() => { if (IMG.test(path)) invoke<string | null>("bot_attachment_thumb", { slug, path }).then(setSrc).catch(() => {}); }, [path]);
  return (
    <span className="chip chip--neutral bt-att" title={path}>
      {src ? <img src={src} alt="" className="bt-thumb" /> : null}
      <span className="sx-trunc" style={{ maxWidth: 180 }}>{name}</span>
      <button type="button" className="bt-x" aria-label={t("Do not send {name}", { name: name })} onClick={onRemove}>✕</button>
    </span>
  );
}
