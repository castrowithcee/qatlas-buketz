import { describe, expect, it } from "vitest";
import { activeFilters } from "@/app/_ui/display-options";
import type { ProjectGroup } from "@/lib/projects";
import {
  DEFAULT_PROJECT_VIEW,
  fixedProjectViews,
  moreProjectsQuery,
  projectDisplay,
  projectGrouping,
  projectGroups,
  projectQuery,
  projectViewQuery,
  readProjectView,
  sortQuery,
  withArchived,
  withoutFilters,
  type ProjectSource,
} from "./view-options";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ME = id(1);
const entry = (n: number, name: string, active = true) => ({
  id: id(n),
  name,
  color: "gray" as const,
  active,
  version: 1,
});
const field = (
  n: number,
  type: ProjectSource["fields"][number]["type"],
  options: ProjectSource["fields"][number]["options"] = [],
) => ({ fieldId: id(n), name: type, type, archived: false, options });

const source: ProjectSource = {
  me: ME,
  statuses: [
    entry(10, "Im Plan"),
    entry(11, "Gefährdet"),
    entry(12, "Alt", false),
  ],
  people: [
    { id: ME, name: "Ada" },
    { id: id(2), name: "Bo" },
  ],
  groups: [{ id: id(30), name: "Vertrieb" }],
  fields: [
    field(50, "number"),
    field(51, "single_select", [entry(60, "Nord")]),
    field(52, "person"),
  ],
};
const f = (n: number) => `feld.${id(n)}`;
const read = (query: string) =>
  readProjectView(new URLSearchParams(query), source);
const queryOf = (query: string) => projectQuery(read(query), source);

describe("the address of the project overview", () => {
  it("shows all projects by name without the archived ones by default", () => {
    expect(read("")).toEqual(DEFAULT_PROJECT_VIEW);
    expect(projectViewQuery(DEFAULT_PROJECT_VIEW)).toBe("");
    expect(queryOf("")).toEqual({
      filter: { archive: "active" },
      sort: "name",
      descending: false,
    });
  });

  it("writes stably and reads the same again", () => {
    const query =
      `?darstellung=kanban&gruppe=leitung&sortierung=fortschritt&richtung=ab` +
      `&felder=links&felder=${f(51)}&leitung=ich&beteiligt=${id(2)}` +
      `&zieltermin=ohne&zeige=archivierte&${f(50)}=3`;
    expect(projectViewQuery(read(query))).toBe(query);
  });

  it("passes over what is invalid or not visible", () => {
    expect(
      read(
        `gruppe=beteiligt&sortierung=links&status=${id(99)}&leitung=${id(99)}` +
          `&beteiligt=niemand&verantwortlich=${id(99)}&zieltermin=2026-02-30` +
          `&zeige=alles&felder=x&darstellung=liste&feld.${id(99)}=1&ansicht=x`,
      ),
    ).toEqual(DEFAULT_PROJECT_VIEW);
  });

  it("maps the filters", () => {
    expect(
      queryOf(
        `status=${id(10)}&status=ohne&leitung=ich&leitung=niemand&beteiligt=ich` +
          `&verantwortlich=${id(30)}&verantwortlich=ohne&zieltermin=2026-03-01` +
          `&zeige=nur-archivierte&${f(51)}=${id(60)}&${f(52)}=ich`,
      ).filter,
    ).toEqual({
      archive: "archived",
      status: [id(10), null],
      lead: [ME, null],
      member: [ME],
      responsibleGroup: [id(30), null],
      targetDate: { until: "2026-03-01" },
      customFields: { [id(51)]: [id(60)], [id(52)]: [ME] },
    });
    expect(queryOf("zeige=archivierte").filter).toEqual({ archive: "all" });
    expect(queryOf("zieltermin=ueberfaellig").filter.targetDate).toBe(
      "overdue",
    );
    expect(queryOf("zieltermin=ohne").filter.targetDate).toBe("none");
  });

  it("names the filters with their values", () => {
    const { filters } = read("leitung=niemand&zieltermin=2026-03-01");
    expect(
      activeFilters(filters, projectDisplay(source).filters).map(
        ({ name, values }) => `${name}: ${values}`,
      ),
    ).toEqual(["Leitung: Ohne Leitung", "Zieltermin: bis 01.03.2026"]);
  });

  it("sorts and groups by all that is offered", () => {
    const { sorts, groups } = projectDisplay(source);
    expect(sorts.map((sort) => queryOf(`sortierung=${sort.id}`).sort)).toEqual([
      "name",
      "status",
      "lead",
      "progress",
      "targetDate",
      { fieldId: id(50) },
      { fieldId: id(51) },
      { fieldId: id(52) },
    ]);
    expect(
      groups.map((group) =>
        projectGrouping(read(`gruppe=${group.id}`), source),
      ),
    ).toEqual([
      "status",
      "status",
      "lead",
      "responsibleGroup",
      { fieldId: id(51) },
      { fieldId: id(52) },
    ]);
  });
});

