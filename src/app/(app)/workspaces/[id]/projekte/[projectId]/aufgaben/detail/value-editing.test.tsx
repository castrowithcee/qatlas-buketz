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
import type { ValueAnswer } from "../actions";
import type { Control, Values } from "../values";
import { DescriptionEditor } from "./description-editor";
import type { EditedTask } from "./edited-task";
import { StatusCheck } from "./status-check";
import { TitleEditor } from "./title-editor";
import { ValueList } from "./value-list";

const server = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../actions", () => ({ saveValueAction: server.save }));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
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
const description: Control = {
  name: "description",
  label: "Beschreibung (Markdown)",
  kind: "text",
};
const filled: Values = {
  status: ["open"],
  labels: ["a"],
  priority: ["none"],
  "field.1": [],
  title: ["Alter Titel"],
  description: ["Alter Text"],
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

const list = (task = taskWith()) => (
  <ValueList
    task={task}
    controls={[status, labels, priority, effort]}
    timeZones={[]}
  />
);
const saved = (value: Values, version = 2): ValueAnswer => ({
  status: "saved",
  value,
  version,
});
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

describe("the values of a task", () => {
  it("sends a choice at once, only this one and with what it replaces", async () => {
    server.save.mockResolvedValue(saved({ status: ["done"] }));
    render(list());
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "done" },
    });
    expect(screen.getByText("Lokal gespeichert")).toBeTruthy();
    await screen.findByText("Vom Server bestätigt");
    expect(server.save).toHaveBeenCalledOnce();
    expect(sent()).toEqual({
      control: ["status"],
      status: ["done"],
      base: { status: ["open"] },
    });
    // The page still has the old version, the input already the new value.
    expect(screen.getByLabelText<HTMLSelectElement>("Status").value).toBe(
      "done",
    );
  });

  it("does not send what the arrow keys pass in a select", async () => {
    server.save.mockResolvedValue(saved({ status: ["done"] }));
    render(list());
    const select = screen.getByLabelText("Status");
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.change(select, { target: { value: "done" } });
    expect(server.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "Speichern" })[0]!);
    await screen.findByText("Vom Server bestätigt");
    expect(server.save).toHaveBeenCalledOnce();
  });

  it("bases quick changes of the same value on each other", async () => {
    const answers: ((answer: ValueAnswer) => void)[] = [];
    server.save.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    render(list());
    fireEvent.click(screen.getByLabelText("Blau"));
    fireEvent.click(screen.getByLabelText("Rot"));
    expect(server.save).toHaveBeenCalledOnce();
    await act(async () => answers[0]!(saved({ labels: ["a", "b"] })));
    expect(server.save).toHaveBeenCalledTimes(2);
    expect(sent(1)).toEqual({
      control: ["labels"],
      labels: ["b"],
      base: { labels: ["a", "b"] },
    });
    await act(async () => answers[1]!(saved({ labels: ["b"] }, 3)));
    expect(screen.getByText("Vom Server bestätigt")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Rot").checked).toBe(false);
  });

  it("keeps empty ones collapsed until they are added", () => {
    render(list());
    const form = (name: string) =>
      document.querySelector(`[data-control="${name}"]`)!.className;
    expect(form("status")).not.toContain("hidden");
    expect(form("priority")).toContain("hidden");
    expect(form("field.1")).toContain("hidden");
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Aufwand", hidden: true }),
    );
    expect(form("field.1")).not.toContain("hidden");
    expect(document.activeElement).toBe(screen.getByLabelText("Aufwand"));
    expect(
      screen
        .getAllByRole("menuitem", { hidden: true })
        .map((entry) => entry.textContent),
    ).toEqual(["Priorität"]);
  });

  it("keeps a refused value and sends it again, also without any answer", async () => {
    server.save.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(list(taskWith({ "field.1": ["3"] })));
    const input = screen.getByLabelText<HTMLInputElement>("Aufwand");
    fireEvent.change(input, { target: { value: "8" } });
    expect(server.save).not.toHaveBeenCalled();
    fireEvent.submit(input.form!);
    await screen.findByText("Speichern fehlgeschlagen");
    expect(screen.getByRole("alert").textContent).toContain(
      "nicht geantwortet",
    );
    expect(input.value).toBe("8");
    server.save.mockResolvedValue(saved({ "field.1": ["8"] }));
    fireEvent.click(button("Erneut senden")!);
    await screen.findByText("Vom Server bestätigt");
    expect(sent(1)).toEqual(sent(0));
    expect(button("Erneut senden")).toBeNull();
  });

  it("offers the current value and the entered one side by side", async () => {
    const conflict = {
      status: "refused",
      message: "inzwischen geändert",
      entered: { "field.1": ["8"] },
      current: { "field.1": ["5"] },
    } satisfies ValueAnswer;
    server.save.mockResolvedValueOnce(conflict);
    const { rerender } = render(list(taskWith({ "field.1": ["3"] })));
    const input = screen.getByLabelText<HTMLInputElement>("Aufwand");
    fireEvent.change(input, { target: { value: "8" } });
    fireEvent.submit(input.form!);
    const side = async (name: string) =>
      within(await screen.findByRole("region", { name }));
    expect((await side("Aktueller Stand")).getByText("5")).toBeTruthy();
    expect((await side("Deine Eingabe")).getByText("8")).toBeTruthy();
    rerender(list(taskWith({ "field.1": ["5"] }, 2)));
    expect(input.value).toBe("8");

    // Sending without a choice still does not replace the value of somebody else.
    server.save.mockResolvedValueOnce(conflict);
    fireEvent.submit(input.form!);
    await side("Aktueller Stand");
    expect(sent(1).base).toEqual({ "field.1": ["3"] });

    server.save.mockResolvedValueOnce(saved({ "field.1": ["8"] }, 3));
    fireEvent.click(button("Deine Eingabe übernehmen")!);
    await screen.findByText("Vom Server bestätigt");
    expect(sent(2)).toEqual({
      control: ["field.1"],
      "field.1": ["8"],
      base: { "field.1": ["5"] },
    });
  });

  it("drops the entered value for the current one", async () => {
    server.save.mockResolvedValueOnce({
      status: "refused",
      message: "inzwischen geändert",
      entered: { status: ["done"] },
      current: { status: ["done"] },
    });
    const { rerender } = render(list(taskWith({ "field.1": ["3"] })));
    const input = screen.getByLabelText<HTMLInputElement>("Aufwand");
    fireEvent.change(input, { target: { value: "8" } });
    fireEvent.submit(input.form!);
    await screen.findByRole("region", { name: "Aktueller Stand" });
    rerender(list(taskWith({ "field.1": ["5"] }, 2)));
    fireEvent.click(button("Aktuellen Stand behalten")!);
    expect(input.value).toBe("5");
    expect(server.save).toHaveBeenCalledOnce();
  });

  it("shares the state of the status with the checkbox above", async () => {
    const task = taskWith();
    server.save.mockResolvedValue(saved({ status: ["done"] }));
    render(
      <>
        <StatusCheck
          task={task}
          control={status}
          title="Titel"
          statuses={[
            { id: "open", active: true, category: "open" },
            { id: "done", active: true, category: "done", isDefaultDone: true },
          ]}
        />
        {list(task)}
      </>,
    );
    const check = screen.getByRole("checkbox", { name: "Erledigt: Titel" });
    fireEvent.click(check);
    expect(check.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByLabelText<HTMLSelectElement>("Status").value).toBe(
      "done",
    );
    await waitFor(() =>
      expect(screen.getAllByText("Vom Server bestätigt")).toHaveLength(2),
    );
    expect(sent()).toMatchObject({
      status: ["done"],
      base: {
        status: ["open"],
      },
    });
  });
});

