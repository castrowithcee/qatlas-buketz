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
import type { OverviewProject, ProjectMilestone } from "@/lib/projects";
import { setProjectPeriodAction } from "../actions";
import { ProjectActions } from "../project-actions";
import { ProjectMessages } from "../project-controls";
import { DEFAULT_PROJECT_VIEW, type ProjectSource } from "../view-options";
import { projectChart } from "./data";
import { ProjectGantt } from "./project-gantt";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
const actions = vi.hoisted(() => () => ({
  setProjectPeriodAction: vi.fn(),
  addProjectAction: vi.fn(),
  renameProjectAction: vi.fn(),
  archiveProjectAction: vi.fn(),
  setProjectStatusAction: vi.fn(),
  createProjectAction: vi.fn(),
  addTeamspaceAction: vi.fn(),
  renameTeamspaceAction: vi.fn(),
  archiveTeamspaceAction: vi.fn(),
  addBaseAction: vi.fn(),
  renameBaseAction: vi.fn(),
  archiveBaseAction: vi.fn(),
  moveToProjectAction: vi.fn(),
}));
vi.mock("../actions", actions);
vi.mock("../../wissen/actions", actions);
vi.mock("../../bases/actions", actions);
vi.mock("../[projectId]/aufgaben/project-move-actions", actions);
vi.mock("@/lib/db", () => ({ withActingAccount: vi.fn() }));
const change = vi.mocked(setProjectPeriodAction);

