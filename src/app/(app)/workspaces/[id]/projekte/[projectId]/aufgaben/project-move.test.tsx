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
import { DragHandle, dropZone } from "@/app/_ui/drag";
import { offerUndo, UndoHost } from "@/app/_ui/undo";
import type { TaskPlace } from "./place";
import { TaskDragArea, useProjectMove } from "./project-move";
import type { ProjectMoveAnswer } from "./project-move-actions";
import { ProjectMoves } from "./project-moves";

/** Stands for the menu of a task. */
function MoveButton({ entry }: { entry: string }) {
  const move = useProjectMove();
  return move?.canMove(entry) ? (
    <button onClick={() => move.open(entry)}>Verschieben</button>
  ) : null;
}

const router = vi.hoisted(() => ({
  refresh: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("./actions", () => ({}));
const moveToProjectAction = vi.hoisted(() => vi.fn());
vi.mock("./project-move-actions", () => ({ moveToProjectAction }));

let asked: Record<string, FormDataEntryValue>[] = [];
let answer: (form: Record<string, FormDataEntryValue>) => ProjectMoveAnswer;

const MOVED: ProjectMoveAnswer = {
  status: "moved",
  message: "Liegt jetzt dort.",
  undo: "zurück",
  left: false,
};

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  asked = [];
  answer = () => MOVED;
  moveToProjectAction.mockImplementation(async (_: unknown, form: FormData) => {
    const fields = Object.fromEntries(form);
    asked.push(fields);
    return answer(fields);
  });
});
afterEach(() => {
  cleanup();
  offerUndo(null);
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const NAMES = { a: "Alpha", b: "Beta", c: "Gamma", old: "Alt", ro: "Fremd" };
type Id = keyof typeof NAMES;
const project = (id: Id) => ({ id, name: NAMES[id] });
/** Of "Meine Aufgaben", or the page of a project. The tasks are given by their projects. */
function view(
  tasks: Record<string, Id[]>,
  projectId: Id | null = null,
  byProject?: Id,
) {
  const place: TaskPlace = {
    workspaceId: "w",
    path: "/",
    projectId,
    projects: {},
    moveProjects: (["a", "b", "c", "old"] as const).map((id) => ({
      ...project(id),
      archived: id === "old",
    })),
  };
  const shown = Object.entries(tasks).map(([id, of]) => ({
    id,
    title: `Titel ${id}`,
    version: 3,
    projects: of.map(project),
  }));
  const entry = (id: string) => (byProject ? `${byProject}:${id}` : id);
  return (
    <>
      <ProjectMoves
        place={place}
        groups={[{ value: byProject ?? null, tasks: shown }]}
        byProject={byProject !== undefined}
      >
        <TaskDragArea className="">
          <ul>
            {shown.map(({ id }) => (
              <li key={id} data-drag-item={entry(id)}>
                <DragHandle />
                <MoveButton entry={entry(id)} />
              </li>
            ))}
          </ul>
        </TaskDragArea>
      </ProjectMoves>
      {(Object.keys(NAMES) as Id[]).map((id) => (
        <div
          key={id}
          data-testid={id}
          {...dropZone({ kind: "project", ...project(id) })}
        />
      ))}
      <div
        data-testid="room"
        {...dropZone({ kind: "teamspace", id: "b", name: "Wissen" })}
      />
      <UndoHost />
    </>
  );
}

const at = { pointerId: 1, clientX: 10, clientY: 300 };
/** Returns what stands at the target. Null: nothing is marked. */
function drag(to: string, handle = 0) {
  fireEvent.pointerDown(
    document.querySelectorAll("[data-drag-handle]")[handle]!,
    { ...at, button: 0, clientY: 0 },
  );
  vi.spyOn(document, "elementFromPoint").mockReturnValue(
    screen.getByTestId(to),
  );
  fireEvent.pointerMove(window, at);
  return document.querySelector("[data-drag-line]")?.textContent ?? null;
}
const release = () =>
  act(async () => {
    fireEvent.pointerUp(window, at);
  });
const escape = () => fireEvent.keyDown(window, { key: "Escape" });
const undo = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
  });
const submit = (name: string) =>
  act(async () => {
    const button = within(screen.getByRole("dialog")).getByRole("button", {
      name,
    });
    fireEvent.submit(button.closest("dialog")!.querySelector("form")!);
  });

/** Chooses in a list of projects and tells what it offered. */
function pick(label: RegExp, name: string) {
  const button = screen.getByRole("button", { name: label });
  fireEvent.click(button);
  const menu = within(button.parentElement!);
  const offered = menu
    .getAllByRole("menuitemradio")
    .map(({ textContent }) => textContent);
  fireEvent.click(menu.getByRole("menuitemradio", { name }));
  return offered;
}

describe("a task dragged to a project", () => {
  it("is offered only to projects that can take it", () => {
    const { rerender } = render(view({ t: ["a"] }, "a"));
    expect(drag("b")).toBe("Nach „Beta“ verschieben");
    escape();
    // Its own, an archived one, one without the right, and what is no project.
    for (const id of ["a", "old", "ro", "room"]) {
      expect(drag(id), id).toBeNull();
      escape();
    }
    // In two projects it can leave one for the other, under one of them only that.
    rerender(view({ t: ["a", "b"] }));
    expect(drag("a")).toBe("Nach „Alpha“ verschieben");
    escape();
    rerender(view({ t: ["a", "b"] }, null, "a"));
    expect(drag("a")).toBeNull();
    escape();
    expect(asked).toEqual([]);
  });

  it("moves at once when nobody sees more or less, and goes back", async () => {
    render(view({ t: ["a"] }, "a"));
    drag("b");
    await release();
    expect(asked).toEqual([
      {
        workspaceId: "w",
        projectId: "a",
        taskId: "t",
        targetId: "b",
        version: "3",
      },
    ]);
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(screen.getByText("Liegt jetzt dort.")).toBeTruthy();

    answer = () => ({ status: "refused", message: "Seitdem geändert." });
    await undo();
    expect(asked[1]).toEqual({
      workspaceId: "w",
      projectId: "b",
      taskId: "t",
      undo: "zurück",
    });
    expect(screen.getByRole("alert").textContent).toBe("Seitdem geändert.");
    answer = () => ({ status: "moved", message: "Wieder da.", left: false });
    await undo();
    expect(screen.getByText("Wieder da.")).toBeTruthy();
  });

  it("asks which project it leaves, unless the group says so", async () => {
    const { unmount } = render(view({ t: ["a", "b"] }));
    drag("c");
    await release();
    expect(asked).toEqual([]);
    await submit("Verschieben");
    expect(screen.getByRole("alert").textContent).toBe(
      "Wähle, welches Projekt sie verlässt.",
    );
    expect(asked).toEqual([]);
    expect(pick(/^Welches Projekt/, "Beta")).toEqual(["Alpha", "Beta"]);
    await submit("Verschieben");
    expect(asked[0]).toMatchObject({ projectId: "b", targetId: "c" });
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();

    render(view({ t: ["a", "b"] }, null, "a"));
    drag("c");
    await release();
    expect(asked[1]).toMatchObject({ projectId: "a", taskId: "t" });
  });

  it("shows first who sees it then, and moves what was confirmed", async () => {
    render(view({ t: ["a"] }, "a"));
    const preview: ProjectMoveAnswer = {
      status: "preview",
      message: "",
      version: 4,
      seen: "s1",
      newReaders: [
        { id: "x", name: "Xenia", roleName: "Gast", external: true },
      ],
      losesAccess: true,
      releasesAssignee: true,
      personalAndTeam: true,
      subtasks: 2,
    };
    answer = () => preview;
    drag("b");
    await release();
    const text = screen.getByRole("region", { name: "Vorschau" }).textContent;
    for (const part of [
      "Xenia (Gast) Extern",
      "2 Unteraufgaben kommen mit.",
      "nur über „Alpha“",
      "Solange die Aufgabe in einem Teamprojekt liegt",
      "Felder, die nur eigene Projekte verwenden, sind so lange ausgeblendet.",
      "wird ausgetragen",
    ]) {
      expect(text).toContain(part);
    }
    // Somebody was faster: the version to go on from comes with the refusal.
    answer = () => ({ status: "refused", message: "Geändert.", version: 5 });
    await submit("Jetzt verschieben");
    expect(asked.at(-1)).toMatchObject({ seen: "s1", version: "4" });
    expect(screen.getByRole("alert").textContent).toBe("Geändert.");
    answer = () => MOVED;
    await submit("Jetzt verschieben");
    expect(asked.at(-1)).toMatchObject({ seen: "s1", version: "5" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Rückgängig" })).toBeTruthy();
  });

  it("asks for missing required fields and sends them with the move", async () => {
    render(view({ t: ["a"] }, "a"));
    const control = (id: string) => ({
      name: `field.${id}`,
      label: `Feld ${id}`,
      kind: "line" as const,
      field: { id, type: "text" as const },
    });
    const fill = (...ids: string[]): ProjectMoveAnswer => ({
      status: "fill",
      message: "Noch leer.",
      version: 3,
      fill: {
        projectId: "a",
        taskId: "t",
        title: "Titel t",
        version: 3,
        status: "",
        controls: ids.map(control),
      },
    });
    answer = () => fill("1");
    drag("b");
    await release();
    expect(screen.getByRole("dialog").textContent).toContain("nach „Beta“");
    fireEvent.change(screen.getByLabelText("Feld 1"), {
      target: { value: "eins" },
    });
    answer = () => fill("1", "2");
    await submit("Speichern und verschieben");
    expect(asked.at(-1)).toMatchObject({
      fill: "field.1",
      "field.1": "eins",
      projectId: "a",
      targetId: "b",
    });
    expect(asked.at(-1)).not.toHaveProperty("status");
    expect(screen.getByRole("alert").textContent).toBe("Noch leer.");
    expect(screen.getByLabelText<HTMLInputElement>("Feld 1").value).toBe(
      "eins",
    );
    expect(screen.getByLabelText("Feld 2")).toBeTruthy();
    answer = () => MOVED;
    await submit("Speichern und verschieben");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says so when it is gone or refused, and shows the current state", async () => {
    const { rerender } = render(view({ t: ["a"], u: ["a"] }, "a"));
    answer = () => ({ status: "refused", message: "Kein Recht mehr." });
    drag("b", 1);
    await release();
    expect(screen.getByRole("alert").textContent).toBe("Kein Recht mehr.");
    expect(router.refresh).toHaveBeenCalledOnce();

    drag("b", 1);
    rerender(view({ t: ["a"] }, "a"));
    fireEvent.pointerMove(window, { ...at, clientX: 12 });
    await release();
    expect(asked).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain(
      "lässt sich hier nicht mehr verschieben",
    );
  });

  it("leaves the address of an open task before anything is loaded anew", async () => {
    render(
      <>
        {view({ t: ["a"] }, "a")}
        <dialog data-open-as="side" />
      </>,
    );
    window.history.replaceState(
      null,
      "",
      "/workspaces/w/projekte/a/aufgaben/t",
    );
    answer = () => ({ ...MOVED, left: true });
    drag("b");
    await release();
    expect(asked[0]).toMatchObject({ openTaskId: "t" });
    expect(router.back).toHaveBeenCalledOnce();
    expect(router.refresh).not.toHaveBeenCalled();
    fireEvent.popState(window);
    await vi.waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
  });
});

describe("the menu of a task", () => {
  const menu = () => screen.queryByRole("button", { name: "Verschieben" });

  it("moves to a chosen project", async () => {
    render(view({ t: ["a"] }, "a"));
    fireEvent.click(menu()!);
    expect(pick(/^Neues Projekt/, "Gamma")).toEqual(["Beta", "Gamma"]);
    expect(
      screen.queryByRole("button", { name: /^Welches Projekt/ }),
    ).toBeNull();
    await submit("Verschieben");
    expect(asked[0]).toMatchObject({ projectId: "a", targetId: "c" });
  });

  it("is not there without the right to take the task out", () => {
    render(view({ t: ["ro"] }));
    expect(menu()).toBeNull();
  });
});