describe("a field that others take away", () => {
  const note: Control = {
    name: "field.2",
    label: "Notiz",
    kind: "text",
    field: { id: "2", type: "text" },
  };
  const fields = (controls: Control[]) => (
    <ValueList
      task={taskWith({ "field.1": ["3"], "field.2": ["Alt"] })}
      controls={controls}
      timeZones={[]}
    />
  );
  const lost = () => screen.queryByText(/archiviert oder aus dem Projekt/);
  const enter = () =>
    fireEvent.change(screen.getByLabelText("Notiz"), {
      target: { value: "Halb fertig" },
    });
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
    const place = kept.compareDocumentPosition(
      screen.getByLabelText("Aufwand"),
    );
    expect(place).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByLabelText("Status").compareDocumentPosition(kept)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.getByLabelText<HTMLInputElement>("Aufwand").value).toBe("3");

    rerender(fields([status, note, effort]));
    expect(lost()).toBeNull();
    expect(shown()).toContainEqual(["Halb fertig", false]);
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
  const input = () => screen.getByLabelText<HTMLInputElement>("Titel");
  const editing = () => !input().form!.className.includes("hidden");

  it("saves or cancels the title", async () => {
    server.save.mockResolvedValue(saved({ title: ["Neuer Titel"] }));
    render(titleEditor());
    expect(editing()).toBe(false);
    fireEvent.click(button("Titel bearbeiten")!);
    expect(document.activeElement).toBe(input());
    fireEvent.change(input(), { target: { value: "Verworfen" } });
    fireEvent.click(button("Abbrechen")!);
    expect(editing()).toBe(false);
    expect(input().value).toBe("Alter Titel");
    expect(document.activeElement).toBe(button("Titel bearbeiten"));

    fireEvent.click(button("Titel bearbeiten")!);
    fireEvent.change(input(), { target: { value: "Neuer Titel" } });
    fireEvent.click(button("Speichern")!);
    await screen.findByText("Vom Server bestätigt");
    expect(server.save).toHaveBeenCalledOnce();
    expect(editing()).toBe(false);
    expect(screen.getByRole("heading").textContent).toBe("Neuer Titel");
  });

  it("brings an unsent text back when the task is opened again, but not in another one", () => {
    const task = taskWith();
    const first = render(titleEditor(task));
    fireEvent.click(button("Titel bearbeiten")!);
    fireEvent.change(input(), { target: { value: "Noch nicht fertig" } });
    first.unmount();

    const other = render(
      titleEditor({ ...task, taskId: `other-${task.taskId}` }),
    );
    expect(input().value).toBe("Alter Titel");
    other.unmount();
    const foreign = render(titleEditor({ ...task, accountId: "somebody" }));
    expect(input().value).toBe("Alter Titel");
    foreign.unmount();

    render(titleEditor(task));
    expect(editing()).toBe(true);
    expect(input().value).toBe("Noch nicht fertig");
    expect(screen.getByText("Lokal gespeichert")).toBeTruthy();
    expect(server.save).not.toHaveBeenCalled();
  });

  it("previews the description without HTML and foreign images", () => {
    render(<DescriptionEditor task={taskWith()} control={description} />);
    fireEvent.click(button("Beschreibung bearbeiten")!);
    fireEvent.change(screen.getByRole("textbox"), {
      target: {
        value:
          "**fett** <img src=x onerror=alert(1)> ![Bild](https://example.com/z.png) [böse](javascript:alert(2))",
      },
    });
    fireEvent.click(screen.getByLabelText("Vorschau"));
    expect(document.querySelector("strong")!.textContent).toBe("fett");
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector('[href^="javascript"]')).toBeNull();
    // What was entered is still there to be saved.
    fireEvent.click(screen.getByLabelText("Schreiben"));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toContain(
      "**fett**",
    );
  });
});
