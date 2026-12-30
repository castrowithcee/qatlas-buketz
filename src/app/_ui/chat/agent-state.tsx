import { useSyncExternalStore } from "react";
import type { RunningAgents } from "./running";

const NONE: ReadonlySet<string> = new Set();

export const useRunningAgents = (running: RunningAgents) =>
  useSyncExternalStore(running.subscribe, running.snapshot, () => NONE);

/** A filled dot while the agent runs, a ring while it does not, with the same in words. */
export function AgentState({
  running,
  id,
}: {
  running: RunningAgents;
  id: string;
}) {
  const isRunning = useRunningAgents(running).has(id);
  return (
    <span className="inline-flex shrink-0 items-center self-center">
      <span
        aria-hidden="true"
        data-running={isRunning}
        className={`size-2 rounded-full ${isRunning ? "bg-positive" : "border-control border"}`}
      />
      <span className="sr-only">
        {isRunning ? ", läuft" : ", läuft gerade nicht"}
      </span>
    </span>
  );
}

export const AgentMark = () => (
  <span className="bg-raise text-muted rounded-control shrink-0 self-center px-1.5 text-xs font-semibold">
    Agent
  </span>
);
