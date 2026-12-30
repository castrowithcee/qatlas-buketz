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
import { finderOf, WithPeople } from "@/app/_ui/people-test";
import { dateInputOf } from "@/app/_ui/date-test";
import { offerUndo, UndoHost } from "@/app/_ui/undo";
import type { ListGroup, ListTask } from "./list-data";
import type { TaskPlace } from "./place";
import { TaskList } from "./task-list";
import {
  DEFAULT_VIEW,
  type ViewOptions,
  type ViewSource,
} from "./view-options";

const router = vi.hoisted(() => ({
  refresh: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const actions = vi.hoisted(() => ({
  quickAddAction: vi.fn(),
  setStatusAction: vi.fn(),
  saveValueAction: vi.fn(),
  arrangeAction: vi.fn(),
  addSubtaskAction: vi.fn(),
  deleteTaskAction: vi.fn(),
  restoreTaskAction: vi.fn(),
  moveDeadlineAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
vi.mock("./arrange-actions", () => actions);
vi.mock("./deadline-actions", () => actions);
vi.mock("./subtask-actions", () => actions);
vi.mock("./project-move-actions", () => ({ moveToProjectAction: vi.fn() }));
vi.mock("../einstellungen/papierkorb/actions", () => ({
  ...actions,
  previewDeletionAction: async () => ({
    status: "ok",
    subtasks: 0,
    until: null,
  }),
}));

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  actions.setStatusAction.mockResolvedValue(null);
  actions.arrangeAction.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  offerUndo(null);
  vi.clearAllMocks();
});

const entry = { color: null, active: true, version: 1 } as const;
const source = {
  me: "me",
  statuses: [
    { ...entry, id: "open", name: "Offen", category: "open" },
    { ...entry, id: "doing", name: "In Arbeit", category: "open" },
    {
      ...entry,
      id: "done",
      name: "Erledigt",
      category: "done",
      isDefaultDone: true,
    },
  ],
  types: [],
  labels: [],
  sections: [{ id: "s1", name: "Planung" }],
  people: [{ id: "me", name: "Mara Vogt" }],
  fields: [],
} as unknown as ViewSource;
const task = (id: string, more: Partial<ListTask> = {}) =>
  ({
    id,
    title: `Titel ${id}`,
    status: "open",
    statusCategory: "open",
    version: 3,
    priority: "none",
    labels: [],
    assignee: null,
    deadline: null,
    parent: null,
    hiddenParent: false,
    subtasks: [],
    hiddenSubtasks: 0,
    openSubtasks: 0,
    placementVersion: 7,
    ...more,
  }) as ListTask;
const group = (
  key: string,
  name: string,
  value: ListGroup["value"],
  tasks: ListTask[],
): ListGroup => ({
  key,
  name,
  value,
  tasks,
  count: tasks.length,
  more: false,
  filter: {},
});
const place = (canEdit: boolean): TaskPlace => ({
  workspaceId: "w",
  path: "/workspaces/w/projekte/p",
  projectId: "p",
  projects: {
    p: {
      canEdit,
      members: [],
    },
  },
  moveProjects: canEdit
    ? [
        { id: "p", name: "Hier", archived: false },
        { id: "q", name: "Dort", archived: false },
      ]
    : [],
});
const find = vi.fn(finderOf([{ id: "me", name: "Mara Vogt" }]));
const show = (
  groups: ListGroup[],
  {
    canEdit = true,
    ...options
  }: Partial<ViewOptions> & { canEdit?: boolean } = {},
) =>
  render(
    <WithPeople find={find}>
      <TaskList
        place={place(canEdit)}
        groups={groups}
        source={source}
        options={{ ...DEFAULT_VIEW, ...options }}
        more={[]}
        quickAdd={canEdit ? { required: [], priorities: [] } : null}
        sections={[{ id: "s1", name: "Planung", version: 1 }]}
      />
      <UndoHost />
    </WithPeople>,
  );
const bySection = () => [
  group("s1", "Planung", "s1", [task("a"), task("b", { assignee: "me" })]),
  group("ohne", "Ohne Abschnitt", null, []),
];

const menuOf = (id: string) =>
  screen.getByRole("button", { name: `Aktionen für Titel ${id}` });
const item = (name: string, role = "menuitem") =>
  within(
    document.querySelector<HTMLElement>('[data-task-menu="a"]')!,
  ).getByRole(role, { name, hidden: true });
const choose = (...names: string[]) =>
  act(async () => {
    for (const name of names) fireEvent.click(item(name));
  });
const offered = (role = "menuitem") =>
  within(document.querySelector<HTMLElement>('[data-task-menu="a"]')!)
    .getAllByRole(role, { hidden: true })
    .map(({ textContent }) => textContent);
const sent = (action: ReturnType<typeof vi.fn>) =>
  Object.fromEntries(action.mock.calls.at(-1)![1] as FormData);

describe("the list", () => {
  it("shows a reader the tasks alone", () => {
    show(bySection(), { canEdit: false });
    expect(screen.getByRole("link", { name: "Titel a" })).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Aktionen für/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /hinzufügen/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Abschnitt" })).toBeNull();
    expect(document.querySelector("[data-drag-item]")).toBeNull();
  });

  describe("a new section", () => {
    const add = () => screen.getByRole("button", { name: "Abschnitt" });
    const line = () =>
      screen.queryByRole<HTMLInputElement>("textbox", {
        name: "Name des Abschnitts",
      });
    const open = (name: string) => {
      show(bySection());
      expect(line()).toBeNull();
      add().focus();
      fireEvent.click(add());
      expect(document.activeElement).toBe(line());
      fireEvent.change(line()!, { target: { value: name } });
      return line()!;
    };
    const answer = (ok: boolean, message: string) =>
      actions.arrangeAction.mockResolvedValue({
        ...{ attempt: 1, ok, message, intent: "create-section", target: "" },
      });

    it("comes once with Enter, although the line is then left", async () => {
      answer(true, "Abschnitt „Einkauf“ angelegt.");
      const input = open(" Einkauf ");
      await act(async () => {
        fireEvent.keyDown(input, { key: "Enter" });
        fireEvent.blur(input);
      });
      expect(line()).toBeNull();
      expect(actions.arrangeAction).toHaveBeenCalledTimes(1);
      expect(sent(actions.arrangeAction)).toEqual({
        ...{ intent: "create-section", projectId: "p", name: "Einkauf" },
      });
      expect(screen.getByText("Abschnitt „Einkauf“ angelegt.")).toBeTruthy();
      expect(document.activeElement).toBe(add());
    });

    it("comes when the line is left", async () => {
      answer(true, "Abschnitt „Einkauf“ angelegt.");
      const input = open("Einkauf");
      await act(async () => fireEvent.blur(input));
      expect(line()).toBeNull();
      expect(actions.arrangeAction).toHaveBeenCalledTimes(1);
    });

    it("does not come from an empty line or after Escape", async () => {
      const input = open("  ");
      await act(async () => fireEvent.blur(input));
      expect(line()).toBeNull();
      cleanup();
      const other = open("Einkauf");
      await act(async () => fireEvent.keyDown(other, { key: "Escape" }));
      expect(line()).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(actions.arrangeAction).not.toHaveBeenCalled();
    });

    it("keeps the line with its text and the reason of a refusal", async () => {
      answer(false, "Der Name fehlt oder ist zu lang.");
      const input = open("Zu lang");
      await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
      expect(line()!.value).toBe("Zu lang");
      expect(screen.getAllByRole("alert").map((it) => it.textContent)).toEqual([
        "Der Name fehlt oder ist zu lang.",
      ]);
    });
  });

  it("offers a new task at the end of every group that takes one", () => {
    show(bySection());
    expect(
      screen
        .getAllByRole("link", { name: /^Aufgabe hinzufügen/ })
        .map((link) => link.getAttribute("aria-label")),
    ).toEqual([
      "Aufgabe hinzufügen: Planung",
      "Aufgabe hinzufügen: Ohne Abschnitt",
    ]);
    cleanup();
    show([group("former", "Unbekannt", "former", [task("a")])], {
      group: "zustaendig",
    });
    expect(
      screen
        .getAllByRole("link", { name: /^Aufgabe hinzufügen/ })
        .map((link) => link.getAttribute("aria-label")),
    ).toEqual(["Aufgabe hinzufügen"]);
  });

  it("opens a folded section for a new task", () => {
    show(bySection());
    const fold = screen.getByRole("button", {
      name: "Aufgaben in „Planung“ anzeigen",
    });
    const link = screen.getByRole("link", {
      name: "Aufgabe hinzufügen: Planung",
    });
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(link);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
  });

  it("names the status only where neither group nor checkbox say it", () => {
    const tasks = [
      task("a", { status: "doing" }),
      task("b", { status: "done", statusCategory: "done" }),
      task("c"),
    ];
    const named = () =>
      [...document.querySelectorAll('[data-tip^="Status: "]')].map((node) =>
        node.getAttribute("data-tip"),
      );
    show([group("alle", "Aufgaben", null, tasks)], { group: "keine" });
    expect(named()).toEqual(["Status: In Arbeit"]);
    cleanup();
    show([group("alle", "Aufgaben", null, tasks)], {
      group: "keine",
      canEdit: false,
    });
    expect(named()).toEqual(["Status: In Arbeit", "Status: Erledigt"]);
    cleanup();
    show([group("doing", "In Arbeit", "doing", [tasks[0]!])], {
      group: "status",
    });
    expect(named()).toEqual([]);
    expect(
      screen.getByRole("heading", { level: 3 }).querySelector("[data-mark]"),
    ).toHaveProperty("dataset.mark", "active");
  });

  it("opens the task also from the signs beside its title", () => {
    show([group("alle", "Aufgaben", null, [task("a", { priority: "high" })])], {
      group: "keine",
    });
    const clicked = vi.fn((event: Event) => event.preventDefault());
    screen
      .getByRole("link", { name: "Titel a" })
      .addEventListener("click", clicked);
    fireEvent.click(document.querySelector('[data-tip="Priorität: Hoch"]')!);
    expect(clicked).toHaveBeenCalledOnce();
  });
});

describe("the menu of a task", () => {
  it("offers everything to whoever may edit, deleting last", () => {
    show(bySection());
    expect(menuOf("a")).toBeTruthy();
    expect(offered()).toEqual([
      "Status",
      "Zuständig",
      "Termin ändern",
      "Verschieben",
      "Unteraufgabe anlegen",
      "Link kopieren",
      "Beobachten",
      "Stummschalten",
      "Löschen",
    ]);
  });

  it("changes the status and says which one it is", async () => {
    show(bySection());
    await choose("Status");
    expect(offered("menuitemradio")).toEqual([
      "Offen",
      "In Arbeit",
      "Erledigt",
    ]);
    expect(item("Offen", "menuitemradio").getAttribute("aria-checked")).toBe(
      "true",
    );
    await act(async () => {
      fireEvent.click(item("In Arbeit", "menuitemradio"));
    });
    expect(sent(actions.setStatusAction)).toEqual({
      projectId: "p",
      taskId: "a",
      version: "3",
      status: "doing",
    });
  });

  it("changes the deadline on what was seen, keeps its time and takes it back", async () => {
    const deadline = {
      at: "2026-12-24T22:30:15.000Z",
      timeZone: "America/New_York",
    };
    show([group("s1", "Planung", "s1", [task("a", { deadline })])]);
    await choose("Termin ändern");
    const sheet = within(screen.getByRole("dialog"));
    const date = dateInputOf(sheet.getByLabelText("Deadline: Datum"));
    const time = sheet.getByLabelText<HTMLInputElement>(/^Deadline: Uhrzeit/);
    expect([date.value, time.value]).toEqual(["2026-12-24", "17:30"]);
    fireEvent.change(date, { target: { value: "2026-12-30" } });

    // Somebody else was faster: nothing is saved before the person has seen that.
    const other = { "deadline.date": ["2026-12-28"], "deadline.time": [] };
    actions.saveValueAction.mockResolvedValueOnce({
      status: "refused",
      message: "Konflikt",
      current: other,
    });
    const send = () =>
      act(async () => {
        fireEvent.submit(date.closest("form")!);
      });
    await send();
    expect(
      sheet.getByText(/inzwischen geändert \(28\.12\.2026\)/),
    ).toBeTruthy();
    expect(date.value).toBe("2026-12-30");

    actions.saveValueAction.mockResolvedValueOnce({
      status: "saved",
      value: {},
      version: 6,
    });
    await send();
    const { base, ...fields } = sent(actions.saveValueAction);
    expect(fields).toEqual({
      workspaceId: "w",
      projectId: "p",
      taskId: "a",
      control: "deadline",
      "deadline.date": "2026-12-30",
      "deadline.time": "17:30",
      "deadline.zone": "America/New_York",
    });
    expect(JSON.parse(String(base))).toEqual(other);
    expect(screen.queryByRole("dialog")).toBeNull();

    actions.moveDeadlineAction.mockResolvedValueOnce({
      status: "refused",
      message: "Seitdem geändert.",
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    });
    expect(JSON.parse(String(sent(actions.moveDeadlineAction).undo))).toEqual({
      version: 6,
      deadline: { date: "2026-12-28" },
    });
    expect(screen.getByText("Seitdem geändert.")).toBeTruthy();
  });

  it("takes a deadline back to the second", async () => {
    const deadline = {
      at: "2026-12-24T22:30:15.000Z",
      timeZone: "America/New_York",
    };
    show([group("s1", "Planung", "s1", [task("a", { deadline })])]);
    await choose("Termin ändern");
    const date = dateInputOf(screen.getByLabelText("Deadline: Datum"));
    fireEvent.change(date, { target: { value: "" } });
    actions.saveValueAction.mockResolvedValueOnce({
      status: "saved",
      value: {},
      version: 4,
    });
    await act(async () => {
      fireEvent.submit(date.closest("form")!);
    });
    actions.moveDeadlineAction.mockResolvedValueOnce({
      status: "moved",
      message: "Wieder da.",
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    });
    expect(JSON.parse(String(sent(actions.moveDeadlineAction).undo))).toEqual({
      version: 4,
      deadline,
    });
  });

  it("assigns whom the server finds for the task, and says when it is refused", async () => {
    actions.saveValueAction.mockResolvedValue({
      status: "refused",
      message: "Dafür fehlt dir die Berechtigung.",
    });
    show(bySection());
    await choose("Zuständig");
    await screen.findByRole("menuitemradio", { name: "Mara Vogt" });
    // With the initials of the avatar.
    expect(offered("menuitemradio")).toEqual(["Niemand", "MVMara Vogt"]);
    expect(find).toHaveBeenLastCalledWith(
      { kind: "assignees", at: { projectId: "p", taskId: "a" } },
      { text: "", recent: [] },
    );
    await act(async () => {
      fireEvent.click(item("Mara Vogt", "menuitemradio"));
    });
    expect(sent(actions.saveValueAction)).toEqual({
      workspaceId: "w",
      projectId: "p",
      taskId: "a",
      control: "assignee",
      assignee: "me",
      base: '{"assignee":[]}',
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Dafür fehlt dir die Berechtigung.",
    );
  });

  it("moves within the list and leads to other projects", async () => {
    show(bySection());
    await choose("Verschieben");
    expect(offered()).toEqual([
      "Nach oben",
      "Nach unten",
      "An den Anfang",
      "In „Ohne Abschnitt“",
      "In ein anderes Projekt verschieben",
    ]);
    await choose("In „Ohne Abschnitt“");
    expect(sent(actions.arrangeAction)).toMatchObject({
      intent: "move-task",
      taskId: "a",
      version: "7",
      section: "ohne",
    });
    cleanup();
    // Without an order there is only one way to go, which needs no level of its own.
    show([group("alle", "Aufgaben", null, [task("a")])], { group: "keine" });
    await choose("In ein anderes Projekt verschieben");
    expect(screen.getByRole("dialog").textContent).toContain("Neues Projekt");
  });

  it("adds a subtask and keeps its title when that fails", async () => {
    show(bySection());
    await choose("Unteraufgabe anlegen");
    const title = screen.getByLabelText<HTMLInputElement>("Titel");
    fireEvent.change(title, { target: { value: "Teil" } });
    const send = () =>
      act(async () => {
        fireEvent.submit(title.closest("form")!);
      });
    actions.addSubtaskAction.mockRejectedValueOnce(new Error("offline"));
    await send();
    expect(screen.getByRole("alert").textContent).toContain("Keine Antwort");
    expect(title.value).toBe("Teil");
    actions.addSubtaskAction.mockResolvedValue({
      status: "added",
      taskId: "t",
      title: "Teil",
    });
    await send();
    expect(sent(actions.addSubtaskAction)).toEqual({
      workspaceId: "w",
      projectId: "p",
      taskId: "a",
      title: "Teil",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("„Teil“ angelegt.")).toBeTruthy();
  });

  it("deletes after asking, stays in the view and can take it back", async () => {
    actions.deleteTaskAction.mockResolvedValue({
      status: "deleted",
      version: 4,
    });
    actions.restoreTaskAction.mockResolvedValue({
      status: "restored",
      title: "Titel a",
    });
    show(bySection());
    await choose("Löschen");
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Löschen",
        }),
      );
    });
    expect(actions.deleteTaskAction).toHaveBeenCalledWith(
      { workspaceId: "w", projectId: "p", taskId: "a" },
      3,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByText("„Titel a“ gelöscht.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    });
    expect(sent(actions.restoreTaskAction)).toEqual({
      projectId: "p",
      taskId: "a",
      version: "4",
    });
    expect(screen.getByText("„Titel a“ ist wiederhergestellt.")).toBeTruthy();
  });
});

describe("a task swiped with a finger", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(width < 48rem)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  const swipe = async (id: string, by: number) => {
    const link = screen.getByRole("link", { name: `Titel ${id}` });
    const touches = (clientX: number) => ({
      touches: [{ clientX, clientY: 0 }],
    });
    fireEvent.touchStart(link, touches(150));
    fireEvent.touchMove(link, touches(150 + by));
    const word = document.querySelector("[data-swipe-layer]")?.textContent;
    await act(async () => {
      fireEvent.touchEnd(link, { touches: [] });
    });
    return word;
  };

  it("is checked off, which can be taken back", async () => {
    actions.setStatusAction.mockResolvedValue({
      ok: true,
      message: "Status geändert.",
      taskId: "a",
      status: "done",
      version: 4,
    });
    show([group("s1", "Planung", "s1", [task("a", { status: "doing" })])]);
    expect(await swipe("a", 100)).toBe("Erledigt");
    expect(sent(actions.setStatusAction)).toEqual({
      projectId: "p",
      taskId: "a",
      version: "3",
      status: "done",
    });
    expect(screen.getByText("„Titel a“ ist erledigt.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    });
    expect(sent(actions.setStatusAction)).toEqual({
      projectId: "p",
      taskId: "a",
      version: "4",
      status: "doing",
    });
    expect(
      screen.getByText("„Titel a“ hat wieder den Status von vorher."),
    ).toBeTruthy();
  });

  it("says why it is refused and offers nothing to take back", async () => {
    actions.setStatusAction.mockResolvedValue({
      ok: false,
      message: "Es fehlt etwas.",
      taskId: "a",
      status: "done",
    });
    show(bySection());
    await swipe("a", 100);
    expect(screen.getByText("Es fehlt etwas.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
  });

  it("is opened again, and offers a reader nothing", async () => {
    const done = task("a", { status: "done", statusCategory: "done" });
    show([group("s1", "Planung", "s1", [done])]);
    expect(await swipe("a", 20)).toBe("Wieder offen");
    expect(actions.setStatusAction).not.toHaveBeenCalled();
    cleanup();
    show(bySection(), { canEdit: false });
    expect(await swipe("a", 100)).toBeUndefined();
    expect(await swipe("a", -100)).toBeUndefined();
  });
});
