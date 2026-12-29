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
import type { ValueAnswer } from "../actions";
import type { Control, Values } from "../values";
import type { EditedTask } from "./edited-task";
import { StatusCheck } from "./status-check";
import { TitleEditor } from "./title-editor";
import { ValueList } from "./value-list";
import { saveMark } from "@/app/_ui/test-save-mark";

const server = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../actions", () => ({ saveValueAction: server.save }));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS;
});

let run = 0;
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  server.save.mockReset();
  run += 1;
});

const status: Control = {
  name: "status",
  label: "Status",
  kind: "choice",
  required: true,
  choices: [
    { id: "open", name: "Offen" },
    { id: "done", name: "Fertig" },
  ],
};
const labels: Control = {
  name: "labels",
  label: "Etiketten",
  kind: "choices",
  choices: [
    { id: "a", name: "Rot" },
    { id: "b", name: "Blau" },
  ],
};
const priority: Control = {
  name: "priority",
  label: "Priorität",
  kind: "choice",
  required: true,
  choices: [
    { id: "none", name: "Keine" },
    { id: "high", name: "Hoch" },
  ],
};
const effort: Control = {
  name: "field.1",
  label: "Aufwand",
  kind: "number",
  field: { id: "1", type: "number" },
};
const title: Control = {
  name: "title",
  label: "Titel",
  kind: "line",
  required: true,
};
const filled: Values = {
  status: ["open"],
  labels: ["a"],
  priority: ["none"],
  "field.1": [],
  title: ["Alter Titel"],
};
// Inputs outlive the components, so every test has a task of its own.
const taskWith = (values: Values = {}, version = 1): EditedTask => ({
  accountId: "account",
  workspaceId: "w",
  projectId: "p",
  taskId: `task-${run}`,
  version,
  values: { ...filled, ...values },
});

const statuses = [
  { id: "open", active: true, category: "open" as const },
  { id: "done", active: true, category: "done" as const, isDefaultDone: true },
];
const note: Control = {
  name: "field.2",
  label: "Notiz",
  kind: "text",
  field: { id: "2", type: "text" },
};
const planned: Control = { name: "planned", label: "Geplant", kind: "moment" };
const type: Control = {
  name: "type",
  label: "Typ",
  kind: "choice",
  choices: [{ id: "bug", name: "Fehler" }],
};
const list = (
  task = taskWith(),
  controls = [status, labels, priority, effort],
) => (
  <ValueList
    task={task}
    controls={controls}
    statuses={statuses}
    timeZones={[]}
  />
);
const saved = (value: Values, version = 2): ValueAnswer => ({
  status: "saved",
  value,
  version,
});
/** Answers one by one, when the test says so. */
function answers() {
  const waiting: ((answer: ValueAnswer) => void)[] = [];
  server.save.mockImplementation(
    () => new Promise((resolve) => waiting.push(resolve)),
  );
  return (call: number, answer: ValueAnswer) =>
    act(async () => waiting[call]!(answer));
}
/** What was sent with the call, without the ids of the task. */
function sent(call = 0) {
  const form = server.save.mock.calls[call]![1] as FormData;
  const { base, ...rest } = Object.fromEntries(
    [...new Set(form.keys())]
      .filter((key) => !/^(workspace|project|task)Id$/.test(key))
      .map((key) => [key, form.getAll(key)]),
  );
  return { ...rest, base: JSON.parse(String(base![0])) };
}
const button = (name: string) => screen.queryByRole("button", { name });
const formOf = (name: string) =>
  document.querySelector<HTMLFormElement>(`[data-control="${name}"]`)!;
/** What opens a value; it holds its name and the value itself. */
const line = (name: string) => formOf(name).querySelector("button")!;
const field = (name: string, at = 0) =>
  formOf(name).querySelectorAll<HTMLInputElement>(
    "input:not([type=hidden]), textarea",
  )[at]!;
/** Whether the input stands in the place of the value. */
const isOpen = (name: string) =>
  field(name).closest('[class*="noscript:grid"], [class*="noscript:block"]') ===
  null;
const enterText = (input: HTMLElement, value: string) =>
  fireEvent.change(input, { target: { value } });
