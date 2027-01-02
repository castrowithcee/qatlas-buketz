import { describe, expect, it } from "vitest";
import type { ListGroup } from "../aufgaben/list-data";
import {
  DEFAULT_VIEW,
  readView,
  viewGroups,
  type ViewSource,
} from "../aufgaben/view-options";
import { boardLanes } from "./lanes";

const status = (
  id: string,
  category: "open" | "done" | "discarded",
  active = true,
) => ({ id, name: id, color: "gray" as const, active, version: 1, category });
const source: ViewSource = {
  me: "me",
  statuses: [
    status("neu", "open"),
    status("alt", "open", false),
    status("fertig", "done"),
    status("weg", "discarded"),
  ],
  types: [],
  labels: [],
  sections: [{ id: "s", name: "Start" }],
  peopleScope: { kind: "search_filter" },
  people: [],
  fields: [],
};
/** The columns for the address, while the groups hold these numbers of tasks. */
const lanes = (query: string, counts: Record<string, number> = {}) => {
  const options = readView(new URLSearchParams(query), source);
  const groups: ListGroup[] = viewGroups(
    { ...options, group: options.columns },
    source,
    Object.entries(counts).map(([value, count]) => ({ value, count })),
  ).map((group) => ({ ...group, tasks: [], more: false }));
  return boardLanes(options, source, groups).map((lane) => [
    lane.name,
    lane.group?.count ?? null,
    lane.open,
    lane.show,
  ]);
};

describe("the columns by status", () => {
  it("are the active ones, also empty or with hidden tasks", () => {
    expect(DEFAULT_VIEW.columns).toBe("status");
    expect(lanes("")).toEqual([
      ["neu", 0, true, undefined],
      ["fertig", null, true, "?zeige=erledigt"],
      ["weg", null, true, "?zeige=verworfen"],
    ]);
    expect(lanes("zeige=erledigt", { fertig: 2 })).toEqual([
      ["neu", 0, true, undefined],
      ["fertig", 2, true, undefined],
      ["weg", null, true, "?zeige=erledigt&zeige=verworfen"],
    ]);
  });

  it("keep a deactivated one while it holds tasks, but closed", () => {
    expect(lanes("", { alt: 1 })[1]).toEqual([
      "alt (deaktiviert)",
      1,
      false,
      undefined,
    ]);
  });

  it("are only the chosen ones with a filter by status", () => {
    expect(lanes("status=neu")).toEqual([["neu", 0, true, undefined]]);
  });
});

describe("the columns by section", () => {
  it("end with the tasks without one", () => {
    expect(lanes("spalten=abschnitt", { s: 1 })).toEqual([
      ["Start", 1, true, undefined],
      ["Ohne Abschnitt", 0, true, undefined],
    ]);
  });
});

describe("the columns by status with several lists", () => {
  const listed = (listId: string, entry: ReturnType<typeof status>) => ({
    ...entry,
    isDefaultDone: entry.category === "done",
    listId,
  });
  const mixed: ViewSource = {
    ...source,
    statuses: [
      listed("a", status("offen", "open")),
      listed("a", status("fertig", "done")),
      listed("b", status("lead", "open")),
      listed("b", status("verloren", "discarded")),
    ],
    lists: { status: "a" },
    listsElsewhere: ["b"],
  };
  const shown = (
    query: string,
    counts: Record<string, number>,
    of: ViewSource = mixed,
  ) => {
    const options = readView(new URLSearchParams(query), of);
    const groups: ListGroup[] = viewGroups(
      { ...options, group: "status" },
      of,
      Object.entries(counts).map(([value, count]) => ({ value, count })),
    ).map((group) => ({ ...group, tasks: [], more: false }));
    return boardLanes(options, of, groups).map((lane) => [
      lane.key,
      lane.group?.count ?? null,
      lane.open,
      lane.show,
      lane.statuses,
    ]);
  };

  it("are those of the project and hold what others have", () => {
    expect(shown("", { offen: 1, lead: 2 })).toEqual([
      ["offen", 3, true, undefined, ["offen", "lead"]],
      ["fertig", null, true, "?zeige=erledigt", ["fertig", "verloren"]],
    ]);
  });

  it("say that the done ones are hidden while discarded ones stand there", () => {
    const query = "zeige=verworfen";
    const both = "?zeige=erledigt&zeige=verworfen";
    expect(shown(query, { verloren: 1 })[1]!.slice(1, 4)).toEqual([
      ...[1, true, both],
    ]);
    expect(shown(query, {})[1]!.slice(1, 4)).toEqual([null, true, both]);
  });

  it("keep tasks with an unknown status in sight", () => {
    expect(shown("", { new: 1 }).at(-1)).toEqual([
      ...["new", 1, false, undefined, ["new"]],
    ]);
  });
});
