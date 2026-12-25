import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { COLLAB_SELECTION_MAX } from "@/lib/pages/collab-protocol";
import {
  AGENT_MS,
  createBoardPresence,
  type BoardPresence,
} from "./board-presence";

let awareness: Awareness;
let presence: BoardPresence;
beforeEach(() => {
  vi.useFakeTimers();
  awareness = new Awareness(new Y.Doc());
  presence = createBoardPresence(awareness);
});
afterEach(() => {
  presence.destroy();
  awareness.destroy();
  vi.useRealTimers();
});

const receive = (message: object) => presence.receive(JSON.stringify(message));

it("shows people where they are, without telling the header of each move", () => {
  const user = { key: "b", color: "green", kind: "account" };
  const place = (state: object) => {
    awareness.getStates().set(7, { user, ...state });
    const changed = { added: [], updated: [7], removed: [] };
    awareness.emit("change", [changed, "test"]);
  };
  const [listed, moved] = [vi.fn(), vi.fn()];
  presence.subscribe(listed);
  presence.onMove(moved);
  place({ pointer: { x: 1, y: 2 }, selection: ["a"] });
  receive({ type: "names", replace: false, names: { b: "Ben" } });
  expect(listed).toHaveBeenCalledTimes(2);
  place({ pointer: null, selection: [] });
  expect(listed).toHaveBeenCalledTimes(2);
  expect(moved.mock.calls.length).toBeGreaterThan(2);
  expect(presence.getFigures()).toEqual([
    {
      key: "7",
      kind: "account",
      name: "Ben",
      color: "green",
      pointer: null,
      selection: [],
    },
  ]);
});

it("says of a guest that it is one, whatever the name", () => {
  const join = (id: number, key: string, kind: string) => {
    const user = { key, color: "green", kind };
    awareness.getStates().set(id, { user, pointer: null, selection: [] });
    const changed = { added: [id], updated: [], removed: [] };
    awareness.emit("change", [changed, "test"]);
  };
  join(1, "a", "account");
  join(2, "b", "guest");
  join(3, "c", "guest");
  receive({ type: "names", replace: false, names: { a: "Anna", b: "Anna" } });
  expect(presence.getPeople().map(({ kind, name }) => [kind, name])).toEqual([
    ["account", "Anna"],
    ["guest", "Anna"],
    ["guest", ""],
  ]);
  expect(presence.getFigures().map(({ name }) => name)).toEqual([
    "Anna",
    "Gast ‚Anna‘",
    "Gast",
  ]);
});

it("counts an agent as there for a while after it has written", () => {
  const write = (elements: string[]) =>
    receive({ type: "agent", elements, by: null });
  write(["a"]);
  vi.advanceTimersByTime(AGENT_MS - 1);
  write(["b"]);
  vi.advanceTimersByTime(AGENT_MS - 1);
  expect(presence.getPeople()).toHaveLength(1);
  // Without the right to the history nobody learns whose it is.
  expect(presence.getFigures()).toMatchObject([
    { kind: "agent", name: "Agent", selection: ["b"] },
  ]);
  vi.advanceTimersByTime(1);
  expect(presence.getPeople()).toEqual([]);
  expect(presence.getFigures()).toEqual([]);
});

it("tells the own place no more often than the service takes it", () => {
  const set = vi.spyOn(awareness, "setLocalState");
  const selection = Array.from({ length: 200 }, (_, n) => `e${n}`);
  for (let ms = 0; ms < 1_000; ms += 5) {
    presence.setOwn({ x: ms + 0.4, y: 1 }, selection);
    vi.advanceTimersByTime(5);
  }
  vi.advanceTimersByTime(100);
  expect(set.mock.calls.length).toBeLessThanOrEqual(21);
  expect(awareness.getLocalState()).toEqual({
    pointer: { x: 995, y: 1 },
    selection: selection.slice(0, COLLAB_SELECTION_MAX),
  });
});
