import { createContext, useContext } from "react";

export type Route =
  | { page: "home" }
  | { page: "inbox"; approve?: string }
  | { page: "bots"; bot?: string }
  | { page: "newbot" }
  | { page: "sessions"; session?: string }
  | { page: "harness" }
  | { page: "workflow"; name: string; tab?: string }
  | { page: "newworkflow" }
  | { page: "connections" }
  | { page: "onboarding" };

export const NavContext = createContext<(r: Route) => void>(() => {});
export const useNav = () => useContext(NavContext);
