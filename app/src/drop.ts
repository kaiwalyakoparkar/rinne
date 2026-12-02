// Files dropped on Rinne's window. Their paths stay in the app (src-tauri/src/drop.rs): it keeps them under a number,
// then sends this page `files-dropped` {id, x, y}, and the page asks for that number. The page never passes paths.
import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

export type Pt = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };

/** Whether a drag position is over `r` (a getBoundingClientRect()). On macOS, wry reports the drag's draggingLocation
 * in points, flipped against the webview's height: relative to the webview's top-left (with titleBarStyle Overlay
 * that is the window's top-left too) and already in CSS pixels. Tauri labels it PhysicalPosition, but it must NOT be
 * divided by devicePixelRatio: that halved it on a Retina screen and missed the pane. */
export const inside = (r: Box, p?: Pt | null) => !!p && p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom;

type Timers = { set: (f: () => void, ms: number) => unknown; clear: (t: unknown) => void };
const real: Timers = { set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t as number) };

/** Pairs the page's own drop with the app's `files-dropped`, in either order. The event alone takes the files; a page
 * drop with no event before or within `wait` ms calls `lost`, so a drop is never silently ignored. */
export function pairer(take: (id: number) => void, lost: () => void, wait = 2000, timers = real) {
  let seen = -Infinity, timer: unknown;
  return {
    event(id: number, now = Date.now()) {
      seen = now;
      if (timer !== undefined) { timers.clear(timer); timer = undefined; }
      take(id);
    },
    page(now = Date.now()) {
      if (now - seen < wait || timer !== undefined) return;
      timer = timers.set(() => { timer = undefined; lost(); }, wait);
    },
  };
}

/** While `on()`, files dragged over `hit` show as over (the return value) and a drop there calls `take(id)`. */
export function useFileDrop(on: () => boolean, hit: (p: Pt) => boolean, take: (id: number) => void, lost: () => void) {
  const [over, setOver] = useState(false);
  const cur = useRef({ on, hit, take, lost });
  cur.current = { on, hit, take, lost };
  useEffect(() => {
    if (!isTauri()) return;
    const c = () => cur.current;
    const pair = pairer((id) => c().take(id), () => c().lost());
    const here = (p?: Pt) => !!p && c().on() && c().hit(p);
    const w = getCurrentWebview();
    const a = w.onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === "leave") return setOver(false);
      const at = here(p.position);
      setOver(at && p.type !== "drop");
      if (p.type === "drop" && at) pair.page();
    });
    const b = w.listen<{ id: number } & Pt>("files-dropped", (e) => { if (here(e.payload)) pair.event(e.payload.id); });
    return () => { a.then((f) => f()).catch(() => {}); b.then((f) => f()).catch(() => {}); };
  }, []);
  return over;
}
