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
import { monthDays } from "@/lib/tasks/calendar-days";
import type { ListTask } from "../aufgaben/list-data";
import type { TaskPlace } from "../aufgaben/place";
import { DEFAULT_VIEW, type ViewSource } from "../aufgaben/view-options";
import { readShown } from "./address";
import { Calendar } from "./calendar";
import type { CalendarMonth } from "./data";

const router = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const actions = vi.hoisted(() => ({
  quickAddAction: vi.fn(),
  setStatusAction: vi.fn(),
  saveValueAction: vi.fn(),
  moveDeadlineAction: vi.fn(),
  dayTasksAction: vi.fn(),
  myTaskFormAction: vi.fn(),
  addMyTaskAction: vi.fn(),
}));
vi.mock("../aufgaben/actions", () => actions);
vi.mock("../aufgaben/arrange-actions", () => ({}));
vi.mock("../aufgaben/deadline-actions", () => actions);
vi.mock("../aufgaben/subtask-actions", () => ({}));
vi.mock("../aufgaben/project-move-actions", () => ({
  moveToProjectAction: vi.fn(),
}));
vi.mock("../einstellungen/papierkorb/actions", () => ({}));
vi.mock("../../../aufgaben/actions", () => actions);
vi.mock("./day-actions", () => actions);
vi.mock("@/lib/db", () => ({ withActingAccount: vi.fn() }));