const menu = (name: string) => screen.getByRole("menu", { name, hidden: true });
/** Picks an empty own field below "Feld". */
async function addField(name: string) {
  fireEvent.click(button("Feld")!);
  // Its code is loaded the first time.
  await screen.findByRole(
    "listbox",
    { name: "Feld hinzufügen", hidden: true },
    { timeout: 30_000 },
  );
  await act(async () => {});
  fireEvent.click(screen.getByRole("option", { name, hidden: true }));
}
/** Opens the list of a chosen value; its code is loaded the first time. */
async function open(name: string) {
  fireEvent.click(line(name));
  await waitFor(() => listed().getByRole("listbox", { hidden: true }));
  await act(async () => {});
}
/** The open list; the inputs for without a script have options of their own. */
const listed = () =>
  within(
    document.getElementById(
      document
        .querySelector("[aria-expanded=true][aria-controls]")!
        .getAttribute("aria-controls")!,
    )!,
  );
const option = (name: string) =>
  listed().getByRole("option", { name, hidden: true });
const choose = (name: string) => fireEvent.click(option(name));
const press = (key: string) => {
  fireEvent.keyDown(document.activeElement!, { key });
  fireEvent.keyUp(document.activeElement!, { key });
};
/** As typed: React Aria goes by what the browser says about it before. */
function search(label: string, text: string) {
  const input = screen.getByRole("searchbox", {
    name: `${label} durchsuchen`,
    hidden: true,
  });
  act(() => {
    input.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "insertText" }),
    );
  });
  fireEvent.change(input, { target: { value: text } });
}
const offered = () =>
  listed()
    .getAllByRole("option", { hidden: true })
    .map(({ textContent }) => textContent);
