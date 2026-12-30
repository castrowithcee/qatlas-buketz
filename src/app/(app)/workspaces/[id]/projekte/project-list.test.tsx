// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { DisplayContext } from "@/app/_ui/display-context";
import type { OverviewProject } from "@/lib/projects";
import {
  addProjectAction,
  renameProjectAction,
  setProjectStatusAction,
} from "./actions";
import type { ListedProjects } from "./data";
import { ProjectActions } from "./project-actions";
import { ProjectBoard } from "./project-board";
import {
  NewProjectButton,
  NoProjects,
  ProjectMessages,
} from "./project-controls";
import { ProjectTable } from "./project-table";
import {
  DEFAULT_PROJECT_VIEW,
  projectDisplay,
  type ProjectSource,
} from "./view-options";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
// The sidebar, whose parts the menus share, imports the actions of both places.
const actions = vi.hoisted(() => () => ({
  addProjectAction: vi.fn(),
  renameProjectAction: vi.fn(),
  archiveProjectAction: vi.fn(),
  setProjectStatusAction: vi.fn(),
  createProjectAction: vi.fn(),
  addTeamspaceAction: vi.fn(),
  renameTeamspaceAction: vi.fn(),
  archiveTeamspaceAction: vi.fn(),
}));
vi.mock("./actions", actions);
vi.mock("../wissen/actions", actions);
vi.mock("@/lib/db", () => ({ withActingAccount: vi.fn() }));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  vi.mocked(addProjectAction).mockReset();
  vi.mocked(renameProjectAction).mockReset();
  vi.mocked(setProjectStatusAction).mockReset();
});
vi.mock("@/app/(app)/workspaces/[id]/bases/actions", () => ({
  addBaseAction: vi.fn(),
  renameBaseAction: vi.fn(),
  archiveBaseAction: vi.fn(),
}));

afterEach(cleanup);

const status = (id: string, name: string, active = true) => ({
  id,
  name,
  active,
  version: 1,
  color: "green" as const,
});
const source: ProjectSource = {
  me: "me",
  statuses: [status("s1", "Im Plan"), status("s2", "Alt", false)],
  peopleScope: { kind: "search_filter" },
  people: [],
  groups: [],
  fields: [],
};

const project = (over: Partial<OverviewProject> = {}): OverviewProject => ({
  id: "p",
  workspaceId: "w",
  personalAreaId: null,
  name: "Relaunch",
  code: "REL",
  hidesShortIds: false,
  archived: false,
  customFields: {},
  sharing: "editors",
  historyAccess: "editors",
  responsibleGroup: null,
  version: 3,
  roleName: null,
  statusId: "s1",
  leadId: "a",
  lead: { id: "a", name: "Miriam Vogt" },
  startDate: null,
  targetDate: "2999-02-26",
  color: null,
  description: "",
  webLinks: [],
  progress: { done: 2, total: 9 },
  instructionsVersion: null,
  ...over,
});
/** Without the setting of who shares, the account does not manage the project. */
const foreign = { sharing: null, historyAccess: null };

const group = (
  key: string,
  name: string,
  projects: OverviewProject[],
): ListedProjects => ({
  key,
  name,
  value: key === "ohne" ? null : key,
  filter: {},
  count: projects.length,
  projects,
  more: false,
});
const list = (groups: ListedProjects[]) => ({
  workspaceId: "w",
  path: "/workspaces/w/projekte",
  groups,
  source,
  options: DEFAULT_PROJECT_VIEW,
  more: [],
});

const show = (content: ReactNode) =>
  render(
    <ProjectActions
      workspaceId="w"
      statuses={[
        { id: "s1", name: "Im Plan" },
        { id: "s3", name: "Gefährdet" },
      ]}
    >
      <NewProjectButton choice={null} />
      <ProjectMessages />
      {content}
    </ProjectActions>,
  );
const table = (projects: OverviewProject[]) =>
  show(<ProjectTable {...list([group("alle", "Projekte", projects)])} />);
function tableWithDisplay() {
  const onChange = vi.fn();
  show(
    <DisplayContext
      value={{
        choices: projectDisplay(source),
        options: DEFAULT_PROJECT_VIEW,
        onChange,
      }}
    >
      <ProjectTable {...list([group("alle", "Projekte", [project()])])} />
    </DisplayContext>,
  );
  return { onChange };
}
const board = (projects: OverviewProject[]) =>
  show(
    <ProjectBoard
      {...list([
        group("s1", "Im Plan", projects),
        group("s2", "Alt (deaktiviert)", [project({ id: "q", name: "Alt" })]),
        group("ohne", "Ohne Status", []),
      ])}
    />,
  );
const items = (name = "Relaunch") =>
  within(
    screen.getByRole("menu", {
      name: `Aktionen für Projekt ${name}`,
      hidden: true,
    }),
  );
const choose = (role: string, name: string) =>
  fireEvent.click(items().getByRole(role, { name, hidden: true }));