beforeAll(() => {
  // happy-dom has no popover API and lays nothing out.
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  vi.useFakeTimers({
    now: new Date("2026-12-22T10:00:00Z"),
    toFake: ["Date"],
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  offerUndo(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const source: ProjectSource = {
  me: "me",
  statuses: [
    { id: "s1", name: "Im Plan", active: true, version: 1, color: "green" },
  ],
  peopleScope: { kind: "search_filter" },
  people: [],
  groups: [],
  fields: [],
};
const project = (id: string, over: Partial<OverviewProject> = {}) =>
  ({
    id,
    name: `Projekt ${id}`,
    archived: false,
    // Who may see it manages the project.
    sharing: "editors",
    version: 3,
    statusId: "s1",
    startDate: "2027-01-04",
    targetDate: "2027-01-08",
    color: "teal",
    progress: { done: 1, total: 4 },
    customFields: {},
    webLinks: [],
    ...over,
  }) as unknown as OverviewProject;

function show(
  projects: OverviewProject[],
  {
    skipWeekends = false,
    milestones = [],
  }: { skipWeekends?: boolean; milestones?: ProjectMilestone[] } = {},
) {
  const page = (shown: OverviewProject[]) => (
    <ProjectActions workspaceId="w" statuses={[]}>
      <ProjectMessages />
      <ProjectGantt
        workspaceId="w"
        path="/workspaces/w/projekte"
        groups={[
          {
            key: "alle",
            name: "Projekte",
            value: null,
            filter: {},
            count: shown.length,
            projects: shown,
            more: false,
          },
        ]}
        source={source}
        options={{ ...DEFAULT_PROJECT_VIEW, skipWeekends }}
        more={[]}
        milestones={milestones}
        timeZone="Europe/Berlin"
        scale="weeks"
      />
      <UndoHost />
    </ProjectActions>
  );
  const { rerender } = render(page(projects));
  return { update: (next: OverviewProject[]) => rerender(page(next)) };
}
const bar = (id: string) =>
  screen.getByRole("link", { name: new RegExp(`^Projekt ${id}, \\d`) });
async function press(id: string, key: string, shiftKey = false) {
  fireEvent.keyDown(bar(id), { key, shiftKey });
  await act(async () => {
    fireEvent.blur(bar(id));
  });
}
const conflict = {
  status: "refused",
  message: "Inzwischen geändert.",
} as const;

describe("the projects on a time axis", () => {
  it("tells dates, status, progress and milestones, and draws how much is done", () => {
    show([project("a")], {
      milestones: [{ projectId: "a", title: "Freigabe", day: "2027-01-06" }],
    });
    expect(bar("a").textContent).toContain(
      "04.01.2027 bis 08.01.2027, Status: Im Plan, 1 von 4 erledigt, Meilensteine: Freigabe am 06.01.2027",
    );
    const share = document.querySelector<HTMLElement>("[data-gantt-share]")!;
    expect(share.style.width).toBe("25%");
    expect(document.querySelectorAll("[data-gantt-milestone]")).toHaveLength(1);
    // Nothing waits for a project.
    expect(document.querySelector('[data-gantt-part="link"]')).toBeNull();
    expect(
      screen.getByText("Balken ziehen verschiebt den Zeitraum."),
    ).toBeTruthy();
  });

  it("stands on one day without a beginning, and has no bar without a target", () => {
    const { rows } = projectChart(
      [
        project("a", { startDate: null }),
        project("b", { targetDate: null }),
        project("c"),
      ],
      [{ projectId: "b", title: "Weit", day: "2035-01-01" }],
      "Europe/Berlin",
    );
    expect(rows.a!.bar!.length).toBe(1);
    expect(rows.b).toMatchObject({ bar: null, milestones: [] });
    expect(rows.c!.bar!.length).toBe(5);
  });

  it("holds a hundred projects", () => {
    show(Array.from({ length: 100 }, (_, at) => project(`n${at}`)));
    expect(document.querySelectorAll("[data-gantt-bar]")).toHaveLength(100);
  });
});

describe("changing when a project begins and ends", () => {
  it("moves the whole bar or its end by keys, and takes it back", async () => {
    change.mockResolvedValue({ status: "changed", message: "Ja.", version: 4 });
    show([project("a")]);
    await press("a", "ArrowRight");
    expect(change).toHaveBeenLastCalledWith("a", 3, {
      startDate: "2027-01-05",
      targetDate: "2027-01-09",
    });
    // Builds on the change before, which the page does not show yet.
    await press("a", "ArrowRight", true);
    expect(change).toHaveBeenLastCalledWith("a", 4, {
      targetDate: "2027-01-10",
    });
    await act(async () => {
      // Each change keeps its own way back, the newest comes first.
      fireEvent.click(
        screen.getAllByRole("button", { name: "Rückgängig" })[0]!,
      );
    });
    expect(change).toHaveBeenLastCalledWith("a", 4, {
      startDate: "2027-01-05",
      targetDate: "2027-01-09",
    });
  });

  it("leaves the weekend where the view skips it", async () => {
    change.mockResolvedValue({ status: "changed", message: "Ja.", version: 4 });
    show([project("a")], { skipWeekends: true });
    await press("a", "ArrowRight");
    expect(change).toHaveBeenLastCalledWith("a", 3, {
      startDate: "2027-01-05",
      targetDate: "2027-01-11",
    });
  });

  it("puts a refused bar back and says why", async () => {
    change.mockResolvedValue(conflict);
    show([project("a")]);
    const before = bar("a").style.left;
    await press("a", "ArrowRight");
    expect(bar("a").style.left).toBe(before);
    expect(screen.getByText("Inzwischen geändert.")).toBeTruthy();
  });

  it("offers nothing to who does not manage the project", async () => {
    show([
      project("a", { sharing: null }),
      project("b", { sharing: null, startDate: null, targetDate: null }),
    ]);
    await press("a", "ArrowRight");
    expect(change).not.toHaveBeenCalled();
    expect(document.querySelector("[data-gantt-part]")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Termin setzen/ })).toBeNull();
    expect(screen.getByText("Ohne Zeitraum")).toBeTruthy();
    expect(
      screen.queryByRole("menuitem", { name: "Zeitraum ändern", hidden: true }),
    ).toBeNull();
  });

  it("sets it in a sheet, which stays open when it is refused", async () => {
    show([project("a", { startDate: null, targetDate: null })]);
    fireEvent.click(
      screen.getByRole("button", { name: "Termin setzen: Projekt a" }),
    );
    const sheet = await screen.findByRole("dialog");
    const enter = (label: string, value: string) =>
      fireEvent.change(dateInputOf(within(sheet).getByLabelText(label)), {
        target: { value },
      });
    const save = () =>
      act(async () => {
        fireEvent.submit(sheet.querySelector("form")!);
      });
    enter("Beginn", "2027-02-10");
    enter("Zieltermin", "2027-02-01");
    change.mockResolvedValueOnce({
      status: "refused",
      message: "Der Zieltermin liegt vor dem Beginn.",
    });
    await save();
    expect(
      within(sheet).getByText("Der Zieltermin liegt vor dem Beginn."),
    ).toBeTruthy();

    // Somebody else changed the project: what is stored is named, and sending again counts.
    change.mockResolvedValueOnce({
      ...conflict,
      current: { startDate: "2027-01-01", targetDate: null, version: 7 },
    });
    enter("Zieltermin", "2027-02-20");
    await save();
    expect(within(sheet).getByText(/Beginn: 01\.01\.2027/)).toBeTruthy();
    change.mockResolvedValueOnce({
      status: "changed",
      message: "Ja.",
      version: 8,
    });
    await save();
    expect(change).toHaveBeenLastCalledWith("a", 7, {
      startDate: "2027-02-10",
      targetDate: "2027-02-20",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
