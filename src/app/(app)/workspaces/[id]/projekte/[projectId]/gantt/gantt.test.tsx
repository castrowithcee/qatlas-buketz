// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { TaskPlace } from "../aufgaben/place";
import {
  DEFAULT_VIEW,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";
import type { GanttGroup, GanttTask } from "./data";
import { Gantt } from "./gantt";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
const actions = vi.hoisted(() => ({
  quickAddAction: vi.fn(),
  setStatusAction: vi.fn(),
  saveValueAction: vi.fn(),
}));
vi.mock("../aufgaben/actions", () => actions);
vi.mock("../aufgaben/arrange-actions", () => ({}));
vi.mock("../aufgaben/deadline-actions", () => ({}));
vi.mock("../aufgaben/subtask-actions", () => ({}));
vi.mock("../aufgaben/project-move-actions", () => ({
  moveToProjectAction: vi.fn(),
}));
vi.mock("../einstellungen/papierkorb/actions", () => ({}));
vi.mock("@/lib/db", () => ({ withActingAccount: vi.fn() }));

beforeAll(() => {
  // happy-dom has no popover API and lays nothing out.
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  vi.useFakeTimers({
    now: new Date("2026-12-22T10:00:00Z"),
    toFake: ["Date"],
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly tell: () => void) {}
      observe() {
        this.tell();
      }
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const entry = { color: null, active: true, version: 1 } as const;
const source = {
  me: "me",
  statuses: [
    { ...entry, id: "open", name: "Offen", category: "open" },
    { ...entry, id: "doing", name: "In Arbeit", category: "open" },
  ],
  types: [],
  labels: [],
  sections: [],
  people: [],
  fields: [],
} as unknown as ViewSource;
const others = (...ids: string[]) =>
  ids.map((id) => ({ id, title: `Geheim ${id}`, statusCategory: "open" }));
const task = (
  id: string,
  planned: string | null,
  deadline: string | null,
  more: object = {},
) =>
  ({
    id,
    title: `Titel ${id}`,
    status: "open",
    statusCategory: "open",
    version: 3,
    priority: "none",
    labels: [],
    assignee: null,
    planned: planned && { date: planned },
    deadline: deadline && { date: deadline },
    milestone: false,
    subtasks: [],
    placementVersion: 0,
    blockedBy: [],
    blocks: [],
    hiddenDependencies: { blockedBy: 0, blocks: 0 },
    ...more,
  }) as unknown as GanttTask;
const group = (tasks: GanttTask[], more: Partial<GanttGroup> = {}) =>
  ({
    key: "alle",
    name: "Aufgaben",
    value: null,
    filter: {},
    count: tasks.length,
    more: false,
    tasks,
    ...more,
  }) as GanttGroup;

function show(
  groups: GanttGroup[],
  {
    canEdit = true,
    ...options
  }: { canEdit?: boolean } & Partial<ViewOptions> = {},
) {
  const place: TaskPlace = {
    workspaceId: "w",
    path: "/w",
    projectId: "p",
    projects: { p: { canEdit, members: [] } },
    moveProjects: [],
  };
  return render(
    <Gantt
      place={place}
      groups={groups}
      source={source}
      options={{
        ...DEFAULT_VIEW,
        group: "keine",
        presentation: "gantt",
        ...options,
      }}
      more={[]}
      timeZone="Europe/Berlin"
      scale="weeks"
      quickAdd={
        canEdit ? { required: [], assignees: [], priorities: [] } : null
      }
    />,
  );
}
const bar = (id: string) =>
  document.querySelector<HTMLElement>(`[data-gantt-bar="${id}"]`)!;
const row = (id: string) =>
  document.querySelector<HTMLElement>(`[data-gantt-row="${id}"]`)!;

describe("the Gantt chart", () => {
  it("says in words what bars and lines show, and names nothing that is not there", () => {
    show([
      group([
        task("a", "2026-12-01", "2026-12-21", {
          status: "doing",
          blocks: others("b"),
        }),
        task("b", "2026-12-20", "2027-01-08", {
          blockedBy: others("a", "away"),
          hiddenDependencies: { blockedBy: 1, blocks: 0 },
        }),
        task("c", "2026-12-20", "2027-01-29", { milestone: true }),
      ]),
    ]);
    expect(bar("a").textContent).toBe(
      "Titel a, 01.12.2026 bis 21.12.2026, Status: In Arbeit, überfällig",
    );
    expect(bar("a").getAttribute("href")).toBe(
      "/workspaces/w/projekte/p/aufgaben/a",
    );
    expect(bar("b").textContent).toBe(
      "Titel b, 20.12.2026 bis 08.01.2027, Status: Offen, wartet auf „Titel a“, Konflikt: beginnt vor dem Ende von „Titel a“",
    );
    expect(bar("c").textContent).toBe(
      "Titel c, Meilenstein, Deadline: 29.01.2027, Status: Offen",
    );
    expect(
      within(row("b")).getByText(
        "2 Abhängigkeiten zu Aufgaben, die hier nicht gezeigt werden",
      ),
    ).toBeTruthy();
    expect(document.body.innerHTML).not.toContain("Geheim");
    expect(screen.getByText("1 Konflikt")).toBeTruthy();
    // Not by its colour alone.
    const [line, ...rest] = document.querySelectorAll("[data-line]");
    expect(rest).toEqual([]);
    expect(line!.getAttribute("data-line")).toBe("conflict");
    expect(line!.getAttribute("stroke-dasharray")).toBeTruthy();
  });

  it("asks for a deadline where there is none", async () => {
    show([group([task("a", "2026-12-20", null)])]);
    expect(bar("a")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Termin setzen: Titel a" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Termin von „Titel a“ ändern" }),
    ).toBeTruthy();
    await act(async () => {});
  });

  it("lets a reader look and nothing else", () => {
    show([group([task("a", null, "2027-01-01"), task("b", null, null)])], {
      canEdit: false,
    });
    expect(bar("a")).toBeTruthy();
    expect(within(row("b")).getByText("Ohne Deadline")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Titel/ })).toBeNull();
    expect(document.querySelector("[data-drag-item]")).toBeNull();
    expect(screen.queryByRole("link", { name: /hinzufügen/ })).toBeNull();
  });

  it("changes the scale without a request and remembers it on the device", () => {
    show([group([task("a", null, "2027-01-01")])]);
    const chart = screen.getByRole("region", { name: "Zeitplan" });
    expect(within(chart).getByText("Dezember 2026")).toBeTruthy();
    // Mondays, and then every day.
    expect(within(chart).queryByText("23")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Tage" }));
    expect(within(chart).getAllByText("23").length).toBeGreaterThan(0);
    expect(document.cookie).toContain("buketz-gantt-scale=days");
  });

  it("has the groups of the view with their further pages and new tasks", () => {
    show(
      [
        group([task("a", null, "2027-01-01")], {
          key: "open",
          name: "Offen",
          value: "open",
          count: 60,
          more: true,
        }),
        group([], { key: "doing", name: "In Arbeit", value: "doing" }),
      ],
      { group: "status" },
    );
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["Offen 60"]);
    expect(
      screen
        .getByRole("link", { name: "Weitere Aufgaben laden: Offen" })
        .getAttribute("href"),
    ).toBe("/w?mehr=open&darstellung=gantt&gruppe=status");
    fireEvent.click(
      screen.getByRole("link", { name: "Aufgabe hinzufügen: Offen" }),
    );
    expect(
      screen.getByRole("textbox", {
        name: "Name der neuen Aufgabe in „Offen“",
      }),
    ).toBeTruthy();
  });

  it("marks weekends only where they are skipped, and says when nothing is there", () => {
    const tasks = [group([task("a", null, "2027-01-01")])];
    const shade = () => document.querySelector("[data-weekends]");
    show(tasks);
    expect(shade()).toBeNull();
    cleanup();
    show(tasks, { skipWeekends: true });
    expect(shade()).toBeTruthy();
    cleanup();
    show([]);
    expect(screen.getByText("Keine Aufgaben.")).toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
  });
});
