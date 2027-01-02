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
import { offerUndo } from "@/app/_ui/undo";
import type { ListGroup, ListTask } from "../aufgaben/list-data";
import type { TaskPlace } from "../aufgaben/place";
import {
  DEFAULT_VIEW,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";
import { Board } from "./board";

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
}));
vi.mock("../aufgaben/actions", () => actions);
vi.mock("../aufgaben/arrange-actions", () => actions);
vi.mock("../aufgaben/subtask-actions", () => actions);
vi.mock("../aufgaben/project-move-actions", () => ({
  moveToProjectAction: vi.fn(),
}));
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
      members: [
        { id: "me", name: "Mara Vogt", assignable: true },
        { id: "guest", name: "Gast", assignable: false },
      ],
    },
  },
  moveProjects: canEdit
    ? [
        { id: "p", name: "Hier", archived: false },
        { id: "q", name: "Dort", archived: false },
      ]
    : [],
});
const show = (
  groups: ListGroup[],
  {
    canEdit = true,
    source: of = source,
    ...options
  }: Partial<ViewOptions> & { canEdit?: boolean; source?: ViewSource } = {},
) =>
  render(
    <Board
      place={place(canEdit)}
      groups={groups}
      source={of}
      options={{ ...DEFAULT_VIEW, ...options }}
      more={[]}
      quickAdd={canEdit ? { required: [], priorities: [] } : null}
      sections={[{ id: "s1", name: "Planung", version: 1 }]}
    />,
  );
/** Carries the card onto the heading of the column, as the mouse does. */
async function dropOn(title: string, lane: string) {
  const card = screen
    .getByRole("link", { name: new RegExp(`^Titel ${title}`) })
    .closest("li")!;
  const column = document.getElementById(`spalte-${lane}`)!;
  const list = column.querySelector<HTMLElement>("[data-drag-list]")!;
  // Only the column lies below the pointer.
  const box = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      const size = this === list || this.contains(list) ? 100 : 0;
      return new DOMRect(0, 0, size, size);
    });
  const at = (clientX: number) => ({ pointerId: 1, clientX, clientY: 50 });
  await act(async () => {
    fireEvent.pointerDown(card, { ...at(10), button: 0 });
    fireEvent.pointerMove(window, at(50));
    fireEvent.pointerUp(window, at(50));
  });
  box.mockRestore();
}
const byStatus = () => [
  group("open", "Offen", "open", [task("a")]),
  group("doing", "In Arbeit", "doing", []),
];

describe("a card of the board", () => {
  it("has one menu and is dragged as a whole, for whoever may edit", () => {
    show(byStatus());
    const card = screen.getByRole("link", { name: "Titel a" }).closest("li")!;
    expect(
      within(card)
        .getAllByRole("button")
        .filter((button) => button.hasAttribute("popovertarget")),
    ).toHaveLength(1);
    expect(
      within(card).getByRole("button", { name: "Aktionen für Titel a" }),
    ).toBeTruthy();
    expect(card.dataset.dragCard).toBeDefined();
    expect(card.querySelector("[data-drag-handle]")).toBeNull();
  });

  it("is only a link for a reader", () => {
    show(byStatus(), { canEdit: false });
    expect(screen.getByRole("link", { name: "Titel a" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Aktionen für/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /hinzufügen/ })).toBeNull();
    expect(document.querySelector("[data-drag-item]")).toBeNull();
    expect(document.querySelector("[data-drag-card]")).toBeNull();
  });
});

describe("a new task on the board", () => {
  it("is a card at the end of its column, with the values of the column", async () => {
    actions.quickAddAction.mockResolvedValue({
      tone: "info",
      message: "Angelegt.",
      taskId: "n",
      attempt: 1,
    });
    show(byStatus());
    fireEvent.click(
      screen.getByRole("link", { name: "Aufgabe hinzufügen: In Arbeit" }),
    );
    const name = screen.getByRole("textbox", {
      name: "Name der neuen Aufgabe in „In Arbeit“",
    });
    expect(name.closest("section")!.id).toBe("spalte-doing");
    fireEvent.change(name, { target: { value: "Neu" } });
    await act(async () => {
      fireEvent.keyDown(name, { key: "Enter" });
    });
    expect(
      Object.fromEntries(
        actions.quickAddAction.mock.calls.at(-1)![1] as FormData,
      ),
    ).toMatchObject({
      title: "Neu",
      status: "doing",
    });
    expect(
      screen.getByRole("link", { name: "Neu" }).closest("section")!.id,
    ).toBe("spalte-doing");
  });

  it("is not offered by a column that takes none", () => {
    show(byStatus());
    expect(
      screen.queryByRole("link", { name: "Aufgabe hinzufügen: Erledigt" }),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "Einblenden: Erledigt" }),
    ).toBeTruthy();
  });
});

describe("a board with tasks of another list", () => {
  const listed = (listId: string, id: string, name: string, more = {}) => ({
    ...{ ...entry, id, name, listId, category: "open" },
    ...more,
  });
  const mixed = {
    ...source,
    statuses: [
      listed("m", "open", "Offen"),
      listed("m", "doing", "In Arbeit"),
      listed("s", "lead", "Lead"),
      listed("s", "busy", "In Arbeit"),
      listed("s", "gone", "Alt", { active: false }),
    ],
    lists: { status: "m" },
    listsElsewhere: ["s"],
  } as unknown as ViewSource;
  const showMixed = () =>
    show(
      [
        group("open", "Offen", "open", [
          task("a"),
          task("lead", { status: "lead" }),
        ]),
        group("doing", "In Arbeit", "doing", [
          task("busy", { status: "busy" }),
          task("gone", { status: "gone" }),
        ]),
      ],
      { source: mixed },
    );
  const cardOf = (id: string) =>
    screen
      .getByRole("link", { name: new RegExp(`^Titel ${id}`) })
      .closest("li")!;

  it("says the status of a task that the column does not say", () => {
    showMixed();
    const said = (id: string) =>
      cardOf(id).querySelector("[data-category]")?.parentElement?.textContent;
    expect(["a", "lead", "busy", "gone"].map(said)).toEqual([
      undefined,
      "Lead",
      undefined,
      "Alt",
    ]);
  });

  it("sets the status of its own list on a drop, and nothing in its own column", async () => {
    showMixed();
    await dropOn("lead", "open");
    expect(actions.setStatusAction).not.toHaveBeenCalled();
    await dropOn("lead", "doing");
    const sent = () =>
      Object.fromEntries(
        actions.setStatusAction.mock.calls.at(-1)![1] as FormData,
      );
    expect(sent()).toMatchObject({ taskId: "lead", status: "busy" });
    await dropOn("busy", "open");
    expect(sent()).toMatchObject({ taskId: "busy", status: "lead" });
    await dropOn("a", "doing");
    expect(sent()).toMatchObject({ taskId: "a", status: "doing" });
  });

  it("offers the statuses of the list in the menu, also beside a deactivated one", () => {
    showMixed();
    fireEvent.click(
      within(cardOf("gone")).getByRole("button", {
        name: "Aktionen für Titel gone",
      }),
    );
    fireEvent.click(
      within(cardOf("gone")).getByRole("menuitem", {
        name: "Status",
        hidden: true,
      }),
    );
    expect(
      within(cardOf("gone"))
        .getAllByRole("menuitemradio", { hidden: true })
        .map((item) => item.textContent),
    ).toEqual(["Lead", "In Arbeit"]);
  });
});
