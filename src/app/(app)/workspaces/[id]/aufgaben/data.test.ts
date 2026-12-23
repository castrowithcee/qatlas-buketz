import { describe, expect, it, vi } from "vitest";
import { givenViews } from "@/lib/views/my-tasks";
import {
  groupingOf,
  readView,
  taskQuery,
  viewGroups,
  type ViewSource,
} from "../projekte/[projectId]/aufgaben/view-options";
import { myViewItems, openDisplay, orderProjects } from "./data";

vi.mock("@/lib/db", () => ({ withActingAccount: vi.fn() }));

const ME = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const WORKSPACE = "33333333-3333-4333-8333-333333333333";
const source: ViewSource = {
  me: ME,
  acrossProjects: true,
  statuses: [],
  types: [],
  labels: [],
  sections: [],
  people: [],
  projects: [{ id: PROJECT, name: "P" }],
  fields: [],
};
const read = (query: string) => readView(new URLSearchParams(query), source);
const filterOf = (query: string) => taskQuery(read(query), source).filter;

describe("the filters of the own tasks", () => {
  it("always ask for the account, whatever the address says", () => {
    expect(filterOf("zustaendig=niemand")).toEqual({
      statusCategory: ["open"],
      assignee: [ME],
    });
    expect(read("gruppe=zustaendig").group).toBe("keine");
  });

  it("narrow to projects and due dates, ignoring unknown ones", () => {
    expect(
      filterOf(
        `projekt=${PROJECT}&projekt=${ME}&faellig=heute-morgen&faellig=ohne`,
      ),
    ).toMatchObject({ project: [PROJECT], due: ["soon", "none"] });
  });

  it("can show the closed ones alone", () => {
    expect(filterOf("zeige=nur-abgeschlossene").statusCategory).toEqual([
      "done",
      "discarded",
    ]);
    expect(
      filterOf("zeige=nur-abgeschlossene&zeige=erledigt").statusCategory,
    ).toEqual(["done"]);
  });
});

describe("the groups of the own tasks", () => {
  it("are those of the deadline that hold tasks, past last", () => {
    const options = read("gruppe=deadline&faellig=ueberfaellig&faellig=ohne");
    expect(groupingOf(options, source)).toBe("due");
    const groups = viewGroups(options, source, [
      { value: "none", count: 2 },
      { value: "overdue", count: 1 },
    ]);
    expect(groups.map(({ name, filter }) => [name, filter.due])).toEqual([
      ["Überfällig", ["overdue"]],
      ["Ohne Deadline", ["none"]],
    ]);
  });

  it("can be the projects, also as columns of the board", () => {
    const options = read("gruppe=projekt&spalten=projekt");
    expect(options.columns).toBe("projekt");
    expect(groupingOf(options, source)).toBe("project");
    expect(viewGroups(options, source, [])).toMatchObject([
      { name: "P", filter: { project: [PROJECT] } },
    ]);
  });
});

describe("the given views", () => {
  const actor = { accountId: ME };
  const views = givenViews(actor, WORKSPACE);
  const items = myViewItems(views, "/w", source);
  const open = (query: string) =>
    openDisplay(new URLSearchParams(query), items, source);

  it("keep their ids and leave nothing out", () => {
    expect(views.map(({ name }) => name)).toEqual([
      "Offen",
      "Abgeschlossen",
      "Nach Projekt",
      "Alle",
    ]);
    expect(givenViews(actor, WORKSPACE)).toEqual(views);
    expect(givenViews({ accountId: PROJECT }, WORKSPACE)[0]!.id).not.toBe(
      views[0]!.id,
    );
    expect(items.flatMap(({ item }) => item.ignored)).toEqual([]);
    expect(
      items.map(({ options }) => taskQuery(options, source).filter),
    ).toMatchObject([
      { statusCategory: ["open"] },
      { statusCategory: ["done", "discarded"] },
      { statusCategory: ["open"] },
      { assignee: [ME] },
    ]);
  });

  it("open the first one without or with an unknown view", () => {
    for (const query of ["", `ansicht=${PROJECT}&gruppe=status`]) {
      expect(open(query)).toMatchObject({
        view: views[0]!.id,
        group: "deadline",
        presentation: "list",
      });
    }
    expect(open(`ansicht=${views[3]!.id}`).presentation).toBe("table");
    expect(open("gruppe=status")).toMatchObject({
      view: views[0]!.id,
      group: "status",
    });
  });
});

describe("the project a task is opened in", () => {
  it("is one the actor may edit in and never one that is not shown", () => {
    const known = [
      { id: "a", canEdit: false },
      { id: "b", canEdit: true },
    ].map((one) => ({ ...one, name: one.id, members: [], fieldIds: [] }));
    expect(
      orderProjects([{ id: "archived" }, { id: "a" }, { id: "b" }], known),
    ).toEqual([{ id: "b" }, { id: "a" }]);
  });
});
