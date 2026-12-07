import { createContext, useContext } from "react";
import { t } from "../i18n";

export type Route =
  | { page: "home" }
  | { page: "inbox"; approve?: string }
  /** run (its time) and schedule (its id): open the chat at that schedule's run. */
  | { page: "bots"; bot?: string; channel?: string; run?: number; schedule?: string }
  | { page: "newbot" }
  /** pick: open that session in pick mode (make a Harness job from it). */
  | { page: "sessions"; session?: string; create?: boolean; beside?: boolean; pick?: boolean }
  | { page: "harness" }
  | { page: "workflow"; name: string; tab?: string }
  /** fromChat: build a job from the exchanges picked in a chat or session, shown as the job sheet. */
  | { page: "newworkflow"; draft?: string; template?: string; step?: number; from?: { slug: string; name: string }; fromChat?: { source: import("../pages/harness/hx").ChatSource; picked: string[] } }
  | { page: "connections" }
  | { page: "schedules" }
  | { page: "onboarding" }
  | { page: "library"; tab?: "files" | "plans"; path?: string }
  | { page: "usage" }
  | { page: "flows"; flow?: string; harness?: string }
  | { page: "activity" }
  | { page: "settings" }
  | { page: "search"; q?: string; talk?: string; entry?: number };

/** A session or bot that needs you. `what` it wants; none = Claude Code asks whether to trust its new copy's folder. `term` is its terminal. */
export type Ask = { term: string; name: string; route: Route; what?: string; /** A Harness job whose coach waits on Ask me: the change, to answer from the Inbox. */ idea?: { job: string; reason: string; diff: string } };
export const askWhat = (a: Ask) => a.what ?? t("asks to trust its folder");
/** "1 thing needs you" / "3 things need you": the rail's Inbox count and the Inbox say it the same way. */
export const needYou = (n: number) => (n === 1 ? t("1 thing needs you") : t("{n} things need you", { n }));

/** Which webview this page runs in ("main", "dock", "browser-ui"); in the browser preview, the #hash picks one. */
export function webviewLabel(): string {
  const meta = (window as { __TAURI_INTERNALS__?: { metadata?: { currentWebview?: { label?: string } } } }).__TAURI_INTERNALS__?.metadata;
  return meta?.currentWebview?.label ?? (location.hash.slice(1) || "main");
}

export const NavContext =createContext<(r: Route) => void>(() => {});
export const useNav = () => useContext(NavContext);
