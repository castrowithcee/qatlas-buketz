// @vitest-environment happy-dom
/* eslint-disable @next/next/no-html-link-for-pages -- LiveTasks has to catch the click on any link, and no router runs here. */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUIET_MS } from "@/app/_ui/follow-changes";
import { OpeningContext, type Opening } from "@/app/_ui/page-loading/opening";
import { dropUnsent, taskKey } from "@/app/_ui/use-save";
import { renderWithTexts } from "@/i18n/test-texts";
import { LiveTasks, LostTask } from "./live-tasks";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const TASK = "00000000-0000-4000-8000-000000000001";

const next = vi.hoisted(() => ({
  slot: [] as string[],
  router: { refresh: vi.fn(), back: vi.fn(), replace: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/w/aufgaben",
  useRouter: () => next.router,
  useSelectedLayoutSegments: () => next.slot,
}));
vi.mock("../projekte/[projectId]/einstellungen/papierkorb/actions", () => ({
  restoreTaskAction: vi.fn(),
}));

class FakeSource extends EventTarget {
  static CLOSED = 2;
  static last: FakeSource;
  readyState = 0;
  constructor() {
    super();
    FakeSource.last = this;
  }
  close() {
    this.readyState = 2;
  }
  send(type: string, data: object = {}) {
    act(() => {
      this.dispatchEvent(
        new MessageEvent(type, {
          data: JSON.stringify(data),
          lastEventId: "c",
        }),
      );
    });
  }
}
const change = (more: object) =>
  FakeSource.last.send("change", {
    type: "task",
    id: "x",
    projectId: B,
    kind: "upsert",
    ...more,
  });
const loseProject = (id: string) =>
  change({ type: "project", id, projectId: id, kind: "access_lost" });
const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const enter = (projectId: string, text: string) =>
  sessionStorage.setItem(
    `buketz.unsent:${taskKey("me", projectId, TASK)}title`,
    JSON.stringify({ value: { title: [text] }, base: { title: [""] } }),
  );
const handedOver = () =>
  JSON.parse(sessionStorage.getItem("buketz.unsent:lost:me") ?? "null");

const reload = vi.fn();
const back = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  vi.spyOn(window.history, "back").mockImplementation(back);
});
afterEach(() => {
  cleanup();
  dropUnsent();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

/** The same for a view that may hold tasks of every workspace. */
function showAnywhere(
  open?: { workspace: string; project: string },
  personalAreaId: string | null = null,
) {
  next.slot = open
    ? [
        "(__SLOT__)",
        "(..)workspaces",
        open.workspace,
        "projekte",
        open.project,
        "aufgaben",
        TASK,
      ]
    : ["(__SLOT__)"];
  render(
    <LiveTasks
      accountId="me"
      projects={[{ id: A, name: "Projekt A", color: null, personalAreaId }]}
      back={{ href: "/suche", label: "Zur Suche" }}
      task={<p>Inhalt der Aufgabe</p>}
    >
      <a href={`/workspaces/v/projekte/${B}/aufgaben/${TASK}?kommentar=c`}>
        Andere
      </a>
    </LiveTasks>,
  );
}

/** With the task of a project beside the view, once the stream has caught up. */
async function show(project?: string, task = <p>Inhalt der Aufgabe</p>) {
  next.slot = project
    ? ["(__SLOT__)", "(..)projekte", project, "aufgaben", TASK]
    : ["(__SLOT__)"];
  render(
    <LiveTasks
      accountId="me"
      workspaceId="w"
      projects={[
        { id: A, name: "Projekt A", color: null, personalAreaId: null },
      ]}
      back={{ href: "/workspaces/w/aufgaben", label: "Zu „Meine Aufgaben“" }}
      task={task}
    >
      <a href={`/workspaces/w/projekte/${B}/aufgaben/${TASK}`}>Andere</a>
    </LiveTasks>,
  );
  FakeSource.last.send("cursor");
  await wait(QUIET_MS);
  next.router.refresh.mockClear();
}
const sheet = () => screen.queryByRole("dialog", { name: "Aufgabe" });

describe("LiveTasks", () => {
  it("has the sheet of a task before the task, with the head of its own project", () => {
    const giveUp = vi.fn();
    const view = (opening: Opening | null, slot: string[]) => {
      next.slot = slot;
      return (
        <OpeningContext value={opening}>
          <LiveTasks
            accountId="me"
            projects={[
              { id: A, name: "Projekt A", color: null, personalAreaId: null },
            ]}
            back={{ href: "/suche", label: "Zur Suche" }}
            task={<p>Inhalt der Aufgabe</p>}
          >
            Treffer
          </LiveTasks>
        </OpeningContext>
      );
    };
    const pathname = `/workspaces/v/projekte/${A}/aufgaben/${TASK}`;
    const { rerender } = renderWithTexts(
      view({ pathname, known: { title: "Fundament" }, giveUp }, ["(__SLOT__)"]),
    );
    const opened = sheet();
    expect(opened!.textContent).toContain("Fundament");
    expect(
      screen.getByRole("link", { name: "Projekt A" }).getAttribute("href"),
    ).toBe(`/workspaces/v/projekte/${A}`);
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect(giveUp).toHaveBeenCalledOnce();
    expect(next.router.back).not.toHaveBeenCalled();

    rerender(view(null, pathname.replace("/", "").split("/")));
    expect(sheet()).toBe(opened);
    expect(opened!.textContent).toContain("Inhalt der Aufgabe");
    expect(opened!.textContent).not.toContain("Fundament");
  });

  it("follows the tasks of every project, and of the open one everything", async () => {
    await show(A);
    for (const other of [
      { type: "task_comment" },
      { type: "page", projectId: null },
      { type: "teamspace", projectId: null, teamspaceId: "t" },
    ]) {
      change(other);
    }
    await wait(QUIET_MS);
    expect(next.router.refresh).not.toHaveBeenCalled();
    change({ type: "task_comment", projectId: A });
    await wait(QUIET_MS);
    expect(next.router.refresh).toHaveBeenCalledTimes(1);
    change({});
    await wait(QUIET_MS);
    expect(next.router.refresh).toHaveBeenCalledTimes(2);
  });

  it("replaces the open task with one of any project and closes by going back", async () => {
    await show(A);
    expect(screen.getByRole("link", { name: "Projekt A" })).toHaveProperty(
      "pathname",
      `/workspaces/w/projekte/${A}`,
    );
    act(() => screen.getByText("Andere").click());
    expect(next.router.replace).toHaveBeenCalledWith(
      `/workspaces/w/projekte/${B}/aufgaben/${TASK}`,
      { scroll: false },
    );
    act(() => screen.getByRole("button", { name: "Schließen" }).click());
    expect(next.router.back).toHaveBeenCalledOnce();
  });

  it("stays when a project is lost that nothing of is open or entered", async () => {
    await show(A);
    loseProject(B);
    expect(next.router.refresh).toHaveBeenCalledOnce();
    await wait(QUIET_MS);
    expect(next.router.refresh).toHaveBeenCalledOnce();
    expect(sheet()).not.toBeNull();
    expect(screen.getByText("Andere")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it("goes back to the view and loads it when the project of the open task is lost", async () => {
    enter(A, "Mein Text");
    await show(A);
    loseProject(A);
    expect(screen.queryByText("Inhalt der Aufgabe")).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Nicht mehr verfügbar" }),
    ).toBeTruthy();
    await wait();
    expect(handedOver()).toEqual([{ label: "Titel", text: "Mein Text" }]);
    expect(back).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("popstate"));
    expect(reload).toHaveBeenCalledOnce();
    expect(handedOver()).toEqual([{ label: "Titel", text: "Mein Text" }]);
    expect(sessionStorage.getItem("buketz.unsent:lost-at:me")).toBe(
      window.location.href,
    );
  });

  it("offers what was entered in several lost projects", async () => {
    enter(A, "Eins");
    enter(B, "Zwei");
    await show();
    loseProject(A);
    loseProject(B);
    await wait();
    expect(handedOver().map(({ text }: { text: string }) => text)).toEqual([
      "Eins",
      "Zwei",
    ]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("leaves a task whose project the server does not find any more", async () => {
    await show(A, <LostTask projectId={A} />);
    expect(back).toHaveBeenCalledOnce();
  });

  it("offers after the load what was entered before", async () => {
    sessionStorage.setItem(
      "buketz.unsent:lost:me",
      JSON.stringify([{ label: "Titel", text: "Mein Text" }]),
    );
    await show();
    expect(screen.getByLabelText<HTMLTextAreaElement>("Titel").value).toBe(
      "Mein Text",
    );
    expect(screen.getByText("Andere")).toBeTruthy();
  });
});

describe("LiveTasks without a workspace", () => {
  it("follows nothing until a task is open", () => {
    const made = vi.spyOn(FakeSource.prototype, "addEventListener");
    showAnywhere();
    expect(made).not.toHaveBeenCalled();
    expect(sheet()).toBeNull();
  });

  it("follows the workspace of the open task, but only for that task", async () => {
    showAnywhere({ workspace: "w", project: A });
    expect(sheet()).not.toBeNull();
    expect(screen.getByRole("link", { name: "Projekt A" })).toHaveProperty(
      "pathname",
      `/workspaces/w/projekte/${A}`,
    );
    FakeSource.last.send("cursor");
    await wait(QUIET_MS);
    next.router.refresh.mockClear();
    change({ projectId: B });
    await wait(QUIET_MS);
    expect(next.router.refresh).not.toHaveBeenCalled();
    change({ type: "task_comment", projectId: A });
    await wait(QUIET_MS);
    expect(next.router.refresh).toHaveBeenCalledTimes(1);
  });

  it("follows the tasks of the team for one open in a personal area", async () => {
    showAnywhere({ workspace: "w", project: A }, "area");
    FakeSource.last.send("cursor");
    await wait(QUIET_MS);
    next.router.refresh.mockClear();
    change({ projectId: B });
    await wait(QUIET_MS);
    expect(next.router.refresh).toHaveBeenCalledTimes(1);
  });

  it("replaces the open task with one of another workspace, at its comment", () => {
    showAnywhere({ workspace: "w", project: A });
    act(() => screen.getByText("Andere").click());
    expect(next.router.replace).toHaveBeenCalledWith(
      `/workspaces/v/projekte/${B}/aufgaben/${TASK}?kommentar=c`,
      { scroll: false },
    );
  });
});