const NOW = new Date("2026-12-22T10:00:00Z");
beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
/** What the calendars of others answer; none of them unless a test says otherwise. */
let others: unknown = { timeZone: "Europe/Berlin", calendars: [], dates: [] };
const asked = vi.fn<(address: string, init?: RequestInit) => Promise<Response>>(
  async () =>
    others instanceof Error
      ? new Response(null, { status: 500 })
      : Response.json(others),
);
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  others = { timeZone: "Europe/Berlin", calendars: [], dates: [] };
  asked.mockClear();
  vi.stubGlobal("fetch", asked);
  document.cookie = "qatlas-one-other-calendars-hidden=; Max-Age=0; Path=/";
});
afterEach(() => {
  cleanup();
  offerUndo(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const entry = { color: null, active: true, version: 1 } as const;
const source = {
  me: "me",
  statuses: [
    { ...entry, id: "open", name: "Offen", category: "open" },
    { ...entry, id: "done", name: "Erledigt", category: "done" },
  ],
  types: [],
  labels: [],
  sections: [],
  people: [],
  fields: [],
} as unknown as ViewSource;
const task = (
  id: string,
  deadline: ListTask["deadline"],
  more: Partial<ListTask> = {},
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
    deadline,
    parent: null,
    hiddenParent: false,
    subtasks: [],
    hiddenSubtasks: 0,
    openSubtasks: 0,
    placementVersion: 0,
    ...more,
  }) as ListTask;

/** December 2026 with these tasks by their day; `counts`: of days with more than these. */
function month(
  tasks: Record<string, ListTask[]>,
  counts: Record<string, number> = {},
  query = "",
): CalendarMonth {
  const shown = readShown(new URLSearchParams(query), "Europe/Berlin", NOW);
  const part = (key: string) => ({
    count: counts[key] ?? tasks[key]?.length ?? 0,
    tasks: tasks[key] ?? [],
  });
  return {
    shown,
    timeZone: "Europe/Berlin",
    days: monthDays(shown.month).map((day) => ({ day, ...part(day) })),
    chosen: part(shown.day),
    undated: part("ohne"),
  };
}

type Shown = {
  canEdit?: boolean;
  mine?: boolean;
  more?: string[];
};
const view = (
  shown: CalendarMonth,
  { canEdit = true, mine = false, more = [] }: Shown = {},
) => {
  const place: TaskPlace = {
    workspaceId: "w",
    path: "/w",
    projectId: mine ? null : "p",
    projects: { p: { canEdit, members: [] } },
    moveProjects: [],
  };
  return (
    <>
      <Calendar
        place={place}
        month={shown}
        source={source}
        options={{ ...DEFAULT_VIEW, presentation: "calendar", view: "v" }}
        more={more}
        canEdit={canEdit}
        quickAdd={canEdit && !mine ? { required: [], priorities: [] } : null}
        addTo={mine ? [{ id: "p", name: "Projekt" }] : []}
      />
      <UndoHost />
    </>
  );
};
const day = (key: string) =>
  document.querySelector<HTMLElement>(`[data-day="${key}"]`)!;
const dayButton = (key: string) =>
  document.querySelector<HTMLElement>(`button[data-day-button="${key}"]`)!;
const sent = (action: ReturnType<typeof vi.fn>) =>
  Object.fromEntries(action.mock.calls.at(-1)![1] as FormData);
const href = (name: string) =>
  screen.getByRole("link", { name }).getAttribute("href");

const DAY = "2026-12-24";

describe("the month", () => {
  it("turns its pages without leaving the open view", () => {
    render(view(month({})));
    expect(href("Voriger Monat")).toBe(
      "/w?monat=2026-11&darstellung=kalender&ansicht=v",
    );
    expect(href("Nächster Monat")).toBe(
      "/w?monat=2027-01&darstellung=kalender&ansicht=v",
    );
    expect(href("Heute")).toBe("/w?darstellung=kalender&ansicht=v");
  });

  it("names every day with the number of its tasks and marks today", () => {
    render(
      view(
        month(
          { [DAY]: [task("a", { date: DAY })], "2026-12-25": [] },
          {
            [DAY]: 7,
          },
        ),
      ),
    );
    expect(dayButton(DAY).getAttribute("aria-label")).toBe(
      "Donnerstag, 24. Dezember, 7 Aufgaben",
    );
    expect(dayButton("2026-12-22").getAttribute("aria-label")).toBe(
      "Dienstag, 22. Dezember, keine Aufgaben, heute",
    );
    expect(within(day(DAY)).getByText("6 weitere")).toBeTruthy();
    // All of them on a phone, where the day leads to its list.
    const link = day(DAY).querySelector("a[data-day-button]")!;
    expect(link.getAttribute("href")).toBe(
      `/w?monat=2026-12&tag=${DAY}&darstellung=kalender&ansicht=v`,
    );
  });

  it("says in words what the look of a task means", () => {
    render(
      view(
        month({
          "2026-12-21": [
            task("a", { date: "2026-12-21" }),
            task(
              "b",
              { date: "2026-12-21" },
              {
                status: "done",
                statusCategory: "done",
              },
            ),
          ],
          "2026-12-25": [
            // Late on the 24th in New York.
            task("c", {
              at: "2026-12-25T04:30:00.000Z",
              timeZone: "America/New_York",
            }),
          ],
        }),
      ),
    );
    const names = ["2026-12-21", "2026-12-25"].flatMap((key) =>
      [...day(key).querySelectorAll("[data-drag-item] a")].map(
        ({ textContent }) => textContent,
      ),
    );
    expect(names).toEqual([
      "Titel a, Status: Offen, überfällig",
      "Titel b, Status: Erledigt",
      "Titel c, Status: Offen, Deadline: 25.12.2026, 05:30 Uhr",
    ]);
  });

  it("loads further tasks of a list without losing the shown day", () => {
    render(
      view(
        month(
          { [DAY]: [task("a", { date: DAY })], ohne: [task("b", null)] },
          { [DAY]: 60, ohne: 200 },
          `tag=${DAY}`,
        ),
        { more: ["ohne"] },
      ),
    );
    const links = screen
      .getAllByRole("link", { name: /weitere/ })
      .map((link) => link.getAttribute("href"));
    expect(new Set(links)).toEqual(
      new Set([
        `/w?tag=${DAY}&mehr=ohne&mehr=${DAY}&darstellung=kalender&ansicht=v`,
        `/w?tag=${DAY}&mehr=ohne&mehr=ohne&darstellung=kalender&ansicht=v`,
      ]),
    );
  });

  it("lets nobody drag, add or change without the right", () => {
    render(
      view(
        month({ [DAY]: [task("a", { date: DAY })], ohne: [task("b", null)] }),
        { canEdit: false },
      ),
    );
    expect(document.querySelector("[data-drag-item]")).toBeNull();
    expect(document.querySelector("[data-drag-list]")).toBeNull();
    expect(document.querySelector("[data-deadline-move]")).toBeNull();
    expect(screen.queryByRole("button", { name: /anlegen/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Aktionen/ })).toBeNull();
  });
});

describe("the keys", () => {
  it("go from day to day, and the tab key reaches one of them", () => {
    render(view(month({})));
    const stops = () =>
      [
        ...document.querySelectorAll<HTMLElement>("button[data-day-button]"),
      ].filter(({ tabIndex }) => tabIndex === 0);
    expect(stops()).toEqual([dayButton("2026-12-22")]);
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement!, { key });
    // Without a layout every button counts as unseen, and the link of the phone comes first.
    const focused = () =>
      (document.activeElement as HTMLElement).dataset.dayButton;
    act(() => dayButton("2026-12-22").focus());
    press("ArrowUp");
    expect(focused()).toBe("2026-12-15");
    press("ArrowLeft");
    expect(focused()).toBe("2026-12-14");
    press("ArrowDown");
    press("ArrowRight");
    expect(focused()).toBe("2026-12-22");
    // Nothing lies below the last week.
    press("ArrowDown");
    press("ArrowDown");
    expect(focused()).toBe("2026-12-29");
    expect(stops()).toEqual([dayButton("2026-12-29")]);
  });
});

describe("the menu of a day", () => {
  const menu = () => screen.getByRole("menu", { name: /^Aufgaben am/ });
  const items = () =>
    within(menu())
      .getAllByRole("menuitem")
      .map(({ textContent }) => textContent);

  it("reads what the day has no room for, and opens a task", async () => {
    const named = (id: string) => ({
      id,
      title: `Titel ${id}`,
      mark: "open",
      projectId: "p",
    });
    actions.dayTasksAction
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ count: 2, tasks: ["a", "z"].map(named) });
    render(view(month({ [DAY]: [task("a", { date: DAY })] }, { [DAY]: 2 })));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^1 weitere/ }));
    });
    expect(items()).toEqual([
      "Titel a",
      "Laden fehlgeschlagen. Erneut versuchen",
      "Aufgabe anlegen",
    ]);
    await act(async () => {
      fireEvent.click(within(menu()).getByText(/^Laden fehlgeschlagen/));
    });
    expect(actions.dayTasksAction).toHaveBeenLastCalledWith(
      { workspaceId: "w", projectId: "p" },
      "?darstellung=kalender&ansicht=v",
      DAY,
      1,
    );
    expect(items()).toEqual(["Titel a", "Titel z", "Aufgabe anlegen"]);
    fireEvent.click(within(menu()).getByText("Titel z"));
    expect(router.push).toHaveBeenCalledWith(
      "/workspaces/w/projekte/p/aufgaben/z",
    );
  });

  it("adds a task with the deadline of the day", async () => {
    actions.quickAddAction.mockResolvedValue({
      attempt: 1,
      tone: "info",
      message: "Angelegt.",
      values: {},
      taskId: "n",
    });
    render(view(month({})));
    fireEvent.click(dayButton(DAY));
    expect(items()).toEqual(["Nichts fällig.", "Aufgabe anlegen"]);
    fireEvent.click(within(menu()).getByText("Aufgabe anlegen"));
    const input = within(day(DAY)).getByRole("textbox", {
      name: "Name der neuen Aufgabe in „Donnerstag, 24. Dezember“",
    });
    fireEvent.change(input, { target: { value: "Neu" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(sent(actions.quickAddAction)).toEqual({
      workspaceId: "w",
      projectId: "p",
      title: "Neu",
      "deadline.date": DAY,
    });
    expect(within(day(DAY)).getByRole("link", { name: "Neu" })).toBeTruthy();
  });

  it("asks for the project over several of them, the day is filled in", async () => {
    actions.myTaskFormAction.mockImplementation(async (_, __, presets) => ({
      status: "ok",
      options: { required: [], priorities: [] },
      sections: [],
      presets,
    }));
    render(view(month({}), { mine: true }));
    await act(async () => {
      fireEvent.click(
        within(day(DAY)).getByRole("button", { name: /anlegen$/ }),
      );
    });
    const sheet = screen.getByRole("dialog", { name: "Neue Aufgabe" });
    const deadline = dateInputOf(within(sheet).getByLabelText("Deadline"));
    expect(deadline.value).toBe(DAY);
    expect(deadline.closest("details")!.open).toBe(true);
    // Once: a second one would win over what is entered.
    expect(sheet.querySelectorAll('[name="deadline.date"]')).toHaveLength(1);
  });
});

describe("a finger", () => {
  /** From one point to the other, after it was held for so long. */
  function swipe(from: [number, number], to: [number, number], held = 0) {
    const send = (type: string, [clientX, clientY]: number[], time: number) => {
      const event = new Event(type, { bubbles: true });
      const touches = { value: [{ clientX, clientY }] };
      Object.defineProperties(event, {
        timeStamp: { value: time },
        touches,
        changedTouches: touches,
      });
      fireEvent(dayButton(DAY), event);
    };
    send("touchstart", from, 1000);
    send("touchmove", to, 1050 + held);
    send("touchend", to, 1060 + held);
  }
  const NEXT = "/w?monat=2027-01&darstellung=kalender&ansicht=v";

  it("turns the page across, but neither up nor after holding", () => {
    render(view(month({})));
    swipe([300, 100], [260, 100]);
    swipe([300, 100], [240, 300]);
    swipe([300, 100], [100, 100], 500);
    expect(router.replace).not.toHaveBeenCalled();
    swipe([300, 100], [200, 110]);
    expect(router.replace).toHaveBeenLastCalledWith(NEXT, { scroll: false });
    swipe([200, 100], [300, 110]);
    expect(router.replace.mock.lastCall![0]).toContain("monat=2026-11");
  });
});

describe("dropping a task on a day", () => {
  const at = (index: number) =>
    ({
      left: index * 100,
      right: index * 100 + 100,
      top: 0,
      bottom: 100,
      width: 100,
      height: 100,
    }) as DOMRect;
  const LISTS = ["2026-12-22", DAY, "ohne"];

  /** Lays the days beside each other and drags the task onto the list. */
  async function drag(id: string, list: string) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const own = LISTS.indexOf(this.dataset.dragList ?? "");
        if (own >= 0 && !this.classList.contains("md:hidden")) return at(own);
        if (this.dataset.dragList) return { height: 0 } as DOMRect;
        return { ...at(0), right: 1000, width: 1000 } as DOMRect;
      },
    );
    document.elementFromPoint = () => null;
    const x = LISTS.indexOf(list) * 100 + 50;
    const card = document.querySelector(
      `[data-drag-card][data-drag-item=${id}]`,
    )!;
    fireEvent.pointerDown(card, { button: 0, clientX: 5, clientY: 50 });
    fireEvent.pointerMove(window, { clientX: x, clientY: 50 });
    await act(async () => {
      fireEvent.pointerUp(window, { clientX: x, clientY: 50 });
    });
    vi.restoreAllMocks();
  }
  const shown = () =>
    month({ "2026-12-22": [task("a", { date: "2026-12-22" })] });

  it("moves its deadline there and takes that back", async () => {
    actions.moveDeadlineAction
      .mockResolvedValueOnce({
        status: "moved",
        message: "Verschoben.",
        undo: "zurück",
      })
      .mockResolvedValueOnce({ status: "moved", message: "Wieder da." });
    render(view(shown()));
    await drag("a", "2026-12-22");
    expect(actions.moveDeadlineAction).not.toHaveBeenCalled();
    await drag("a", DAY);
    const address = { workspaceId: "w", projectId: "p", taskId: "a" };
    expect(sent(actions.moveDeadlineAction)).toEqual({
      ...address,
      version: "3",
      day: DAY,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    });
    expect(sent(actions.moveDeadlineAction)).toEqual({
      ...address,
      undo: "zurück",
    });
    expect(screen.getByText("Wieder da.")).toBeTruthy();
  });

  it("removes it below the month and says when it was refused", async () => {
    actions.moveDeadlineAction.mockResolvedValueOnce({
      status: "refused",
      message: "Inzwischen geändert.",
    });
    render(view(shown()));
    await drag("a", "ohne");
    expect(sent(actions.moveDeadlineAction)).toMatchObject({ day: "" });
    expect(screen.getByText("Inzwischen geändert.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
  });
});

