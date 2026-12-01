/** The project's tabs and parts, for the Sessions page (all take {ws, onError, onOpenSession, onNewSession}). */
export { ProjectOverview } from "./project/Overview";
export { ProjectPlan } from "./project/Plan";
export { ProjectFiles, FilePanel } from "./project/Files";
export { ProjectGit } from "./project/Git";
export { ProjectSettings, ProjectMenuItems, snoozeTimes } from "./project/Settings";
export { ProjectTasks } from "./project/Tasks";
export { isDone, proj } from "./project/client";
export type { ProjState, TabProps } from "./project/client";
