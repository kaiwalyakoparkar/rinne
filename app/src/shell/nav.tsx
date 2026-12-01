import { createContext, useContext } from "react";

export type Route =
  | { page: "home" }
  | { page: "inbox"; approve?: string }
  | { page: "bots"; bot?: string }
  | { page: "newbot" }
  | { page: "sessions"; session?: string; create?: boolean; beside?: boolean }
  | { page: "harness" }
  | { page: "workflow"; name: string; tab?: string }
  | { page: "newworkflow" }
  | { page: "connections" }
  | { page: "schedules" }
  | { page: "onboarding" }
  | { page: "library"; tab?: "files" | "plans"; path?: string }
  | { page: "usage" }
  | { page: "flows"; flow?: string }
  | { page: "activity" }
  | { page: "settings" }
  | { page: "search"; q?: string; talk?: string; entry?: number };

/** Claude Code asks whether to trust a new copy's folder: a session or bot that needs you. `term` is its terminal. */
export type Ask = { term: string; name: string; route: Route };

export const NavContext = createContext<(r: Route) => void>(() => {});
export const useNav = () => useContext(NavContext);