describe("the calendars of others", () => {
  const calendar = (state = "ready") => ({
    id: "c",
    name: "Verein",
    color: "blue",
    state,
    incomplete: false,
  });
  const date = (key: string, more: Record<string, unknown> = {}) => ({
    calendarId: "c",
    key,
    title: `Termin ${key}`,
    location: null,
    url: null,
    day: DAY,
    lastDay: DAY,
    startAt: null,
    endAt: null,
    ...more,
  });
  const answer = (dates: unknown[], state?: string) => ({
    timeZone: "Europe/Berlin",
    calendars: [calendar(state)],
    dates,
  });
  const named = (key: string) =>
    within(day(key))
      .queryAllByRole("button", { name: /Kalender Verein$/ })
      .map((button) => button.getAttribute("aria-label"));
  const shown = async (element = view(month({}))) => {
    await act(async () => void render(element));
  };

  it("asks for the weeks of the month and puts whole days and times on their days", async () => {
    others = answer([
      date("frei", { day: "2026-12-23", lastDay: DAY }),
      date("abend", {
        startAt: "2026-12-24T18:30:00.000Z",
        endAt: "2026-12-24T20:00:00.000Z",
      }),
      date("reise", {
        day: "2026-12-28",
        lastDay: "2026-12-30",
        startAt: "2026-12-28T08:00:00.000Z",
        endAt: "2026-12-30T11:00:00.000Z",
      }),
    ]);
    await shown();
    expect(asked.mock.calls[0]![0]).toBe(
      "/api/v1/me/calendar-dates?from=2026-11-30&to=2027-01-03",
    );
    expect(named("2026-12-23")).toEqual([
      "Termin frei, ganztägig, Kalender Verein",
    ]);
    expect(named(DAY)).toEqual([
      "Termin frei, ganztägig, Kalender Verein",
      "Termin abend, 19:30 bis 21:00, Kalender Verein",
    ]);
    expect(["2026-12-28", "2026-12-29", "2026-12-30"].flatMap(named)).toEqual([
      "Termin reise, ab 09:00, Kalender Verein",
      "Termin reise, ganztägig, Kalender Verein",
      "Termin reise, bis 12:00, Kalender Verein",
    ]);
    expect(dayButton(DAY).getAttribute("aria-label")).toBe(
      "Donnerstag, 24. Dezember, keine Aufgaben, 2 Termine aus anderen Kalendern",
    );
  });

  it("keeps the tasks and gathers further dates, none of which can be dragged", async () => {
    others = answer(["a", "b", "c", "d"].map((key) => date(key)));
    await shown(view(month({ [DAY]: [task("x", { date: DAY })] })));
    expect(day(DAY).querySelectorAll("[data-drag-item]")).toHaveLength(1);
    expect(named(DAY)).toHaveLength(2);
    const button = within(day(DAY)).getAllByRole("button", {
      name: /Kalender Verein$/,
    })[0]!;
    expect(button.closest("[data-drag-item]")).toBeNull();
    expect(button.getAttribute("draggable")).toBeNull();
    await act(async () =>
      fireEvent.click(
        within(day(DAY)).getByRole("button", {
          name: "2 weitere Termine am Donnerstag, 24. Dezember",
        }),
      ),
    );
    const dialog = screen.getByRole("dialog", { hidden: true });
    expect(dialog.textContent).toContain("Termin d");
    expect(dialog.textContent).toContain("Kalender: Verein");
  });

  it("shows the texts of others as text and only links with https", async () => {
    others = answer([
      date("a", {
        title: "<b>fett</b>",
        location: "Halle",
        url: "https://example.org/x",
      }),
    ]);
    await shown();
    await act(async () =>
      fireEvent.click(
        within(day(DAY)).getByRole("button", { name: /^<b>fett<\/b>/ }),
      ),
    );
    const dialog = screen.getByRole("dialog", { hidden: true });
    expect(dialog.querySelector("b")).toBeNull();
    expect(dialog.textContent).toContain("Ort: Halle");
    const link = dialog.querySelector("a")!;
    expect([link.getAttribute("href"), link.rel, link.target]).toEqual([
      "https://example.org/x",
      "noopener noreferrer",
      "_blank",
    ]);
  });

  it("is switched off for this device, and offers no switch without a calendar", async () => {
    await shown();
    expect(screen.queryByRole("switch")).toBeNull();
    cleanup();
    others = answer([date("a")]);
    await shown();
    const toggle = screen.getByRole("switch", { name: "Andere Kalender" });
    await act(async () => fireEvent.click(toggle));
    expect(named(DAY)).toEqual([]);
    expect(document.cookie).toContain("qatlas-one-other-calendars-hidden=1");
    cleanup();
    await shown();
    expect(named(DAY)).toEqual([]);
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("asks again while dates are worked out, a limited number of times", async () => {
    vi.useFakeTimers({ now: NOW });
    others = answer([], "calculating");
    await shown();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(asked).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(600_000));
    expect(asked).toHaveBeenCalledTimes(7);
    expect(screen.getByText(/nicht alle Termine da/)).toBeTruthy();
  });

  it("stops asking once the month is left", async () => {
    let signal: AbortSignal | undefined;
    asked.mockImplementationOnce((_address, init) => {
      signal = init!.signal!;
      return new Promise<Response>(() => {});
    });
    await shown();
    cleanup();
    expect(signal!.aborted).toBe(true);
  });

  it("leaves the tasks when it fails and says so", async () => {
    others = new Error("down");
    await shown(view(month({ [DAY]: [task("x", { date: DAY })] })));
    expect(screen.getByRole("alert").textContent).toBe(
      "Andere Kalender konnten nicht geladen werden.",
    );
    expect(day(DAY).textContent).toContain("Titel x");
  });
});