describe("the table of projects", () => {
  it("shows state, lead, progress and target date, and a line for the phone", () => {
    table([project()]);
    expect(
      screen.getByRole("link", {
        name: /^Relaunch\s*2 von 9 erledigt, bis 26\. Feb\. 2999$/,
      }),
    ).toBeTruthy();
    const cells = screen.getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells.slice(0, 4)).toEqual([
      "Im Plan",
      "MVMiriam Vogt",
      "2 von 9 erledigt",
      "26.02.2999",
    ]);
  });

  it("sorts by its headings", () => {
    const { onChange } = tableWithDisplay();
    expect(
      screen
        .getByRole("columnheader", { name: "Name" })
        .getAttribute("aria-sort"),
    ).toBe("ascending");
    const menu = within(
      screen.getByRole("menu", { name: "Spalte Zieltermin", hidden: true }),
    );
    fireEvent.click(
      menu.getByRole("menuitemcheckbox", {
        name: "Absteigend sortieren",
        hidden: true,
      }),
    );
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_PROJECT_VIEW,
      sort: "zieltermin",
      descending: true,
    });
  });

  it("names what is missing and overdue", () => {
    table([
      project({
        statusId: null,
        lead: null,
        targetDate: "2020-01-02",
        progress: { done: 0, total: 0 },
      }),
    ]);
    const cells = screen.getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells.slice(0, 4)).toEqual([
      "–Ohne Wert",
      "–Ohne Wert",
      "Keine Aufgaben",
      "02.01.2020, überfällig",
    ]);
  });
});

describe("changing a project", () => {
  it("offers nothing to change to who does not manage it", () => {
    table([project(foreign)]);
    expect(
      items()
        .getAllByRole("menuitem", { hidden: true })
        .map((item) => item.textContent),
    ).toEqual([
      "Link kopieren",
      "Einstellungen",
      "Beobachten",
      "Stummschalten",
    ]);
    cleanup();
    const { container } = board([project(foreign)]);
    expect(container.querySelector('[data-drag-item="p"]')).toBeNull();
    expect(
      container.querySelectorAll("li:not([data-drag-item]) [data-drag-handle]"),
    ).toHaveLength(0);
  });

  it("lets a manager drag a card onto active columns only", () => {
    const { container } = board([project()]);
    expect(container.querySelector('[data-drag-item="p"]')).toBeTruthy();
    expect(
      [...container.querySelectorAll("[data-drag-list]")].map((one) =>
        one.getAttribute("data-drag-list"),
      ),
    ).toEqual(["s1", "ohne"]);
  });

  it("changes the status by the menu and says what was refused", async () => {
    vi.mocked(setProjectStatusAction).mockResolvedValue({
      tone: "error",
      message: "Das Projekt wurde inzwischen geändert.",
    });
    table([project()]);
    choose("menuitem", "Status ändern");
    expect(
      items()
        .getByRole("menuitemradio", { name: "Im Plan", hidden: true })
        .getAttribute("aria-checked"),
    ).toBe("true");
    choose("menuitemradio", "Ohne Status");
    expect(setProjectStatusAction).toHaveBeenCalledWith("p", 3, null);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "inzwischen geändert",
    );
  });

  it("renames in place on the version it was opened with", async () => {
    vi.mocked(renameProjectAction).mockResolvedValue(null);
    table([project()]);
    choose("menuitem", "Umbenennen");
    const input = screen.getByRole("textbox", { name: "Name des Projekts" });
    fireEvent.change(input, { target: { value: "Neu" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    const form = vi.mocked(renameProjectAction).mock.calls[0]![1];
    expect(Object.fromEntries(form)).toEqual({
      projectId: "p",
      version: "3",
      name: "Neu",
    });
  });
});

describe("a new project", () => {
  const NAME = "Name des neuen Projekts";
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "Projekt" }));

  it("is a row with an open name, created on Enter and linked", async () => {
    vi.mocked(addProjectAction).mockResolvedValue({
      status: "created",
      id: "n",
      name: "Messe",
      version: 1,
    });
    table([project()]);
    open();
    const input = screen.getByRole("textbox", { name: NAME });
    expect(input.closest('[role="row"]')).toBeTruthy();
    fireEvent.change(input, { target: { value: "Messe" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(
      (await screen.findByRole("link", { name: "Öffnen" })).getAttribute(
        "href",
      ),
    ).toBe("/workspaces/w/projekte/n");
    expect(addProjectAction).toHaveBeenCalledWith("w", "Messe");
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: NAME })).toBeNull(),
    );
  });

  it("is dropped with Escape", () => {
    board([project()]);
    open();
    const input = screen.getByRole("textbox", { name: NAME });
    expect(input.closest("section")!.id).toBe("spalte-ohne");
    fireEvent.change(input, { target: { value: "Messe" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(addProjectAction).not.toHaveBeenCalled();
  });

  it("gets its column back when a filter leaves that out", () => {
    show(<ProjectBoard {...list([group("s1", "Im Plan", [project()])])} />);
    expect(screen.queryByRole("heading", { name: "Ohne Status" })).toBeNull();
    open();
    expect(screen.getByRole("heading", { name: "Ohne Status" })).toBeTruthy();
  });

  it("is offered as the first one only to who may create it", () => {
    show(<NoProjects canCreate />);
    expect(screen.getByText("Womit fangt ihr an?")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Erstes Projekt anlegen" }),
    );
    expect(screen.getByRole("textbox", { name: NAME })).toBeTruthy();
    cleanup();
    show(<NoProjects canCreate={false} />);
    expect(screen.queryByText("Erstes Projekt anlegen")).toBeNull();
  });

  it("still gets its name while the page offers what to begin with", () => {
    show(<NoProjects canCreate isTold />);
    expect(screen.queryByText("Womit fangt ihr an?")).toBeNull();
    open();
    expect(screen.getByRole("textbox", { name: NAME })).toBeTruthy();
  });
});
