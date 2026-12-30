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
import Link from "next/link";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuickAddState } from "./actions";
import { NewTaskButton } from "./new-task-button";
import { NewTaskLink, NewTaskProvider } from "./new-task";
import { NewTaskRows } from "./new-task-rows";
import type { QuickAddOptions } from "./values";

const quickAddAction = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ quickAddAction }));

let sent: Record<string, FormDataEntryValue>[] = [];
let answer: (title: string) => QuickAddState | Promise<QuickAddState>;
const refused = (message: string): QuickAddState => ({
  attempt: 1,
  tone: "error",
  message,
  values: {},
});

beforeEach(() => {
  sent = [];
  answer = (title) => ({
    attempt: 1,
    tone: "info",
    message: `„${title}“ angelegt.`,
    values: {},
    taskId: `id-${title}`,
  });
  quickAddAction.mockImplementation(async (_: unknown, form: FormData) => {
    sent.push(Object.fromEntries(form));
    return answer(String(form.get("title")));
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const options: QuickAddOptions = {
  required: [],
  priorities: [{ id: "none", name: "Keine" }],
};
const TARGETS = [
  { key: "s1", name: "Planung", presets: { section: "s1", assignee: "me" } },
  { key: "s2", name: "Bau", presets: { section: "s2", assignee: "me" } },
];
function view({
  targets = TARGETS,
  shown = [],
  required = [],
}: {
  targets?: typeof TARGETS;
  shown?: string[];
  required?: QuickAddOptions["required"];
} = {}) {
  const place = { workspaceId: "w", projectId: "p" };
  return (
    <>
      <NewTaskButton {...place} options={options} />
      <NewTaskProvider
        {...place}
        options={{ ...options, required }}
        targets={targets}
        fallback={{ assignee: "me" }}
        shown={shown}
      >
        <ul aria-label="Ohne Gruppe">
          <NewTaskRows group={null} />
        </ul>
        {targets.map((target) => (
          <div key={target.key}>
            <ul aria-label={target.name}>
              <NewTaskRows group={target.key} />
            </ul>
            <NewTaskLink target={target} />
          </div>
        ))}
      </NewTaskProvider>
    </>
  );
}

const field = () => screen.getByRole<HTMLInputElement>("textbox");
const fields = () => screen.queryAllByRole<HTMLInputElement>("textbox");
const list = (name: string) => within(screen.getByRole("list", { name }));
const add = (name: string) =>
  fireEvent.click(
    screen.getByRole("link", { name: `Aufgabe hinzufügen: ${name}` }),
  );
const type = (value: string, input = field()) =>
  fireEvent.change(input, { target: { value } });
const press = (key: string, input = field()) =>
  act(async () => {
    fireEvent.keyDown(input, { key });
  });

describe("a new task in a view", () => {
  it("opens when the view takes its row over while it is pressed", async () => {
    const { rerender } = render(view());
    add("Bau");
    type("Eins");
    await press("Enter");
    const clicked: string[] = [];
    const there = (name: string, id: string) => (
      <Link
        href={`/workspaces/w/projekte/p/aufgaben/${id}`}
        onClick={(event) => {
          event.preventDefault();
          clicked.push(name);
        }}
      >
        {name}
      </Link>
    );
    fireEvent.pointerDown(list("Bau").getByRole("link", { name: "Eins" }));
    rerender(
      <>
        {view({ shown: ["id-Eins"] })}
        {there("Andere", "id-Andere")}
        {there("Eins", "id-Eins")}
      </>,
    );
    expect(list("Bau").queryByRole("link", { name: "Eins" })).toBeNull();
    const other = screen.getByRole("link", { name: "Andere" });
    fireEvent.pointerUp(other);
    fireEvent.click(other);
    expect(clicked).toEqual(["Eins"]);
    // Until then further clicks are swallowed.
    await new Promise((done) => setTimeout(done));
  });

  it("is added with Enter, one after the other, with the values of its group", async () => {
    render(view());
    add("Bau");
    expect(document.activeElement).toBe(field());
    for (const title of ["Eins", "Zwei"]) {
      type(` ${title} `);
      await press("Enter");
      expect(field().value).toBe("");
      expect(document.activeElement).toBe(field());
    }
    expect(sent).toEqual(
      ["Eins", "Zwei"].map((title) => ({
        workspaceId: "w",
        projectId: "p",
        title,
        section: "s2",
        assignee: "me",
      })),
    );
    expect(
      list("Bau")
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "/workspaces/w/projekte/p/aufgaben/id-Eins",
      "/workspaces/w/projekte/p/aufgaben/id-Zwei",
    ]);
    // Nothing entered adds nothing.
    await press("Enter");
    expect(sent).toHaveLength(2);
    expect(fields()).toHaveLength(1);
  });

  it("can be typed on while the one before is still sent", async () => {
    let finish: (state: QuickAddState) => void = () => {};
    answer = () => new Promise((resolve) => (finish = resolve));
    render(view());
    add("Bau");
    type("Eins");
    await press("Enter");
    const [first, second] = fields();
    expect(first!.readOnly).toBe(true);
    expect(document.activeElement).toBe(second);
    type("Zwei", second);
    await act(async () => finish(refused("Kein Recht.")));
    // What was refused keeps its text beside the one that has been begun.
    expect(fields().map(({ value }) => value)).toEqual(["Eins", "Zwei"]);
    expect(screen.getByRole("alert").textContent).toBe("Kein Recht.");
    expect(document.activeElement).toBe(second);
  });

  it("keeps the empty row in place until a press elsewhere has become a click", async () => {
    render(view());
    add("Planung");
    fireEvent.pointerDown(document.body);
    await act(async () => field().blur());
    expect(fields()).toHaveLength(1);
    fireEvent.pointerUp(document.body);
    await waitFor(() => expect(fields()).toHaveLength(0));
  });

  it("is given up with Escape, and the focus returns", async () => {
    render(view());
    const link = screen.getByRole("link", {
      name: "Aufgabe hinzufügen: Bau",
    });
    link.focus();
    fireEvent.click(link);
    type("Doch nicht");
    await press("Escape");
    expect(fields()).toEqual([]);
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(link);
  });

  it("is added on leaving the field, but only once and not without a name", async () => {
    render(view());
    add("Bau");
    await act(async () => field().blur());
    expect(fields()).toEqual([]);

    add("Bau");
    type("Eins");
    // Enter moves the focus on, so the field is left as well.
    await press("Enter");
    type("Zwei");
    await act(async () => field().blur());
    expect(sent.map(({ title }) => title)).toEqual(["Eins", "Zwei"]);
    expect(fields()).toEqual([]);
  });

  it("keeps its text with the reason when it is refused", async () => {
    answer = () => refused("Der Titel ist zu lang.");
    render(view());
    add("Bau");
    type("Lang");
    await press("Enter");
    expect(fields()).toHaveLength(1);
    expect(field().value).toBe("Lang");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field());
    // Leaving it does not send the same again.
    await act(async () => field().blur());
    expect(sent).toHaveLength(1);

    quickAddAction.mockRejectedValueOnce(new Error("offline"));
    await press("Enter");
    expect(screen.getByRole("alert").textContent).toContain("Keine Antwort");
    expect(field().value).toBe("Lang");
  });

  it("stays in sight until the view shows it, and appears once", async () => {
    const { rerender } = render(view());
    add("Bau");
    type("Fremd");
    await press("Enter");
    rerender(view({ shown: ["other"] }));
    expect(screen.getByRole("link", { name: "Fremd" })).toBeTruthy();
    // Its group has gone, the name being entered with it.
    type("Begonnen");
    rerender(view({ targets: [TARGETS[0]!] }));
    expect(list("Ohne Gruppe").getByRole("link").textContent).toBe("Fremd");
    expect(field().value).toBe("Begonnen");

    rerender(view({ shown: ["id-Fremd"] }));
    expect(screen.queryByRole("link", { name: "Fremd" })).toBeNull();
    rerender(view());
    expect(screen.queryByRole("link", { name: "Fremd" })).toBeNull();
  });

  it("asks for required fields that neither group nor filter fill", async () => {
    const required: QuickAddOptions["required"] = [
      {
        name: "field.f",
        label: "Kunde",
        kind: "text",
        field: { id: "f", type: "text" },
      },
    ];
    render(view({ required }));
    add("Bau");
    type("Mit Kunde");
    await press("Enter");
    expect(sent).toEqual([]);
    const sheet = () =>
      within(screen.getByRole("dialog", { name: "Neue Aufgabe" }));
    expect(sheet().getByLabelText<HTMLInputElement>("Titel").value).toBe(
      "Mit Kunde",
    );
    fireEvent.click(sheet().getByRole("button", { name: "Schließen" }));
    expect(field().value).toBe("Mit Kunde");
    expect(screen.getByRole("alert").textContent).toContain("Pflichtfelder");

    await press("Enter");
    fireEvent.change(sheet().getByLabelText("Kunde (Pflichtfeld)"), {
      target: { value: "ACME" },
    });
    await act(async () => {
      fireEvent.submit(sheet().getByLabelText("Titel").closest("form")!);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      title: "Mit Kunde",
      "field.f": "ACME",
      section: "s2",
      assignee: "me",
    });
    // On to the next one.
    expect(field().value).toBe("");
    expect(document.activeElement).toBe(field());
  });
});

describe("the main action of the project", () => {
  const main = () => screen.getByRole("link", { name: "Aufgabe" });

  it("opens a new task in the first group of the view", () => {
    render(view());
    fireEvent.click(main());
    expect(list("Planung").getByRole("textbox")).toBe(field());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens one above a view without groups, with the values of the filter", async () => {
    render(view({ targets: [] }));
    fireEvent.click(main());
    expect(list("Ohne Gruppe").getByRole("textbox")).toBe(field());
    type("Frei");
    await press("Enter");
    expect(sent[0]).toEqual({
      workspaceId: "w",
      projectId: "p",
      title: "Frei",
      assignee: "me",
    });
  });

  it("leaves a click for a new tab to the browser", () => {
    render(view());
    fireEvent.click(main(), { ctrlKey: true });
    expect(fields()).toEqual([]);
  });
});