describe("the fixed views", () => {
  it("are the table by name and the board by target date", () => {
    const [all, byStatus] = fixedProjectViews("/p");
    expect(all).toMatchObject({ href: "/p", presentation: "table" });
    expect(byStatus!.href).toBe(
      "/p?darstellung=kanban&sortierung=zieltermin&ansicht=stand",
    );
    // Opened again it is the same view, so nothing differs.
    const query = byStatus!.href.slice("/p?".length);
    expect(projectViewQuery(read(query))).toBe(`?${query}`);
  });
});

describe("the links", () => {
  it("sort by a column and turn the order round", () => {
    expect(sortQuery(read(""), source, "zieltermin")).toBe(
      "?sortierung=zieltermin",
    );
    expect(sortQuery(read(""), source, "name")).toBe("?richtung=ab");
    expect(
      sortQuery(read("sortierung=status&richtung=ab"), source, "status"),
    ).toBe("?sortierung=status");
    expect(sortQuery(read(""), source, "links")).toBeNull();
  });

  it("keep the display beside another page of a group or other filters", () => {
    const options = read(`gruppe=status&leitung=ich`);
    expect(moreProjectsQuery(options, ["a"], "a")).toBe(
      "?mehr=a&mehr=a&gruppe=status&leitung=ich",
    );
    expect(withoutFilters(options)).toBe("?gruppe=status");
    expect(withArchived(options)).toBe("?gruppe=status&zeige=archivierte");
  });
});

describe("the groups", () => {
  const groups = (query: string, counts: ProjectGroup[] = []) =>
    projectGroups(read(query), source, counts);

  it("follow the catalog, with those without a status last", () => {
    expect(
      groups("gruppe=status", [{ value: null, count: 2 }]).map((g) => [
        g.key,
        g.name,
        g.count,
        g.filter.status,
      ]),
    ).toEqual([
      [id(10), "Im Plan", 0, [id(10)]],
      [id(11), "Gefährdet", 0, [id(11)]],
      ["ohne", "Ohne Status", 2, [null]],
    ]);
  });

  it("show a deactivated status only while it is used", () => {
    expect(
      groups("gruppe=status", [{ value: id(12), count: 1 }]).map((g) => g.name),
    ).toContain("Alt (deaktiviert)");
  });

  it("leave out what the filter excludes, and keep the rest of the filter", () => {
    expect(groups("gruppe=leitung&leitung=ich&zieltermin=ohne")).toMatchObject([
      { name: "Ada", filter: { lead: [ME], targetDate: "none" } },
    ]);
    expect(groups(`gruppe=${f(51)}`).map((g) => g.filter.customFields)).toEqual(
      [{ [id(51)]: [id(60)] }, { [id(51)]: [null] }],
    );
  });

  it("are one without a grouping", () => {
    expect(
      groups("", [
        { value: id(10), count: 2 },
        { value: null, count: 1 },
      ]),
    ).toMatchObject([{ key: "alle", count: 3 }]);
  });
});
