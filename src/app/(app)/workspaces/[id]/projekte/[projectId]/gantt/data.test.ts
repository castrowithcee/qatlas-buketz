import { describe, expect, it } from "vitest";
import type { TaskDate } from "@/lib/tasks/rules";
import type { TaskPlace } from "../aufgaben/place";
import { chartOf, scheduleTasks, type GanttTask } from "./data";

const NOW = new Date("2026-12-22T10:00:00Z");
const BERLIN = "Europe/Berlin";
const others = (...ids: string[]) =>
  ids.map((id) => ({
    id,
    shortId: `GAN-${id}`,
    title: `Titel ${id}`,
    statusCategory: "open" as const,
  }));
const task = (
  id: string,
  planned: string | null,
  deadline: string | TaskDate | null,
  more: Partial<GanttTask> = {},
) =>
  ({
    id,
    title: `Titel ${id}`,
    statusCategory: "open",
    milestone: false,
    planned: planned && { date: planned },
    deadline: typeof deadline === "string" ? { date: deadline } : deadline,
    blockedBy: [],
    blocks: [],
    hiddenDependencies: { blockedBy: 0, blocks: 0 },
    ...more,
  }) as unknown as GanttTask;
const chart = (tasks: GanttTask[], timeZone = BERLIN) =>
  chartOf([{ key: "alle", tasks }], false, timeZone, NOW);

describe("the chart of these tasks", () => {
  it("draws a line for what is shown and only counts the rest", () => {
    const { rows, lines, conflicts } = chart([
      task("a", "2027-01-01", "2027-01-05", { blocks: others("b", "c") }),
      task("b", "2027-01-06", "2027-01-07", {
        blockedBy: others("a", "away"),
        blocks: others("gone"),
        hiddenDependencies: { blockedBy: 2, blocks: 1 },
      }),
      task("c", null, null, { blockedBy: others("a") }),
    ]);
    expect(lines).toEqual([{ from: "a", to: "b", isConflict: false }]);
    expect(conflicts).toBe(0);
    expect(rows.b).toMatchObject({ waitsFor: ["Titel a"], elsewhere: 5 });
    expect(rows.a!.elsewhere).toBe(0);
    // Without a deadline there is no bar to lead to, but it still waits.
    expect(rows.c).toMatchObject({ bar: null, waitsFor: ["Titel a"] });
  });

  it("finds a task that begins before the end of what it waits for", () => {
    const early = { blockedBy: others("a") };
    const shown = chart([
      task("a", "2027-01-01", "2027-01-05"),
      task("b", "2027-01-05", "2027-01-07", early),
      task("c", "2027-01-05", "2027-01-07", {
        ...early,
        statusCategory: "done",
      }),
    ]);
    expect(shown.conflicts).toBe(1);
    expect(shown.lines).toEqual([
      { from: "a", to: "b", isConflict: true },
      { from: "a", to: "c", isConflict: false },
    ]);
    expect(shown.rows.b!.conflicts).toEqual(["Titel a"]);
    // Who is done waits for nobody.
    expect(shown.rows.c).toMatchObject({ waitsFor: [], conflicts: [] });
  });

  it("counts in the days of the account", () => {
    const late = { at: "2027-01-04T23:30:00Z", timeZone: "UTC" };
    const lengthIn = (zone: string) =>
      chart([task("a", "2027-01-04", late)], zone).rows.a!.bar!.length;
    expect(lengthIn("UTC")).toBe(1);
    expect(lengthIn(BERLIN)).toBe(2);
    const { today, range } = chart([], "Pacific/Auckland");
    expect(today).toBe(Date.UTC(2026, 11, 22) / 86_400_000);
    expect(range.start).toBeLessThan(today);
  });

  it("leads within a project when a task stands under several", () => {
    const [a, b] = [
      task("a", null, "2027-01-05"),
      task("b", null, "2027-01-07", { blockedBy: others("a") }),
    ];
    const { lines, conflicts } = chartOf(
      [
        { key: "p", tasks: [a!, b!] },
        { key: "q", tasks: [a!, b!] },
        { key: "r", tasks: [b!] },
      ],
      true,
      BERLIN,
      NOW,
    );
    expect(lines.map(({ from, to }) => `${from} ${to}`)).toEqual([
      "p:a p:b",
      "q:a q:b",
      "p:a r:b",
    ]);
    expect(conflicts).toBe(0);
  });
});

it("tells moving a task what is shown, and of the rest only that something waits", () => {
  const inside = { projects: [{ id: "p", name: "Projekt" }] };
  const { rows } = chart([
    task("a", null, "2027-01-05", {
      ...inside,
      blockedBy: others("b", "away"),
    }),
    task("b", null, "2027-01-07", {
      projects: [{ id: "q", name: "Lesend" }],
      hiddenDependencies: { blockedBy: 0, blocks: 1 },
    }),
  ]);
  const place = {
    projectId: null,
    projects: {
      p: { canEdit: true, members: [] },
      q: { canEdit: false, members: [] },
    },
  } as unknown as TaskPlace;
  const found = scheduleTasks(place, rows);
  expect(found).toMatchObject({
    a: { projectId: "p", canEdit: true, waitsFor: ["b"], isAwaited: false },
    b: { projectId: "q", canEdit: false, waitsFor: [], isAwaited: true },
  });
  expect(JSON.stringify(found)).not.toContain("away");
});
