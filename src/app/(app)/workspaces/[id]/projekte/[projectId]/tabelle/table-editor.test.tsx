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
import { dropUnsent } from "@/app/_ui/use-save";
import type { FieldType, FieldValue } from "@/lib/fields/value";
import type { ValueAnswer } from "../aufgaben/actions";
import type { Values } from "../aufgaben/values";
import {
  DEFAULT_VIEW,
  defaultView,
  type ViewSource,
} from "../aufgaben/view-options";
import type { TableTask } from "./cells";
import { TaskTable } from "./table";

const server = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../aufgaben/actions", () => ({ saveValueAction: server.save }));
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
  people: [
    { id: "me", name: "Anna" },
    { id: "former", name: "Früher" },
  ],
  fields: [
    ...TYPES.map((type) => ({
      fieldId: type,
      name: `F-${type}`,
      type,
      archived: false,
      options: ["a", "b"].map((id) => entry(id, id.toUpperCase())),
    })),
    {
      fieldId: "old",
      name: "Alt",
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

const table = (
  groups: Record<string, TableTask[]>,
  fields: string[] | null = null,
  canEdit = true,
) => (
  <TaskTable
    place={{
      workspaceId: "w",
      path: "/workspaces/w/projekte/p",
      projectId: "p",
      projects: {
        p: {
          canEdit,
          members: [{ id: "me", name: "Anna", assignable: true }],
        },
      },
      moveProjects: [],
    }}
    source={source}
    options={{ ...DEFAULT_VIEW, group: "status", fields }}
    more={[]}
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
);
const cell = (id: string) =>
  document.querySelector<HTMLElement>(`[data-cell="${id}"]`)!;
const editor = () => screen.getByRole("dialog", { hidden: true });
const input = () =>
  editor().querySelector<HTMLInputElement>("input, select, textarea")!;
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
const submit = () => fireEvent.submit(editor().querySelector("form")!);

describe("a cell", () => {
  it("shows what the answer says about the effect of the change", async () => {
    render(table({ a: [taskOf("t", { labels: [] })] }, ["status"]));
    fireEvent.click(cell("t:status"));
    fireEvent.pointerDown(input());
    server.save.mockResolvedValueOnce({
      ...saved({ status: ["done"] }),
      notice: "1 Unteraufgabe ist noch offen, ihr Status bleibt.",
    });
    fireEvent.change(input(), { target: { value: "done" } });
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "1 Unteraufgabe ist noch offen, ihr Status bleibt.",
      ),
    );
  });

  const cases: [FieldType, FieldValue, string, string, string[]][] = [
    ["text", "alt", "alt", "neu", ["neu"]],
    ["number", 5, "5", "0", ["0"]],
    ["date", "2027-01-02", "02.01.2027", "2027-03-04", ["2027-03-04"]],
    ["checkbox", true, "Ja", "false", ["false"]],
    ["single_select", "a", "A", "b", ["b"]],
    ["person", "former", "Früher", "me", ["me"]],
  ];
  it.each(cases)(
    "changes and empties a field of type %s",
    async (type, value, text, next, texts) => {
      const name = `field.${type}`;
      const id = `t:feld.${type}`;
      const before = [String(value)];
      render(
        table({ a: [taskOf("t", { customFields: { [type]: value } })] }, [
          `feld.${type}`,
        ]),
      );
      expect(cell(id).textContent).toBe(text);
      fireEvent.click(cell(id));
      expect(input().value).toBe(before[0]);
      expect(document.activeElement).toBe(input());
      fireEvent.keyDown(input(), { key: "x" });
      fireEvent.change(input(), { target: { value: next } });
      expect(server.save).not.toHaveBeenCalled();
      server.save.mockResolvedValueOnce(saved({ [name]: texts }));
      submit();
      expect(sent()).toMatchObject({ control: name, values: texts });
      expect(sent().base).toEqual({ [name]: before });
      await waitFor(() => expect(document.activeElement).toBe(cell(id)));
      expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
      expect(cell(id).textContent).toContain("Vom Server bestätigt");

      fireEvent.click(cell(id));
      fireEvent.keyDown(input(), { key: "x" });
      fireEvent.change(input(), { target: { value: "" } });
      server.save.mockResolvedValueOnce(saved({ [name]: [] }, 3));
      submit();
      expect(sent()).toMatchObject({ values: [], base: { [name]: texts } });
      await waitFor(() => expect(cell(id).textContent).toContain("–Ohne Wert"));
    },
  );

  it("saves several options only when told to", async () => {
    render(
      table({ a: [taskOf("t", { labels: ["red"], customFields: {} })] }, [
        "etikett",
        "feld.multi_select",
      ]),
    );
    fireEvent.click(cell("t:etikett"));
    fireEvent.pointerDown(input());
    fireEvent.click(within(editor()).getByLabelText("Blau"));
    fireEvent.click(within(editor()).getByLabelText("Rot"));
    fireEvent.click(within(editor()).getByLabelText("Blau"));
    expect(server.save).not.toHaveBeenCalled();
    server.save.mockResolvedValueOnce(saved({ labels: [] }));
    submit();
    expect(sent()).toMatchObject({ control: "labels", values: [] });
    await waitFor(() => expect(document.activeElement).toBe(cell("t:etikett")));
    fireEvent.click(cell("t:feld.multi_select"));
    fireEvent.click(within(editor()).getByLabelText("B"));
    server.save.mockResolvedValueOnce(saved({ "field.multi_select": ["b"] }));
    submit();
    expect(sent().values).toEqual(["b"]);
    await waitFor(() =>
      expect(cell("t:feld.multi_select").textContent).toContain("B"),
    );
  });

  it("saves a choice made with the pointer at once, one made with keys on Enter", async () => {
    render(table({ a: [taskOf("t")] }, ["prioritaet"]));
    fireEvent.click(cell("t:prioritaet"));
    server.save.mockResolvedValue(saved({ priority: ["high"] }));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.change(input(), { target: { value: "high" } });
    expect(server.save).not.toHaveBeenCalled();
    enter();
    expect(sent().values).toEqual(["high"]);
    await waitFor(() =>
      expect(document.activeElement).toBe(cell("t:prioritaet")),
    );
    fireEvent.click(cell("t:prioritaet"));
    fireEvent.pointerDown(input());
    fireEvent.change(input(), { target: { value: "low" } });
    expect(sent()).toMatchObject({
      values: ["low"],
      base: { priority: ["high"] },
    });
    await act(async () => {});
  });

  it.each([
    ["status", "status", "open", "done", "Fertig"],
    ["typ", "type", "", "bug", "Fehler"],
    ["zustaendig", "assignee", "", "me", "Anna"],
  ])("changes %s", async (column, name, before, next, text) => {
    render(table({ a: [taskOf("t")] }, [column]));
    fireEvent.click(cell(`t:${column}`));
    expect(input().value).toBe(before);
    fireEvent.pointerDown(input());
    server.save.mockResolvedValueOnce(saved({ [name]: [next] }));
    fireEvent.change(input(), { target: { value: next } });
    expect(sent()).toMatchObject({ control: name, values: [next] });
    await waitFor(() =>
      expect(cell(`t:${column}`).textContent).toContain(text),
    );
  });

  it("is only read when its field is archived, and nothing opens for a reader", () => {
    const task = taskOf("t", { customFields: { old: "Notiz", number: 0 } });
    const fields = ["feld.old", "feld.number"];
    const { rerender } = render(table({ a: [task] }, fields));
    expect(cell("t:feld.old").tagName).toBe("DIV");
    expect(cell("t:feld.old").textContent).toBe("Notiz");
    expect(cell("t:feld.number").tagName).toBe("BUTTON");
    rerender(table({ a: [task] }, fields, false));
    expect(document.querySelector("tbody button")).toBeNull();
    expect(cell("t:feld.number").textContent).toBe("0");
  });
});

