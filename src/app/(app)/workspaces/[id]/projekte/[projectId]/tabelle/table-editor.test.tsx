// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { finderOf, WithPeople } from "@/app/_ui/people-test";
import { dropUnsent } from "@/app/_ui/use-save";
import type { FieldType, FieldValue } from "@/lib/fields/value";
import type { ValueAnswer } from "../aufgaben/actions";
import type { QuickAddOptions, Values } from "../aufgaben/values";
import {
  DEFAULT_VIEW,
  defaultView,
  type ViewSource,
} from "../aufgaben/view-options";
import type { TableTask } from "./cells";
import { TaskTable } from "./table";
import { saveMark } from "@/app/_ui/test-save-mark";

const server = vi.hoisted(() => ({
  save: vi.fn(),
  add: vi.fn(),
  other: vi.fn(),
}));
vi.mock("../aufgaben/actions", () => ({
  saveValueAction: server.save,
  quickAddAction: server.add,
  setStatusAction: server.other,
  completeAction: server.other,
}));
vi.mock("../aufgaben/arrange-actions", () => ({ arrangeAction: vi.fn() }));
vi.mock("../aufgaben/subtask-actions", () => ({ addSubtaskAction: vi.fn() }));
vi.mock("../einstellungen/papierkorb/actions", () => ({
  deleteTaskAction: vi.fn(),
  restoreTaskAction: vi.fn(),
  previewDeletionAction: vi.fn(),
}));
vi.mock("../aufgaben/project-move-actions", () => ({
  moveToProjectAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
afterEach(() => {
  cleanup();
  dropUnsent();
  server.save.mockReset();
  server.add.mockReset();
});

const TYPES: FieldType[] = [
  "text",
  "number",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "person",
];
const entry = (id: string, name: string, category = "open") =>
  ({ id, name, category, active: true }) as never;
const source = {
  me: "me",
  statuses: [entry("open", "Offen"), entry("done", "Fertig", "done")],
  types: [entry("bug", "Fehler")],
  labels: [entry("red", "Rot"), entry("blue", "Blau")],
  sections: [],
  peopleScope: { kind: "search_filter" },
  people: [
    { id: "me", name: "Anna" },
    { id: "former", name: "Früher" },
  ],
  fields: [
    ...TYPES.map((type) => ({
      fieldId: type,
      name: `F-${type}`,
      description: "",
      type,
      archived: false,
      options: ["a", "b"].map((id) => entry(id, id.toUpperCase())),
    })),
    {
      fieldId: "old",
      name: "Alt",
      description: "",
      type: "text" as const,
      archived: true,
      options: [],
    },
  ],
} as ViewSource;

const taskOf = (id: string, more: Partial<TableTask> = {}) =>
  ({
    id,
    title: `Titel ${id}`,
    status: "open",
    statusCategory: "open",
    version: 1,
    priority: "none",
    labels: [],
    assignee: null,
    planned: null,
    deadline: null,
    type: null,
    customFields: {},
    ...more,
  }) as TableTask;

const find = finderOf([
  { id: "me", name: "Anna" },
  { id: "bela", name: "Bela" },
]);
const table = (
  groups: Record<string, TableTask[]>,
  fields: string[] | null = null,
  canEdit = true,
  quickAdd: QuickAddOptions | null = null,
) => (
  <WithPeople find={find}>
    <TaskTable
      place={{
        workspaceId: "w",
        path: "/workspaces/w/projekte/p",
        projectId: "p",
        projects: {
          p: { canEdit, members: [] },
        },
        moveProjects: [],
      }}
      source={source}
      options={{ ...DEFAULT_VIEW, group: "status", fields }}
      more={[]}
      quickAdd={quickAdd}
      groups={Object.entries(groups).map(([key, tasks]) => ({
        key,
        name: key,
        value: key,
        filter: {},
        count: tasks.length,
        more: false,
        tasks,
      }))}
    />
  </WithPeople>
);
const cell = (id: string) =>
  document.querySelector<HTMLElement>(`[data-cell="${id}"]`)!;
/** The input of the open cell, which is no menu. */
const editor = () => document.querySelector<HTMLElement>('[popover="manual"]')!;
const input = () =>
  editor().querySelector<HTMLInputElement>("input, textarea")!;
/** The code of a list is loaded the first time one opens. */
async function choose(label: string, name: string) {
  const list = await screen.findByRole("listbox", {
    name: label,
    hidden: true,
  });
  await act(async () => {});
  const entry = await waitFor(() => {
    const found = within(list)
      .getAllByRole("option", { hidden: true })
      .find(({ textContent }) => textContent === name);
    expect(found).toBeDefined();
    return found!;
  });
  fireEvent.click(entry);
}
const type = (value: string) => {
  fireEvent.keyDown(input(), { key: "x" });
  fireEvent.change(input(), { target: { value } });
};
/** As the browser does it: the focus moves on, and closing waits for that. */
async function leaveWith(key: { key: string; shiftKey?: boolean }) {
  const field = document.activeElement as HTMLElement;
  fireEvent.keyDown(field, key);
  await act(async () => {
    field.blur();
    await new Promise((resolve) => setTimeout(resolve));
  });
}
const sent = () => {
  const form = server.save.mock.lastCall![1] as FormData;
  const control = String(form.get("control"));
  return {
    control,
    base: JSON.parse(String(form.get("base"))),
    values: form.getAll(control),
  };
};
const saved = (value: Values, version = 2): ValueAnswer => ({
  status: "saved",
  value,
  version,
});
const enter = () => fireEvent.keyDown(input(), { key: "Enter" });

describe("a cell", () => {
  it("shows what the answer says about the effect of the change", async () => {
    render(table({ a: [taskOf("t", { labels: [] })] }, ["status"]));
    fireEvent.click(cell("t:status"));
    server.save.mockResolvedValueOnce({
      ...saved({ status: ["done"] }),
      notice: "1 Unteraufgabe ist noch offen, ihr Status bleibt.",
    });
    await choose("Status von „Titel t“", "Fertig");
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "1 Unteraufgabe ist noch offen, ihr Status bleibt.",
      ),
    );
  });

  const entered: [FieldType, FieldValue, string, string][] = [
    ["text", "alt", "alt", "neu"],
    ["number", 5, "5", "0"],
    ["date", "2027-01-02", "02.01.2027", "2027-03-04"],
  ];
  it.each(entered)(
    "changes and empties a field of type %s on Enter",
    async (kind, value, text, next) => {
      const name = `field.${kind}`;
      const id = `t:feld.${kind}`;
      render(
        table({ a: [taskOf("t", { customFields: { [kind]: value } })] }, [
          `feld.${kind}`,
        ]),
      );
      expect(cell(id).textContent).toBe(text);
      fireEvent.click(cell(id));
      expect(input().value).toBe(String(value));
      expect(document.activeElement).toBe(
        within(editor()).queryByRole("combobox") ?? input(),
      );
      expect(within(editor()).queryByRole("button")).toBeNull();
      type(next);
      expect(server.save).not.toHaveBeenCalled();
      server.save.mockResolvedValueOnce(saved({ [name]: [next] }));
      enter();
      expect(sent()).toMatchObject({ control: name, values: [next] });
      expect(sent().base).toEqual({ [name]: [String(value)] });
      // Closed at once, the cell shows how it goes.
      expect(editor()).toBeNull();
      expect(document.activeElement).toBe(cell(id));
      await waitFor(() => expect(saveMark("confirmed", cell(id))).toBeTruthy());

      fireEvent.click(cell(id));
      type("");
      server.save.mockResolvedValueOnce(saved({ [name]: [] }, 3));
      enter();
      expect(sent()).toMatchObject({ values: [], base: { [name]: [next] } });
      await waitFor(() => expect(cell(id).textContent).toContain("–Ohne Wert"));
    },
  );

  it("saves a picked date at once, a typed one only on leaving", async () => {
    render(table({ a: [taskOf("t")] }, ["feld.date", "deadline"]));
    fireEvent.click(cell("t:deadline"));
    fireEvent.pointerDown(input());
    server.save.mockResolvedValue(
      saved({
        "deadline.date": ["2027-03-04"],
        "deadline.time": [],
        "deadline.zone": ["Europe/Berlin"],
      }),
    );
    fireEvent.change(input(), { target: { value: "2027-03-04" } });
    const form = server.save.mock.lastCall![1] as FormData;
    expect(form.get("deadline.date")).toBe("2027-03-04");
    await act(async () => {});
    // Still open for a time.
    expect(editor()).toBeTruthy();
    await leaveWith({ key: "Tab" });
    expect(server.save).toHaveBeenCalledTimes(1);
    expect(cell("t:deadline").textContent).toContain("04.03.2027");

    fireEvent.click(cell("t:feld.date"));
    type("0002-03-04");
    expect(server.save).toHaveBeenCalledTimes(1);
    type("2027-03-04");
    await leaveWith({ key: "Tab" });
    expect(server.save).toHaveBeenCalledTimes(2);
    expect(sent().values).toEqual(["2027-03-04"]);
  });

  it("takes a date that is typed in its calendar, and does not empty it for none", async () => {
    const date = taskOf("t", { customFields: { date: "2027-01-02" } });
    render(table({ a: [date] }, ["feld.date"]));
    fireEvent.click(cell("t:feld.date"));
    const trigger = within(editor()).getByRole("combobox");
    expect(document.activeElement).toBe(trigger);
    // Pasted with the pointer, without a key.
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    const field = within(editor()).getByRole("textbox", { hidden: true });
    fireEvent.change(field, { target: { value: "31.2." } });
    await act(async () => {
      field.blur();
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(server.save).not.toHaveBeenCalled();
    expect(editor().textContent).toContain("Das ist kein Datum.");

    server.save.mockResolvedValueOnce(saved({ "field.date": ["2027-03-04"] }));
    fireEvent.change(field, { target: { value: "4.3.2027" } });
    fireEvent.keyDown(field, { key: "Enter" });
    // The first Enter is for the calendar, the next one for the cell.
    expect(server.save).not.toHaveBeenCalled();
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(sent()).toMatchObject({
      values: ["2027-03-04"],
      base: { "field.date": ["2027-01-02"] },
    });
    await act(async () => {});
  });

  it.each([
    ["status", "status", "Status", "Fertig", "done", "Fertig"],
    ["typ", "type", "Typ", "Fehler", "bug", "Fehler"],
    ["zustaendig", "assignee", "Zuständig", "AAnna", "me", "Anna"],
    // Somebody whom nothing on the page has named.
    ["zustaendig", "assignee", "Zuständig", "BBela", "bela", "Bela"],
    ["prioritaet", "priority", "Priorität", "Hoch", "high", "Hoch"],
    ["feld.checkbox", "field.checkbox", "F-checkbox", "Nein", "false", "Nein"],
    [
      "feld.single_select",
      "field.single_select",
      "F-single_select",
      "B",
      "b",
      "B",
    ],
    ["feld.person", "field.person", "F-person", "AAnna", "me", "Anna"],
  ])(
    "changes %s with the choice in its menu",
    async (column, name, label, item, value, text) => {
      render(table({ a: [taskOf("t")] }, [column]));
      const id = `t:${column}`;
      expect(cell(id).getAttribute("aria-haspopup")).toBe("listbox");
      fireEvent.click(cell(id));
      expect(cell(id).getAttribute("aria-expanded")).toBe("true");
      server.save.mockResolvedValueOnce(saved({ [name]: [value] }));
      await choose(`${label} von „Titel t“`, item);
      expect(sent()).toMatchObject({ control: name, values: [value] });
      expect(document.activeElement).toBe(cell(id));
      expect(cell(id).getAttribute("aria-expanded")).toBe("false");
      await waitFor(() => expect(cell(id).textContent).toContain(text));
    },
  );

  it("saves each of several options at once and stays open", async () => {
    render(table({ a: [taskOf("t", { labels: ["red"] })] }, ["etikett"]));
    fireEvent.click(cell("t:etikett"));
    const menu = "Etiketten von „Titel t“";
    server.save.mockResolvedValueOnce(saved({ labels: ["red", "blue"] }));
    await choose(menu, "Blau");
    expect(sent()).toMatchObject({
      control: "labels",
      values: ["red", "blue"],
    });
    await act(async () => {});
    server.save.mockResolvedValueOnce(saved({ labels: ["blue"] }, 3));
    await choose(menu, "Rot");
    expect(sent()).toMatchObject({
      values: ["blue"],
      base: { labels: ["red", "blue"] },
    });
    await waitFor(() =>
      expect(cell("t:etikett").textContent).toContain("Blau"),
    );
  });

  it("is only read when its field is archived, and nothing opens for a reader", () => {
    const task = taskOf("t", { customFields: { old: "Notiz", number: 0 } });
    const fields = ["feld.old", "feld.number"];
    const { rerender } = render(table({ a: [task] }, fields));
    expect(cell("t:feld.old").tagName).toBe("DIV");
    expect(cell("t:feld.old").textContent).toBe("Notiz");
    expect(cell("t:feld.number").tagName).toBe("BUTTON");
    // A project in a personal area only shows the task, which the team has.
    rerender(table({ a: [{ ...task, hiddenFields: ["number"] }] }, fields));
    expect(cell("t:feld.number").tagName).toBe("DIV");
    rerender(table({ a: [task] }, fields, false));
    expect(document.querySelector("tbody button")).toBeNull();
    expect(cell("t:feld.number").textContent).toBe("0");
  });
});

describe("what was entered", () => {
  const open = (tasks = [taskOf("t", { customFields: { number: 5 } })]) => {
    const view = render(table({ a: tasks }, ["feld.number", "feld.text"]));
    fireEvent.click(cell("t:feld.number"));
    type("7");
    return view;
  };

  it("is dropped with Escape, and the focus goes back into the cell", () => {
    open();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(editor()).toBeNull();
    expect(document.activeElement).toBe(cell("t:feld.number"));
    expect(cell("t:feld.number").textContent).toBe("5");
    expect(sessionStorage.length).toBe(0);
    expect(server.save).not.toHaveBeenCalled();
  });

  it("is saved when Tab leaves the input, and the focus goes to the next cell", async () => {
    open();
    server.save.mockResolvedValue(saved({ "field.number": ["7"] }));
    await leaveWith({ key: "Tab" });
    expect(sent().values).toEqual(["7"]);
    expect(editor()).toBeNull();
    expect(document.activeElement).toBe(cell("t:feld.text"));
    fireEvent.click(cell("t:feld.text"));
    await leaveWith({ key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cell("t:feld.number"));
    // Nothing was entered in the other one.
    expect(server.save).toHaveBeenCalledTimes(1);
  });

  it("is saved by a press elsewhere, which keeps the focus", async () => {
    open();
    server.save.mockResolvedValue(saved({ "field.number": ["7"] }));
    fireEvent.pointerDown(cell("t:titel"));
    act(() => cell("t:titel").focus());
    expect(sent().values).toEqual(["7"]);
    // What stands under the pointer moves only after the click.
    expect(editor()).toBeTruthy();
    fireEvent.click(document.body);
    expect(editor()).toBeNull();
    expect(document.activeElement).toBe(cell("t:titel"));
    await act(async () => {});
  });

  it("stays with a message while the browser cannot read it", async () => {
    open();
    input().closest("form")!.checkValidity = () => false;
    enter();
    expect(server.save).not.toHaveBeenCalled();
    expect(
      within(editor()).getByRole("alert", { hidden: true }).textContent,
    ).toContain("unvollständig oder ungültig");
    await leaveWith({ key: "Tab" });
    expect(editor()).toBeTruthy();
    expect(server.save).not.toHaveBeenCalled();
  });

  it("stays above the table when it is refused, and can be sent again or changed", async () => {
    open();
    server.save.mockResolvedValueOnce({
      status: "refused",
      message: "Nicht gültig.",
      entered: {},
    });
    enter();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Nicht gültig.",
    );
    const note = screen.getByRole("form", {
      name: "„F-number“ von „Titel t“",
    });
    expect(cell("t:feld.number").textContent).toContain("7");
    expect(cell("t:feld.number").textContent).toContain("fehlgeschlagen");
    fireEvent.click(within(note).getByText("Eingabe öffnen"));
    expect(input().value).toBe("7");
    // Taking back keeps what was there on opening.
    fireEvent.keyDown(input(), { key: "Escape" });
    fireEvent.click(screen.getByText("Verwerfen"));
    expect(document.activeElement).toBe(cell("t:feld.number"));
    expect(cell("t:feld.number").textContent).toBe("5");
  });

  it("keeps the value seen on opening as its basis and outlives the row", async () => {
    const { rerender } = open();
    const box = input();
    const changed = taskOf("t", { version: 2, customFields: { number: 6 } });
    // Somebody else changes the value, and the task moves on and out of the view.
    rerender(table({ a: [], b: [changed] }, ["feld.number"]));
    expect(input()).toBe(box);
    expect(document.activeElement).toBe(box);
    rerender(table({ a: [] }, ["feld.number"]));
    expect(input()).toBe(box);
    server.save.mockResolvedValueOnce({
      status: "refused",
      message: "Inzwischen geändert.",
      entered: { "field.number": ["7"] },
      current: { "field.number": ["6"] },
    });
    enter();
    expect(sent().base).toEqual({ "field.number": ["5"] });
    // Both values stand to choose from.
    expect(await screen.findByText("Aktueller Stand")).toBeTruthy();
    expect(screen.getByLabelText("Deine Eingabe").textContent).toContain("7");
    server.save.mockResolvedValueOnce(saved({ "field.number": ["7"] }, 3));
    fireEvent.click(screen.getByText("Deine Eingabe übernehmen"));
    expect(sent()).toMatchObject({
      values: ["7"],
      base: { "field.number": ["6"] },
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("shows the untouched value of the moment it was opened", async () => {
    const { rerender } = render(
      table({ a: [taskOf("t", { customFields: { number: 5 } })] }),
    );
    fireEvent.click(cell("t:feld.number"));
    rerender(
      table({
        a: [taskOf("t", { version: 2, customFields: { number: 6 } })],
      }),
    );
    expect(input().value).toBe("5");
    expect(cell("t:feld.number").textContent).toBe("6");
    enter();
    expect(server.save).not.toHaveBeenCalled();
  });
});

describe("the arrow keys", () => {
  const press = (key: string) =>
    fireEvent.keyDown(document.activeElement!, { key });
  const at = () => (document.activeElement as HTMLElement).dataset.cell;

  it("move between the cells across groups, and stay in an open input", async () => {
    const fields = ["feld.old", "prioritaet"];
    const { rerender } = render(
      table({ a: [taskOf("t")], b: [taskOf("u")] }, fields),
    );
    // Tab goes on by itself to whatever can be opened.
    expect(cell("t:prioritaet").tabIndex).toBe(0);
    expect(cell("t:feld.old").tabIndex).toBe(-1);
    cell("t:titel").focus();
    press("ArrowLeft");
    press("ArrowUp");
    expect(at()).toBe("t:titel");
    press("ArrowRight");
    expect(at()).toBe("t:feld.old");
    press("ArrowRight");
    press("ArrowDown");
    expect(at()).toBe("u:prioritaet");

    fireEvent.click(cell("u:prioritaet"));
    const item = await screen.findByRole("option", {
      name: "Keine",
      hidden: true,
    });
    await act(async () => item.focus());
    press("ArrowDown");
    expect(at()).toBeUndefined();
    press("Escape");
    expect(at()).toBe("u:prioritaet");

    // Moved to another group, then gone.
    rerender(table({ a: [taskOf("u"), taskOf("t")], b: [] }, fields));
    expect(at()).toBe("u:prioritaet");
    rerender(table({ a: [taskOf("t")], b: [] }, fields));
    expect(at()).toBe("t:prioritaet");
  });
});

describe("over several projects", () => {
  it("gives each task the project, rights and fields of its own", () => {
    const across: ViewSource = { ...source, acrossProjects: true };
    const of = (id: string, projectId: string) =>
      taskOf(id, { projects: [{ id: projectId, name: `P-${projectId}` }] });
    render(
      <TaskTable
        place={{
          workspaceId: "w",
          path: "/workspaces/w/aufgaben",
          projectId: null,
          projects: {
            a: { canEdit: true, members: [], fieldIds: ["text"] },
            b: { canEdit: false, members: [] },
          },
          moveProjects: [],
        }}
        source={across}
        options={{
          ...defaultView(across),
          fields: ["projekt", "feld.text", "feld.number"],
        }}
        more={[]}
        groups={[
          {
            key: "alle",
            name: "Aufgaben",
            value: null,
            filter: {},
            count: 2,
            more: false,
            tasks: [of("t", "a"), of("u", "b")],
          },
        ]}
      />,
    );
    expect(cell("t:titel").getAttribute("href")).toBe(
      "/workspaces/w/projekte/a/aufgaben/t",
    );
    expect(cell("t:projekt").textContent).toBe("P-a");
    expect(cell("t:projekt").tagName).toBe("DIV");
    expect(cell("t:feld.text").tagName).toBe("BUTTON");
    expect(cell("t:feld.number").tagName).toBe("DIV");
    expect(cell("u:feld.text").tagName).toBe("DIV");
  });

  it("keeps the rows of one task under two projects apart", async () => {
    const across: ViewSource = { ...source, acrossProjects: true };
    const projects = ["a", "b"].map((id) => ({ id, name: `P-${id}` }));
    const task = taskOf("t", { projects, customFields: { number: 5 } });
    render(
      <TaskTable
        place={{
          workspaceId: "w",
          path: "/workspaces/w/aufgaben",
          projectId: null,
          projects: { a: { canEdit: true, members: [] } },
          moveProjects: projects.map((one) => ({ ...one, archived: false })),
        }}
        source={across}
        options={{
          ...defaultView(across),
          group: "projekt",
          fields: ["feld.number"],
        }}
        more={[]}
        groups={projects.map(({ id, name }) => ({
          key: id,
          name,
          value: id,
          filter: {},
          count: 1,
          more: false,
          tasks: [task],
        }))}
      />,
    );
    const ids = [...document.querySelectorAll<HTMLElement>("[data-cell]")].map(
      ({ dataset }) => dataset.cell,
    );
    expect(new Set(ids).size).toBe(4);
    // Each is dragged on its own, and only leaves the project it stands under.
    const dragged = document.querySelectorAll<HTMLElement>("[data-drag-item]");
    expect([...dragged].map(({ dataset }) => dataset.dragItem)).toEqual([
      "a:t",
      "b:t",
    ]);
    cell("b:t:titel").focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(cell("b:t:feld.number"));
    server.save.mockResolvedValue({
      status: "refused",
      message: "Nicht gültig.",
      entered: {},
    });
    for (const row of ["a:t", "b:t"]) {
      fireEvent.click(cell(`${row}:feld.number`));
      type("7");
      enter();
      expect(document.activeElement).toBe(cell(`${row}:feld.number`));
      await screen.findByText("Eingabe öffnen");
    }
    // One value, one message.
    expect(screen.getAllByText("Eingabe öffnen")).toHaveLength(1);
    fireEvent.click(screen.getByText("Verwerfen"));
    expect(document.activeElement).toBe(cell("b:t:feld.number"));
  });
});

describe("the rows", () => {
  it("say below the name what a phone has no columns for", () => {
    render(
      table(
        {
          a: [
            taskOf("t", {
              assignee: "me",
              priority: "high",
              deadline: { date: "2020-01-02" },
              customFields: { number: 0, text: null },
            }),
          ],
        },
        ["status", "zustaendig", "typ", "deadline", "feld.number", "feld.text"],
      ),
    );
    expect(cell("t:titel").textContent).toBe(
      "Titel tOffen Anna, 2. Jan. 2020 überfällig, F-number: 0",
    );
    expect(cell("t:deadline").textContent).toBe("02.01.2020, überfällig");
  });

  it("have a menu for who may edit, and groups say how much is in them", () => {
    const { rerender } = render(table({ a: [taskOf("t")] }, ["typ"]));
    expect(
      screen.getByRole("button", { name: "Aktionen für Titel t" }),
    ).toBeTruthy();
    expect(screen.getByRole("rowheader", { name: "a 1" })).toBeTruthy();
    // Without its column the status is said beside its sign.
    expect(screen.getByText("Status: Offen")).toBeTruthy();
    rerender(table({ a: [taskOf("t")] }, ["typ"], false));
    expect(
      screen.queryByRole("button", { name: "Aktionen für Titel t" }),
    ).toBeNull();
  });

  it("take a new task at the end of a group, which stays without fitting", async () => {
    const quickAdd = { priorities: [], required: [] };
    const show = (tasks: TableTask[]) =>
      table({ open: tasks }, ["typ"], true, quickAdd);
    const { rerender } = render(show([taskOf("t")]));
    fireEvent.click(
      screen.getByRole("link", { name: "Aufgabe hinzufügen: open" }),
    );
    const field = screen.getByRole("textbox", {
      name: "Name der neuen Aufgabe in „open“",
    });
    expect(field.closest("tr")!.previousElementSibling).toBe(
      cell("t:titel").closest("tr"),
    );
    server.add.mockResolvedValueOnce({
      tone: "info",
      message: "Angelegt.",
      taskId: "n",
    });
    fireEvent.change(field, { target: { value: "Neu" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(
      (await screen.findByRole("link", { name: "Neu" })).getAttribute("href"),
    ).toBe("/workspaces/w/projekte/p/aufgaben/n");
    const form = server.add.mock.lastCall![1] as FormData;
    expect(form.get("status")).toBe("open");
    // Once the view shows it by itself, it is there once.
    rerender(show([taskOf("t"), taskOf("n", { title: "Neu" })]));
    expect(screen.getAllByRole("link", { name: "Neu" })).toHaveLength(1);
  });
});
