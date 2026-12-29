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
import { dateInputOf } from "@/app/_ui/date-test";
import { offerUndo, UndoHost } from "@/app/_ui/undo";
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
const schedule = vi.hoisted(() => ({
  rescheduleAction: vi.fn(),
  linkTasksAction: vi.fn(),
}));
vi.mock("../aufgaben/schedule-actions", () => schedule);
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
  offerUndo(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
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
  const chart = (shown: GanttGroup[]) => (
    <Gantt
      place={place}
      groups={shown}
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
    />
  );
  const { rerender } = render(
    <>
      {chart(groups)}
      <UndoHost />
    </>,
  );
  /** The page after a refresh. */
  return (next: GanttGroup[]) =>
    rerender(
      <>
        {chart(next)}
        <UndoHost />
      </>,
    );
}
const bar = (id: string) =>
  document.querySelector<HTMLElement>(`[data-gantt-bar="${id}"]`)!;
const row = (id: string) =>
  document.querySelector<HTMLElement>(`[data-gantt-row="${id}"]`)!;

const menuItem = (id: string, name: string) =>
  [
    ...row(id).querySelectorAll<HTMLElement>(
      '[role="menuitem"], [role="menuitemcheckbox"]',
    ),
  ].find((it) => it.textContent === name)!;

/** A day is ten pixels wide, as far as the tests need a layout. */
const DAY = 10;
function layOut() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => {
      const chart = screen.getByRole("region", { name: "Zeitplan" });
      const days = Number(chart.style.getPropertyValue("--days"));
      return new DOMRect(0, 0, days * DAY, 40);
    },
  );
}
const at = (clientX: number) => ({ clientX, clientY: 300, button: 0 });
/** Presses the element with the mouse and moves it, without letting go. */
function drag(element: Element, by: number) {
  fireEvent.pointerDown(element, { ...at(1000), pointerType: "mouse" });
  for (const part of [0.5, 1]) {
    fireEvent.pointerMove(window, at(1000 + by * part));
  }
}
/** Lets go, and clicks what lies there as a browser does. Only a click that follows at once is swallowed. */
const drop = (below?: Element) =>
  act(async () => {
    fireEvent.pointerUp(window);
    if (below) fireEvent.click(below);
    await new Promise((done) => setTimeout(done));
  });
const partOf = (id: string, part: string) =>
  bar(id).querySelector(`[data-gantt-part="${part}"]`)!;
const daysOf = (id: string) => {
  const { left, width } = bar(id).style;
  const start = document
    .querySelector<HTMLElement>("[data-today]")!
    .style.left.match(/\* ([\d.]+)/)![1]!;
  // Of the begin from today on, and of the length.
  return [left.match(/\* ([\d.]+)/)![1]!, width.match(/\* ([\d.]+)/)![1]!].map(
    (one, index) => Number(one) - (index === 0 ? Number(start) - 0.5 : 0),
  );
};
const sent = (action: { mock: { calls: unknown[][] } }, call = -1) =>
  Object.fromEntries(action.mock.calls.at(call)![1] as FormData);
const changeOf = (call?: number) =>
  JSON.parse(String(sent(schedule.rescheduleAction, call).change));
const moved = (version: number, more: object = {}) => ({
  status: "moved",
  version,
  message: "Verschoben.",
  undo: '{"version":4,"revert":"R"}',
  ...more,
});