describe("what was entered", () => {
  const open = (tasks = [taskOf("t", { customFields: { number: 5 } })]) => {
    const view = render(table({ a: tasks }, ["feld.number"]));
    fireEvent.click(cell("t:feld.number"));
    fireEvent.change(input(), { target: { value: "7" } });
    return view;
  };

  it("is dropped with Escape, and the focus goes back into the cell", () => {
    open();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(document.activeElement).toBe(cell("t:feld.number"));
    expect(cell("t:feld.number").textContent).toBe("5");
    expect(sessionStorage.length).toBe(0);
  });

  it("stays unsaved when Tab leaves the input, which a click elsewhere does not close early", () => {
    open();
    fireEvent.blur(input(), { relatedTarget: cell("t:titel") });
    expect(editor()).toBeTruthy();
    fireEvent.keyDown(input(), { key: "Tab" });
    fireEvent.blur(input(), { relatedTarget: cell("t:titel") });
    expect(document.activeElement).toBe(cell("t:feld.number"));
    expect(cell("t:feld.number").textContent).toContain("7Lokal gespeichert");
    expect(screen.getByText("Eingabe öffnen")).toBeTruthy();
  });

  it("stays with the message when it is refused, also after closing", async () => {
    open();
    server.save.mockResolvedValueOnce({
      status: "refused",
      message: "Nicht gültig.",
      entered: {},
    });
    submit();
    await waitFor(() =>
      expect(
        within(editor()).getByRole("alert", { hidden: true }),
      ).toBeTruthy(),
    );
    expect(input().value).toBe("7");
    // A click elsewhere.
    fireEvent(
      editor(),
      Object.assign(new Event("toggle"), { newState: "closed" }),
    );
    expect(cell("t:feld.number").textContent).toContain("7");
    expect(cell("t:feld.number").textContent).toContain("fehlgeschlagen");
    expect(screen.getByRole("alert").textContent).toBe(
      "„F-number“ von „Titel t“: Nicht gültig.",
    );
    fireEvent.click(screen.getByText("Eingabe öffnen"));
    expect(input().value).toBe("7");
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
    submit();
    expect(sent().base).toEqual({ "field.number": ["5"] });
    await waitFor(() =>
      expect(within(editor()).getByText("Aktueller Stand")).toBeTruthy(),
    );
    // Escape does not decide.
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(screen.getByRole("alert").textContent).toContain("geändert");
    fireEvent.click(screen.getByText("Eingabe öffnen"));
    server.save.mockResolvedValueOnce(saved({ "field.number": ["7"] }, 3));
    fireEvent.click(within(editor()).getByText("Deine Eingabe übernehmen"));
    expect(sent()).toMatchObject({
      values: ["7"],
      base: { "field.number": ["6"] },
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { hidden: true })).toBeNull(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the untouched value of the moment it was opened", () => {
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
    submit();
    expect(server.save).not.toHaveBeenCalled();
  });
});

describe("the arrow keys", () => {
  const press = (key: string) =>
    fireEvent.keyDown(document.activeElement!, { key });
  const at = () => (document.activeElement as HTMLElement).dataset.cell;

  it("move between the cells across groups, and stay in an open input", () => {
    const fields = ["feld.old", "prioritaet"];
    const { rerender } = render(
      table({ a: [taskOf("t")], b: [taskOf("u")] }, fields),
    );
    expect(document.querySelectorAll('[data-cell][tabindex="0"]')).toHaveLength(
      1,
    );
    cell("t:titel").focus();
    press("ArrowLeft");
    press("ArrowUp");
    expect(at()).toBe("t:titel");
    press("ArrowRight");
    expect(at()).toBe("t:feld.old");
    press("ArrowRight");
    press("ArrowDown");
    expect(at()).toBe("u:prioritaet");
    expect(cell("u:prioritaet").tabIndex).toBe(0);

    fireEvent.click(cell("u:prioritaet"));
    const box = input();
    press("ArrowUp");
    expect(document.activeElement).toBe(box);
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

  it("keeps the rows of one task under two projects apart", () => {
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
    for (const row of ["a:t", "b:t"]) {
      fireEvent.click(cell(`${row}:feld.number`));
      fireEvent.change(input(), { target: { value: "7" } });
      fireEvent.keyDown(input(), { key: "Tab" });
      fireEvent.blur(input(), { relatedTarget: cell("a:t:titel") });
      expect(document.activeElement).toBe(cell(`${row}:feld.number`));
    }
    // One value, one message.
    expect(screen.getAllByText("Eingabe öffnen")).toHaveLength(1);
    fireEvent.click(screen.getByText("Eingabe öffnen"));
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(document.activeElement).toBe(cell("b:t:feld.number"));
  });
});