/** Moves the focus out of what is open. */
async function leave() {
  await act(async () => {
    (document.activeElement as HTMLElement).blur();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}
const conflict = (own: Values, current: Values): ValueAnswer => ({
  status: "refused",
  message: "inzwischen geändert",
  entered: own,
  current,
});
const side = async (name: string) =>
  within(await screen.findByRole("region", { name }));

describe("a value that is chosen", () => {
  it("is sent at once, only this one and with what it replaces", async () => {
    const answer = answers();
    render(list());
    expect(line("status").textContent).toBe("Status Offen");
    await open("status");
    choose("Fertig");
    expect(saveMark("saving")).toBeTruthy();
    expect(line("status").textContent).toBe("Status Fertig");
    expect(document.activeElement).toBe(line("status"));
    await answer(0, saved({ status: ["done"] }));
    expect(saveMark("confirmed")).toBeTruthy();
    expect(server.save).toHaveBeenCalledOnce();
    expect(sent()).toEqual({
      control: ["status"],
      status: ["done"],
      base: { status: ["open"] },
    });
    // The page still has the old version, the line already the new value.
    expect(line("status").textContent).toBe("Status Fertig");
  });

  it("is not sent by the arrow keys, nor when it stays the same", async () => {
    render(list());
    await open("status");
    press("ArrowDown");
    expect(document.activeElement!.textContent).toBe("Fertig");
    press("ArrowUp");
    fireEvent.click(document.activeElement!);
    expect(server.save).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it("shows a status in the list as it looks once chosen", async () => {
    render(list());
    await open("status");
    expect(option("Fertig").querySelector("[data-mark=done]")).not.toBeNull();
    expect(listed().queryByRole("searchbox", { hidden: true })).toBeNull();
  });

  it("bases quick changes of several on each other", async () => {
    const answer = answers();
    render(list());
    await open("labels");
    choose("Blau");
    choose("Rot");
    expect(server.save).toHaveBeenCalledOnce();
    await answer(0, saved({ labels: ["a", "b"] }));
    expect(server.save).toHaveBeenCalledTimes(2);
    expect(sent(1)).toEqual({
      control: ["labels"],
      labels: ["b"],
      base: { labels: ["a", "b"] },
    });
    await answer(1, saved({ labels: ["b"] }, 3));
    expect(saveMark("confirmed")).toBeTruthy();
    expect(line("labels").textContent).toBe("Etiketten Blau");
  });

  it("finds people on the server and shows the name of a new one at once", async () => {
    const answer = answers();
    render(
      <WithPeople find={finderOf([{ id: "r", name: "René" }])}>
        {list(taskWith({ assignee: ["gone"] }), [
          {
            name: "assignee",
            label: "Zuständig",
            kind: "choice",
            // All that the page knows of people.
            choices: [{ id: "gone", name: "Cy" }],
            people: { kind: "assignees", at: { projectId: "p", taskId: "t" } },
          },
        ])}
      </WithPeople>,
    );
    expect(line("assignee").textContent).toContain("Cy");
    await open("assignee");
    // Whoever is chosen stays, also when no search finds them any more.
    expect(offered()).toEqual(["Leer", "CCy", "RRené"]);
    search("Zuständig", "rene");
    press("Enter");
    await waitFor(() => expect(line("assignee").textContent).toContain("René"));
    expect(sent()).toMatchObject({ assignee: ["r"] });
    // Somebody else was faster, and the page does not know that person.
    await answer(0, {
      ...conflict({ assignee: ["r"] }, { assignee: ["b"] }),
      people: [{ id: "b", name: "Bela" }],
    } as ValueAnswer);
    expect((await side("Aktueller Stand")).getByText("Bela")).toBeTruthy();
  });

  it("keeps the value seen on opening the list as its basis", async () => {
    const { rerender } = render(list());
    await open("labels");
    rerender(list(taskWith({ labels: ["b"] }, 2)));
    server.save.mockResolvedValueOnce(
      conflict({ labels: ["a", "b"] }, { labels: ["b"] }),
    );
    choose("Blau");
    expect(sent()).toMatchObject({
      labels: ["a", "b"],
      base: { labels: ["a"] },
    });
    press("Escape");
    expect((await side("Aktueller Stand")).getByText("Blau")).toBeTruthy();
    expect((await side("Deine Eingabe")).getByText("Rot, Blau")).toBeTruthy();
    fireEvent.click(button("Aktuellen Stand behalten")!);
    expect(line("labels").textContent).toBe("Etiketten Blau");
    expect(document.activeElement).toBe(line("labels"));
    expect(server.save).toHaveBeenCalledOnce();
  });

  it("can be emptied where it may be, and then keeps its place", async () => {
    server.save.mockResolvedValue(saved({ type: [] }));
    const { rerender } = render(
      list(taskWith({ type: ["bug"] }), [status, type]),
    );
    await open("status");
    expect(listed().queryByRole("option", { name: "Leer" })).toBeNull();
    press("Escape");
    await open("type");
    choose("Leer");
    expect(sent()).toEqual({ control: ["type"], base: { type: ["bug"] } });
    await waitFor(() => saveMark("confirmed"));
    rerender(list(taskWith({ type: [] }, 2), [status, type]));
    expect(formOf("type").className).not.toContain("hidden");
    expect(line("type").textContent).toBe("Typ Leer");
  });

  it("shares its state with the checkbox above", async () => {
    const task = taskWith();
    server.save.mockResolvedValue(saved({ status: ["done"] }));
    render(
      <>
        <StatusCheck
          task={task}
          control={status}
          title="Titel"
          statuses={statuses}
        />
        {list(task)}
      </>,
    );
    const check = screen.getByRole("checkbox", { name: "Erledigt: Titel" });
    fireEvent.click(check);
    expect(check.getAttribute("aria-checked")).toBe("true");
    expect(line("status").textContent).toBe("Status Fertig");
    await waitFor(() => saveMark("confirmed"));
    expect(sent()).toMatchObject({
      status: ["done"],
      base: { status: ["open"] },
    });
  });
});

describe("a value that is entered", () => {
  const five = () => taskWith({ "field.1": ["5"] });
  const change = (value: string) => {
    fireEvent.click(line("field.1"));
    enterText(field("field.1"), value);
  };

  it("is saved with Enter, and the focus goes back", async () => {
    server.save.mockResolvedValue(saved({ "field.1": ["8"] }));
    render(list(five()));
    change("8");
    expect(isOpen("field.1")).toBe(true);
    expect(document.activeElement).toBe(field("field.1"));
    expect(server.save).not.toHaveBeenCalled();
    fireEvent.submit(formOf("field.1"));
    expect(isOpen("field.1")).toBe(false);
    expect(document.activeElement).toBe(line("field.1"));
    await waitFor(() => saveMark("confirmed"));
    expect(server.save).toHaveBeenCalledOnce();
    expect(sent()).toEqual({
      control: ["field.1"],
      "field.1": ["8"],
      base: { "field.1": ["5"] },
    });
  });

  it("is saved on leaving, which does not take the focus back", async () => {
    server.save.mockResolvedValue(saved({ "field.1": ["8"] }));
    render(list(five()));
    change("8");
    await leave();
    expect(server.save).toHaveBeenCalledOnce();
    expect(isOpen("field.1")).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it("is not sent when nothing changed", async () => {
    render(list(five()));
    fireEvent.click(line("field.1"));
    await leave();
    expect(isOpen("field.1")).toBe(false);
    change("8");
    enterText(field("field.1"), "5");
    fireEvent.submit(formOf("field.1"));
    expect(isOpen("field.1")).toBe(false);
    expect(server.save).not.toHaveBeenCalled();
  });

  it("stays in its place until a press elsewhere has found its target", async () => {
    server.save.mockResolvedValue(saved({ "field.1": ["8"] }));
    render(list(five()));
    change("8");
    fireEvent.pointerDown(line("status"));
    await leave();
    expect(server.save).toHaveBeenCalledOnce();
    expect(isOpen("field.1")).toBe(true);
    fireEvent.pointerUp(line("status"));
    fireEvent.click(line("status"));
    expect(isOpen("field.1")).toBe(false);
  });

  it("is dropped with Escape, which reaches nothing around it", () => {
    const outer = vi.fn();
    render(<div onKeyDown={outer}>{list(five())}</div>);
    change("8");
    fireEvent.keyDown(field("field.1"), { key: "Escape", isComposing: true });
    expect(isOpen("field.1")).toBe(true);
    fireEvent.keyDown(field("field.1"), { key: "Escape" });
    expect(isOpen("field.1")).toBe(false);
    expect(document.activeElement).toBe(line("field.1"));
    expect(line("field.1").textContent).toBe("Aufwand 5");
    expect(sessionStorage.length).toBe(0);
    expect(outer).not.toHaveBeenCalled();
    expect(server.save).not.toHaveBeenCalled();
  });

  it("takes back only what was typed since opening", async () => {
    const answer = answers();
    render(list(five()));
    change("8");
    fireEvent.submit(formOf("field.1"));
    change("9");
    fireEvent.keyDown(field("field.1"), { key: "Escape" });
    await answer(0, saved({ "field.1": ["8"] }));
    expect(line("field.1").textContent).toBe("Aufwand 8");
    expect(saveMark("confirmed")).toBeTruthy();
    expect(server.save).toHaveBeenCalledOnce();
  });

  it("bases a second change on the first one that is still on its way", async () => {
    const answer = answers();
    render(list(five()));
    for (const value of ["8", "9"]) {
      change(value);
      fireEvent.submit(formOf("field.1"));
    }
    expect(server.save).toHaveBeenCalledOnce();
    await answer(0, saved({ "field.1": ["8"] }));
    expect(sent(1)).toEqual({
      control: ["field.1"],
      "field.1": ["9"],
      base: { "field.1": ["8"] },
    });
    await answer(1, saved({ "field.1": ["9"] }, 3));
    expect(line("field.1").textContent).toBe("Aufwand 9");
  });

  it("starts a new line with Enter in a text, and is saved with a modifier", async () => {
    server.save.mockResolvedValue(saved({ "field.2": ["Neu"] }));
    render(list(taskWith({ "field.2": ["Alt"] }), [note]));
    fireEvent.click(line("field.2"));
    const area = field("field.2");
    expect(area.className).toContain("quiet-text");
    enterText(area, "Neu");
    // Not prevented, so the browser starts a new line.
    expect(fireEvent.keyDown(area, { key: "Enter" })).toBe(true);
    expect(isOpen("field.2")).toBe(true);
    fireEvent.keyDown(area, { key: "Enter", ctrlKey: true });
    expect(isOpen("field.2")).toBe(false);
    expect(sent()).toMatchObject({ "field.2": ["Neu"] });
    await waitFor(() => saveMark("confirmed"));
  });

  it("with several parts is left only when the focus leaves all of them", async () => {
    const date = {
      "planned.date": ["2027-01-04"],
      "planned.time": [],
      "planned.zone": ["Europe/Berlin"],
    };
    server.save.mockResolvedValue(saved(date));
    render(list(taskWith(date), [planned]));
    expect(line("planned").textContent).toBe("Geplant 04.01.2027");
    fireEvent.click(line("planned"));
    enterText(field("planned"), "2027-01-05");
    act(() => field("planned", 1).focus());
    enterText(field("planned", 1), "10:30");
    expect(server.save).not.toHaveBeenCalled();
    await leave();
    expect(server.save).toHaveBeenCalledOnce();
    expect(sent()).toMatchObject({
      "planned.date": ["2027-01-05"],
      "planned.time": ["10:30"],
      "planned.zone": ["Europe/Berlin"],
      base: date,
    });
  });

  it("stays open while the browser cannot read it, and is not emptied", async () => {
    render(list(five()));
    fireEvent.click(line("field.1"));
    vi.spyOn(formOf("field.1"), "checkValidity").mockReturnValue(false);
    enterText(field("field.1"), "");
    await leave();
    expect(isOpen("field.1")).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("ungültig");
    expect(server.save).not.toHaveBeenCalled();
  });

  it("waits where the task was deleted, and is not sent", async () => {
    const at = (disabled: boolean) => (
      <fieldset disabled={disabled}>{list(five())}</fieldset>
    );
    const { rerender } = render(at(false));
    change("8");
    rerender(at(true));
    await leave();
    expect(server.save).not.toHaveBeenCalled();
    rerender(at(false));
    expect(isOpen("field.1")).toBe(true);
    expect(field("field.1").value).toBe("8");
  });

  it("keeps the value seen on opening as its basis", async () => {
    const { rerender } = render(list(five()));
    change("8");
    rerender(list(taskWith({ "field.1": ["6"] }, 2)));
    expect(field("field.1").value).toBe("8");
    server.save.mockResolvedValueOnce(
      conflict({ "field.1": ["8"] }, { "field.1": ["6"] }),
    );
    fireEvent.submit(formOf("field.1"));
    expect(sent().base).toEqual({ "field.1": ["5"] });
    expect((await side("Aktueller Stand")).getByText("6")).toBeTruthy();
    expect((await side("Deine Eingabe")).getByText("8")).toBeTruthy();

    // Corrected first: still no choice, so nothing of somebody else is replaced.
    server.save.mockResolvedValueOnce(
      conflict({ "field.1": ["9"] }, { "field.1": ["6"] }),
    );
    change("9");
    fireEvent.submit(formOf("field.1"));
    expect(sent(1).base).toEqual({ "field.1": ["5"] });
    expect((await side("Deine Eingabe")).getByText("9")).toBeTruthy();

    server.save.mockResolvedValueOnce(saved({ "field.1": ["9"] }, 3));
    fireEvent.click(button("Deine Eingabe übernehmen")!);
    await waitFor(() => saveMark("confirmed"));
    expect(sent(2)).toEqual({
      control: ["field.1"],
      "field.1": ["9"],
      base: { "field.1": ["6"] },
    });
    expect(document.activeElement).toBe(line("field.1"));
  });

  it("shows the untouched value of the moment it opened, and the new one after", async () => {
    const { rerender } = render(list(five()));
    fireEvent.click(line("field.1"));
    rerender(list(taskWith({ "field.1": ["6"] }, 2)));
    expect(field("field.1").value).toBe("5");
    await leave();
    expect(line("field.1").textContent).toBe("Aufwand 6");
    expect(server.save).not.toHaveBeenCalled();
  });

  it("is offered as not saved without a connection, also when opened again", async () => {
    server.save.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const task = five();
    const first = render(list(task));
    change("8");
    fireEvent.submit(formOf("field.1"));
    await screen.findByText("Speichern fehlgeschlagen");
    expect(screen.getByRole("alert").textContent).toContain(
      "nicht geantwortet",
    );
    expect(line("field.1").textContent).toBe("Aufwand 8");
    fireEvent.click(line("field.1"));
    expect(field("field.1").value).toBe("8");
    fireEvent.keyDown(field("field.1"), { key: "Escape" });
    first.unmount();

    render(list(task));
    expect(line("field.1").textContent).toBe("Aufwand 8");
    server.save.mockResolvedValue(saved({ "field.1": ["8"] }));
    fireEvent.click(button("Erneut senden")!);
    await waitFor(() => saveMark("confirmed"));
    expect(sent(1)).toEqual(sent(0));
    expect(button("Erneut senden")).toBeNull();
    expect(document.activeElement).toBe(line("field.1"));
  });

  it("is dropped on request", () => {
    const task = five();
    const first = render(list(task));
    change("8");
    first.unmount();
    render(list(task));
    expect(screen.getByText(/noch nicht gespeichert/)).toBeTruthy();
    fireEvent.click(button("Verwerfen")!);
    expect(line("field.1").textContent).toBe("Aufwand 5");
    expect(document.activeElement).toBe(line("field.1"));
    expect(sessionStorage.length).toBe(0);
  });
});

describe("an empty value", () => {
  const isCollapsed = (name: string) =>
    formOf(name).className.includes("hidden");

  it("is offered below the others, and opens once it is added", async () => {
    render(list());
    expect(isCollapsed("status")).toBe(false);
    expect(isCollapsed("priority")).toBe(true);
    expect(isCollapsed("field.1")).toBe(true);
    expect(menu("Angabe hinzufügen").textContent).toBe("Priorität");
    await addField("Aufwand");
    expect(isCollapsed("field.1")).toBe(false);
    expect(document.activeElement).toBe(field("field.1"));
    expect(button("Feld")).toBeNull();
    fireEvent.keyDown(field("field.1"), { key: "Escape" });
    expect(isCollapsed("field.1")).toBe(false);
    expect(line("field.1").textContent).toBe("Aufwand Leer");
  });

  it("shows without being added when a manager wants it to", () => {
    render(list(taskWith(), [{ ...effort, alwaysShown: true }]));
    expect(isCollapsed("field.1")).toBe(false);
    expect(button("Feld")).toBeNull();
  });

  it("is shown with its duty while the task needs it", () => {
    const needed = { ...effort, duty: "Pflicht", missing: true };
    render(list(taskWith(), [needed]));
    expect(isCollapsed("field.1")).toBe(false);
    expect(line("field.1").textContent).toBe("Aufwand (Pflicht) Fehlt");
  });
});

describe("a field that others take away", () => {
  const fields = (controls: Control[]) =>
    list(taskWith({ "field.1": ["3"], "field.2": ["Alt"] }), controls);
  const lost = () => screen.queryByText(/archiviert oder aus dem Projekt/);
  const enter = () => {
    fireEvent.click(line("field.2"));
    enterText(field("field.2"), "Halb fertig");
  };
  const shown = () =>
    screen
      .getAllByRole<HTMLInputElement>("textbox")
      .map(({ value, readOnly }) => [value, readOnly]);

  it.each([
    ["archived", [status, { ...note, archived: true }, effort]],
    ["taken out of the project", [status, effort]],
  ])("keeps the input in its place when it is %s", (_, left) => {
    const { rerender } = render(fields([status, note, effort]));
    enter();
    rerender(fields(left));
    expect(lost()).toBeTruthy();
    const kept = screen.getByLabelText<HTMLTextAreaElement>("Notiz");
    expect([kept.value, kept.readOnly]).toEqual(["Halb fertig", true]);
    expect(kept.compareDocumentPosition(line("field.1"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(line("status").compareDocumentPosition(kept)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(line("field.1").textContent).toBe("Aufwand 3");

    rerender(fields([status, note, effort]));
    expect(lost()).toBeNull();
    expect(line("field.2").textContent).toBe("Notiz Halb fertig");
    expect(server.save).not.toHaveBeenCalled();
  });

  it("shows it also after a reload, and drops it on request", () => {
    const first = render(fields([status, note]));
    enter();
    first.unmount();
    render(fields([status]));
    expect(shown()).toEqual([["Halb fertig", true]]);
    fireEvent.click(button("Eingabe verwerfen")!);
    expect(lost()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it("says nothing without an input", () => {
    const { rerender } = render(fields([status, note]));
    rerender(fields([status]));
    expect(lost()).toBeNull();
  });
});

describe("the texts of a task", () => {
  const titleEditor = (task = taskWith()) => (
    <TitleEditor task={task} control={title} />
  );
  const heading = () => screen.getByRole("heading").textContent;
  const change = (value: string) => {
    fireEvent.click(line("title"));
    enterText(field("title"), value);
  };

  it("changes the title where it stands", async () => {
    server.save.mockResolvedValue(saved({ title: ["Neuer Titel"] }));
    render(titleEditor());
    change("Verworfen");
    expect(document.activeElement).toBe(field("title"));
    fireEvent.keyDown(field("title"), { key: "Escape" });
    expect(heading()).toBe("Alter Titel");
    expect(document.activeElement).toBe(line("title"));

    change("  ");
    await leave();
    expect(heading()).toBe("Alter Titel");
    expect(server.save).not.toHaveBeenCalled();

    change("Neuer Titel");
    fireEvent.submit(formOf("title"));
    await waitFor(() => saveMark("confirmed"));
    expect(server.save).toHaveBeenCalledOnce();
    expect(heading()).toBe("Neuer Titel");
    expect(document.activeElement).toBe(line("title"));
  });

  it("offers both titles when somebody else changed it meanwhile", async () => {
    const { rerender } = render(titleEditor());
    change("Von mir");
    rerender(titleEditor(taskWith({ title: ["Von ihr"] }, 2)));
    server.save.mockResolvedValueOnce(
      conflict({ title: ["Von mir"] }, { title: ["Von ihr"] }),
    );
    await leave();
    expect(sent().base).toEqual({ title: ["Alter Titel"] });
    expect((await side("Aktueller Stand")).getByText("Von ihr")).toBeTruthy();
    expect((await side("Deine Eingabe")).getByText("Von mir")).toBeTruthy();
    fireEvent.click(button("Aktuellen Stand behalten")!);
    expect(line("title").textContent).toBe("Von ihr");
  });

  it("brings an unsent title back when the task is opened again, but not in another one", () => {
    const task = taskWith();
    const first = render(titleEditor(task));
    change("Noch nicht fertig");
    first.unmount();

    const other = render(
      titleEditor({ ...task, taskId: `other-${task.taskId}` }),
    );
    expect(heading()).toBe("Alter Titel");
    other.unmount();
    const foreign = render(titleEditor({ ...task, accountId: "somebody" }));
    expect(heading()).toBe("Alter Titel");
    foreign.unmount();

    render(titleEditor(task));
    expect(heading()).toBe("Noch nicht fertig");
    expect(screen.getByText(/noch nicht gespeichert/)).toBeTruthy();
    expect(server.save).not.toHaveBeenCalled();
  });
});

describe("the description of a field", () => {
  const described: Control = {
    name: "field.f",
    label: "Aufwand",
    kind: "number",
    description: "In Stunden",
    field: { id: "f", type: "number" },
  };
  it("shows beside its name by tapping and goes by tapping elsewhere", () => {
    render(list(taskWith({ "field.f": ["2"] }), [described]));
    expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Beschreibung: Aufwand" }),
    );
    expect(screen.getByRole("tooltip", { hidden: true }).textContent).toBe(
      "In Stunden",
    );
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
  });
});

describe("the agent of a task", () => {
  const entry = (id: string, selectable = true, connected = true) => ({
    id,
    name: `${id} (Nora)`,
    agent: id,
    person: "Nora",
    selectable,
    connected,
  });
  const agentControl = (...agents: ReturnType<typeof entry>[]): Control => ({
    name: "agent",
    label: "Agent",
    kind: "choice",
    choices: agents,
    agents,
  });
  const names = () =>
    listed()
      .getAllByRole("option", { hidden: true })
      .map((one) => one.textContent);

  it("offers the own ones and the way to a new one, and saves the choice at once", async () => {
    const reply = answers();
    const control = agentControl(entry("Helfer"), entry("Neu", true, false));
    render(list(taskWith({ agent: ["Helfer"] }), [control]));
    expect(line("agent").textContent).toContain("Helfer für Nora");

    await open("agent");
    expect(listed().getByText("Deine Agents")).toBeDefined();
    expect(names()).toEqual([
      "Helfer",
      "NeuNoch nicht verbunden",
      "Kein Agent",
      "Agent anlegen",
    ]);
    choose("Kein Agent");
    expect(sent()).toMatchObject({ control: ["agent"] });
    await reply(0, saved({ agent: [] }));
  });

  it("shows another one and lets it only be taken out", async () => {
    render(
      list(taskWith({ agent: ["Fremd"] }), [
        agentControl(entry("Fremd", false)),
      ]),
    );
    expect(line("agent").textContent).toContain("Fremd für Nora");
    await open("agent");
    expect(names()).toEqual(["Kein Agent", "Agent anlegen"]);
    choose("Agent anlegen");
    expect(router.push).toHaveBeenCalledWith("/konto/tokens");
    expect(server.save).not.toHaveBeenCalled();
  });
});