describe("moving a bar", () => {
  // Today is the 22nd.
  const tasks = () => [group([task("a", "2026-12-23", "2026-12-24")])];

  it("shows where it goes, sends the rule of the view and takes it back", async () => {
    layOut();
    const refresh = show(tasks(), { rule: "overlap", skipWeekends: true });
    let answer: (value: object) => void = () => {};
    schedule.rescheduleAction.mockReturnValueOnce(
      new Promise((resolve) => (answer = resolve)),
    );
    drag(bar("a"), 3 * DAY);
    // From Wednesday to Saturday, which is skipped.
    expect(daysOf("a")).toEqual([6, 2]);
    expect(document.querySelector("[data-move-label]")!.textContent).toBe(
      "28. Dez. bis 29. Dez.",
    );
    const clicked = vi.fn();
    bar("a").addEventListener("click", clicked);
    await drop(bar("a"));
    expect(clicked).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(bar("a"));
    // It stays there while it is sent, and until the page knows it.
    expect(daysOf("a")).toEqual([6, 2]);
    expect(sent(schedule.rescheduleAction)).toMatchObject({
      workspaceId: "w",
      projectId: "p",
      taskId: "a",
    });
    expect(changeOf()).toEqual({
      version: 3,
      rule: "overlap",
      skipWeekends: true,
      planned: { date: "2026-12-28" },
      deadline: { date: "2026-12-29" },
    });
    await act(async () => answer(moved(4)));
    expect(daysOf("a")).toEqual([6, 2]);
    expect(screen.getByText("Verschoben.")).toBeTruthy();
    refresh([group([task("a", "2026-12-30", "2026-12-31", { version: 5 })])]);
    expect(daysOf("a")).toEqual([8, 2]);

    schedule.rescheduleAction.mockResolvedValueOnce({
      status: "refused",
      message: "Seitdem geändert.",
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    });
    expect(sent(schedule.rescheduleAction).change).toBe(
      '{"version":4,"revert":"R"}',
    );
    expect(screen.getByText("Seitdem geändert.")).toBeTruthy();
  });

  it("puts it back with Escape and when it is refused", async () => {
    layOut();
    show(tasks());
    drag(bar("a"), 30);
    expect(daysOf("a")).toEqual([4, 2]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(daysOf("a")).toEqual([1, 2]);
    await drop();
    expect(schedule.rescheduleAction).not.toHaveBeenCalled();

    schedule.rescheduleAction.mockResolvedValueOnce({
      status: "refused",
      message: "Inzwischen geändert.",
    });
    drag(bar("a"), 30);
    await drop();
    expect(daysOf("a")).toEqual([1, 2]);
    expect(screen.getByRole("alert").textContent).toContain(
      "Inzwischen geändert.",
    );
  });

  it("changes one end alone, and gives a deadline a begin", async () => {
    layOut();
    schedule.rescheduleAction.mockResolvedValue(moved(4));
    show([
      group([
        task("a", "2026-12-23", "2026-12-24"),
        task("b", null, "2026-12-28"),
        task("c", null, "2026-12-28", { milestone: true }),
      ]),
    ]);
    drag(partOf("a", "end"), 20);
    await drop();
    expect(changeOf()).toEqual({
      version: 3,
      rule: "none",
      skipWeekends: false,
      deadline: { date: "2026-12-26" },
    });
    drag(partOf("b", "start"), -20);
    await drop();
    expect(changeOf()).toMatchObject({ planned: { date: "2026-12-26" } });
    expect(changeOf()).not.toHaveProperty("deadline");
    expect(bar("c").querySelector("[data-gantt-part]")).toBeNull();
  });

  it("takes keys that follow each other as one change, and the next one builds on it", async () => {
    layOut();
    let answer: (value: object) => void = () => {};
    schedule.rescheduleAction
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValueOnce(moved(5));
    show(tasks());
    const press = (key: string, shiftKey = false) =>
      fireEvent.keyDown(bar("a"), { key, shiftKey });
    press("ArrowRight");
    press("ArrowRight");
    press("ArrowRight", true);
    expect(daysOf("a")).toEqual([3, 3]);
    expect(screen.getByText("25. Dez. bis 27. Dez.")).toBeTruthy();
    expect(schedule.rescheduleAction).not.toHaveBeenCalled();
    await act(async () => void fireEvent.blur(bar("a")));
    press("ArrowLeft");
    await act(async () => void fireEvent.blur(bar("a")));
    expect(schedule.rescheduleAction).toHaveBeenCalledOnce();
    expect(changeOf()).toMatchObject({
      version: 3,
      planned: { date: "2026-12-25" },
      deadline: { date: "2026-12-27" },
    });
    await act(async () => answer(moved(4)));
    expect(schedule.rescheduleAction).toHaveBeenCalledTimes(2);
    expect(changeOf()).toMatchObject({
      version: 4,
      planned: { date: "2026-12-24" },
      deadline: { date: "2026-12-26" },
    });
    expect(daysOf("a")).toEqual([2, 3]);
  });

  it("moves with the sheet of its menu, which names the rule", async () => {
    show(
      [
        group([
          task("a", "2026-12-23", "2026-12-24", { blocks: others("away") }),
        ]),
      ],
      { rule: "gap" },
    );
    fireEvent.click(menuItem("a", "Termin ändern"));
    const sheet = within(screen.getByRole("dialog"));
    expect(
      sheet.getByText(
        "Abhängige Aufgaben: immer mit gleichem Abstand verschieben. Einstellbar unter „Anzeige“.",
      ),
    ).toBeTruthy();
    const begin = dateInputOf(sheet.getByLabelText("Beginn: Datum"));
    expect(begin.value).toBe("2026-12-23");
    fireEvent.change(begin, { target: { value: "2026-12-21" } });
    const save = () =>
      act(async () => void fireEvent.submit(begin.closest("form")!));
    // Somebody else was faster: that is said before it is replaced.
    schedule.rescheduleAction
      .mockResolvedValueOnce({
        status: "refused",
        message: "Konflikt",
        current: {
          version: 7,
          planned: null,
          deadline: { date: "2026-12-30" },
        },
      })
      .mockResolvedValueOnce(moved(8));
    await save();
    expect(
      sheet.getByText(/geändert \(Beginn: leer, Deadline: 30\.12\.2026\)/),
    ).toBeTruthy();
    await save();
    expect(changeOf()).toEqual({
      version: 7,
      rule: "gap",
      skipWeekends: false,
      planned: { date: "2026-12-21" },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Rückgängig" })).toBeTruthy();
  });
});

describe("connecting tasks", () => {
  const tasks = () => [
    group([
      task("a", null, "2026-12-24"),
      task("b", null, "2026-12-28", { blockedBy: others("a", "away") }),
      task("c", null, null),
    ]),
  ];

  it("lets the task wait on which the dot of another one is dropped", async () => {
    layOut();
    show(tasks());
    const over = (id: string) =>
      vi
        .spyOn(document, "elementFromPoint")
        .mockReturnValue(within(row(id)).getByRole("link", { name: /^Titel/ }));
    schedule.linkTasksAction.mockResolvedValue({
      status: "changed",
      message: "„Titel c“ wartet jetzt auf „Titel a“.",
    });
    over("c");
    drag(partOf("a", "link"), 50);
    expect(document.querySelector("[data-link-line]")).toBeTruthy();
    expect(document.querySelector("[data-drag-label]")!.textContent).toBe(
      "„Titel c“ wartet dann auf „Titel a“",
    );
    await drop();
    expect(document.querySelector("[data-link-line]")).toBeNull();
    expect(sent(schedule.linkTasksAction)).toEqual({
      workspaceId: "w",
      projectId: "p",
      taskId: "c",
      blockerId: "a",
      intent: "add",
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    });
    expect(sent(schedule.linkTasksAction).intent).toBe("remove");
    expect(schedule.rescheduleAction).not.toHaveBeenCalled();
  });

  it("connects and releases in the menu, and says why it does not", async () => {
    show(tasks());
    fireEvent.click(menuItem("b", "Wartet auf"));
    const choices = () =>
      [
        ...row("b").querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'),
      ].map((it) => [it.textContent, it.getAttribute("aria-checked")]);
    // Those of the chart alone.
    expect(choices()).toEqual([
      ["Titel a", "true"],
      ["Titel c", "false"],
    ]);
    schedule.linkTasksAction.mockResolvedValueOnce({
      status: "refused",
      message: "Das ergäbe einen Kreis.",
    });
    await act(async () => void fireEvent.click(menuItem("b", "Titel c")));
    expect(sent(schedule.linkTasksAction)).toMatchObject({
      taskId: "b",
      blockerId: "c",
      intent: "add",
    });
    expect(screen.getByRole("alert").textContent).toContain("Kreis");
  });
});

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
    expect(document.querySelector("[data-gantt-part]")).toBeNull();
    expect(bar("a").getAttribute("aria-keyshortcuts")).toBeNull();
    fireEvent.keyDown(bar("a"), { key: "ArrowRight" });
    drag(bar("a"), 40);
    fireEvent.pointerUp(window);
    expect(schedule.rescheduleAction).not.toHaveBeenCalled();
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
