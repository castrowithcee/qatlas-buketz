import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRunningAgents } from "./running";

const NOW = Date.parse("2026-01-01T12:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();

describe("the running agents", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => void vi.useRealTimers());

  it("are read from any answer and end by themselves", () => {
    const running = createRunningAgents();
    const ids = () => [...running.snapshot()].sort();
    running.learn({
      messages: [
        { author: { agent: { id: "a", runningUntil: at(30_000) } } },
        { mentionedAgents: [{ id: "b", runningUntil: at(90_000) }] },
        { agent: { id: "c", runningUntil: null } },
      ],
    });
    expect(ids()).toEqual(["a", "b"]);
    vi.advanceTimersByTime(30_000);
    expect(ids()).toEqual(["b"]);
    vi.advanceTimersByTime(60_000);
    expect(ids()).toEqual([]);
  });

  it("go by the later time, and not for longer than two minutes", () => {
    const running = createRunningAgents();
    running.learn({ agentId: "a", runningUntil: at(60_000) });
    // An older answer that comes late.
    running.learn({ id: "a", runningUntil: at(10_000) });
    vi.advanceTimersByTime(30_000);
    expect(running.snapshot().has("a")).toBe(true);
    // The clock of the browser is far behind, or far ahead.
    running.learn({ id: "b", runningUntil: at(3_600_000) });
    running.learn({ id: "c", runningUntil: at(-3_600_000) });
    expect([...running.snapshot()].sort()).toEqual(["a", "b", "c"]);
    vi.advanceTimersByTime(120_000);
    expect(running.snapshot().size).toBe(0);
  });
});
