import { createStore } from "./store";

/** As long as the server counts an agent as running after a call. */
const LONGEST_MS = 2 * 60_000;

/**
 * Which agents run, learned from every answer that names one: whatever has an id and a `runningUntil`. An answer tells
 * no time of the server, and the clock of the browser may be off. So a time is counted from when it came, and never
 * for longer than a call lasts. Only a later time than before counts, one timer ends them.
 */
export function createRunningAgents() {
  const store = createStore<ReadonlySet<string>>(new Set());
  /** By agent the latest time that the server told, and when it is over here. */
  const known = new Map<string, { until: string; ends: number }>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function publish() {
    clearTimeout(timer);
    const now = Date.now();
    const running = new Set<string>();
    let next = Infinity;
    for (const [id, { ends }] of known) {
      if (ends <= now) continue;
      running.add(id);
      next = Math.min(next, ends);
    }
    if (next < Infinity) timer = setTimeout(publish, next - now);
    const before = store.snapshot();
    if (
      running.size !== before.size ||
      [...running].some((id) => !before.has(id))
    ) {
      store.set(running);
    }
  }

  function learn(answer: unknown) {
    let isNews = false;
    const read = (value: unknown) => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) return value.forEach(read);
      const { id, agentId, runningUntil } = value as Record<string, unknown>;
      const agent = agentId ?? id;
      if (typeof agent === "string" && typeof runningUntil === "string") {
        if (runningUntil > (known.get(agent)?.until ?? "")) {
          const left = Date.parse(runningUntil) - Date.now();
          // Over already or too far ahead only with a clock that is off: the server has just said that it runs.
          const lasts = left > 0 && left < LONGEST_MS ? left : LONGEST_MS;
          known.set(agent, { until: runningUntil, ends: Date.now() + lasts });
          isNews = true;
        }
      }
      Object.values(value).forEach(read);
    };
    read(answer);
    if (isNews) publish();
  }

  return { subscribe: store.subscribe, snapshot: store.snapshot, learn };
}

export type RunningAgents = ReturnType<typeof createRunningAgents>;
