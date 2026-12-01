import type { WsInfo } from "../Sessions";

/** Same props as the tabs pages/Project.tsx exports, so only the import changes. */
export type TabProps = { ws: WsInfo; onError: (m: string) => void; onOpenSession: (term: string) => void; onNewSession: (opts?: { track?: string; prompt?: string }) => void };
const soon = (what: string) => function Soon(_: TabProps) { return <div className="scroll"><div className="main"><div className="card empty"><p>{what}: not in this version of Rinne yet.</p></div></div></div>; };
export const ProjectPlan = soon("The project plan");
export const ProjectSettings = soon("Project settings");
