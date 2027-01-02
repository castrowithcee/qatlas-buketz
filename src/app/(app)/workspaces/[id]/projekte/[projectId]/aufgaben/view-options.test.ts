import { describe, expect, it } from "vitest";
import { activeFilters, toSearchParams } from "@/app/_ui/display-options";
import {
  columnChoices,
  defaultColumns,
  DEFAULT_VIEW,
  filterGroups,
  groupChoices,
  groupingOf,
  hiddenStatuses,
  moreQuery,
  readView,
  sortChoices,
  taskQuery,
  unknownFilters,
  viewGroups,
  viewQuery,
  type ViewSource,
} from "./view-options";
import type { TaskGroup } from "@/lib/tasks";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ME = id(1);
const OTHER = id(2);
const entry = (n: number, name: string, active = true) => ({
  id: id(n),
  name,
  color: "gray" as const,
  icon: null,
  active,
  version: 1,
});
const field = (
  n: number,
  type: ViewSource["fields"][number]["type"],
  options: ViewSource["fields"][number]["options"] = [],
  archived = false,
) => ({
  fieldId: id(n),
  name: type,
  description: "",
  type,
  archived,
  options,
});

const source: ViewSource = {
  me: ME,
  statuses: [
    { ...entry(10, "Offen"), category: "open" },
    { ...entry(11, "Fertig"), category: "done" },
    { ...entry(12, "Alt", false), category: "open" },
  ],
  types: [entry(20, "Fehler")],
  labels: [entry(30, "UI")],
  sections: [{ id: id(40), name: "Start" }],
  peopleScope: { kind: "search_filter" },
  people: [
    { id: ME, name: "Ada" },
    { id: OTHER, name: "Bo" },
  ],
  fields: [
    field(50, "text"),
    field(51, "number"),
    field(52, "date"),
    field(53, "checkbox"),
    field(54, "single_select", [entry(60, "A"), entry(61, "B", false)], true),
    field(55, "multi_select", [entry(62, "C")]),
    field(56, "person"),
  ],
};
const f = (n: number) => `feld.${id(n)}`;
const read = (query: string) => readView(new URLSearchParams(query), source);
const filterOf = (query: string) => taskQuery(read(query), source).filter;

describe("address", () => {
  it("has the default display without parameters and hides closed tasks", () => {
    expect(read("")).toEqual(DEFAULT_VIEW);
    expect(taskQuery(DEFAULT_VIEW, source)).toEqual({
      filter: { statusCategory: ["open"] },
      sort: "position",
      descending: false,
    });
    expect(viewQuery(DEFAULT_VIEW)).toBe("");
  });

  it("writes stably, keeps foreign parameters and reads the same again", () => {
    const view = read(
      `x=1&prioritaet=high&richtung=ab&sortierung=${f(51)}&gruppe=status` +
        `&zustaendig=niemand&zustaendig=ich&gruppe=typ&${f(50)}=a%2Cb&${f(50)}=`,
    );
    const query = viewQuery(view, new URLSearchParams("x=1&status=old"));
    expect(query).toBe(
      `?x=1&gruppe=status&sortierung=${f(51)}&richtung=ab` +
        `&zustaendig=ich&zustaendig=niemand&prioritaet=high` +
        `&${f(50)}=&${f(50)}=a%2Cb`,
    );
    expect(viewQuery(read(query.slice(1)), new URLSearchParams(query))).toBe(
      query,
    );
    expect(viewQuery(DEFAULT_VIEW, new URLSearchParams(query))).toBe("?x=1");
  });

  it("ignores what is invalid or not visible", () => {
    expect(
      read(
        `gruppe=${f(50)}&sortierung=feld.${id(99)}&richtung=auf&status=${id(99)}` +
          `&zustaendig=${id(99)}&prioritaet=huge&deadline=2026-02-30&blockiert=x` +
          `&feld.${id(99)}=1&${f(51)}=&${f(51)}=eins&${f(53)}=true&${f(54)}=x`,
      ),
    ).toEqual(DEFAULT_VIEW);
  });

  it("keeps the columns of the board beside the groups of the list", () => {
    const view = read("spalten=abschnitt&gruppe=typ");
    expect(view).toMatchObject({ columns: "abschnitt", group: "typ" });
    expect(viewQuery(view)).toBe("?gruppe=typ&spalten=abschnitt");
    expect(read("spalten=typ").columns).toBe("status");
  });

  it("asks for one more page of a group", () => {
    expect(moreQuery(read("gruppe=typ"), ["a"], "a")).toBe(
      "?mehr=a&mehr=a&gruppe=typ",
    );
  });

  it("names the calendar, which keeps its month out of the options", () => {
    const view = read("darstellung=kalender&monat=2027-02&tag=2027-02-03");
    expect(view).toEqual({ ...DEFAULT_VIEW, presentation: "calendar" });
    expect(viewQuery(view, new URLSearchParams("monat=2027-02"))).toBe(
      "?monat=2027-02&darstellung=kalender",
    );
  });

  it("names the Gantt chart with what moving a task there does", () => {
    const query =
      "?darstellung=gantt&gruppe=status&abhaengige=ueberschneidung&wochenenden=ohne";
    const view = read(query);
    expect(view).toEqual({
      ...DEFAULT_VIEW,
      presentation: "gantt",
      group: "status",
      rule: "overlap",
      skipWeekends: true,
    });
    expect(viewQuery(view)).toBe(query);
    expect(viewQuery(view, new URLSearchParams(query))).toBe(query);
    expect(read("abhaengige=abstand").rule).toBe("gap");
    // What is the default, or no value at all, says nothing.
    expect(read("abhaengige=none&wochenenden=mit")).toEqual(DEFAULT_VIEW);
    expect(
      viewQuery({ ...DEFAULT_VIEW, rule: "none", skipWeekends: false }),
    ).toBe("");
  });

  it("takes the searchParams of a page", () => {
    expect(
      toSearchParams({ a: ["1", "2"], b: "3", c: undefined }).toString(),
    ).toBe("a=1&a=2&b=3");
  });
});

describe("filter", () => {
  it("maps the built-in filters", () => {
    expect(
      filterOf(
        `zustaendig=ich&zustaendig=niemand&zustaendig=${ME}&typ=ohne` +
          `&typ=${id(20)}&etikett=${id(30)}&prioritaet=urgent&prioritaet=low` +
          `&deadline=2026-03-01&blockiert=nein&inarbeit=ja&zeige=erledigt`,
      ),
    ).toEqual({
      statusCategory: ["open", "done"],
      assignee: [ME, null],
      type: [null, id(20)],
      label: [id(30)],
      priority: ["low", "urgent"],
      deadline: { until: "2026-03-01" },
      blocked: false,
      claimed: true,
    });
    expect(filterOf("deadline=ueberfaellig").deadline).toBe("overdue");
    expect(filterOf("deadline=ohne").deadline).toBe("none");
    expect(filterOf("zeige=erledigt&zeige=verworfen")).toEqual({});
  });

  it("shows the tasks of a chosen status of any category", () => {
    expect(filterOf(`status=${id(11)}`)).toEqual({ status: [id(11)] });
  });

  it("maps fields, archived ones and deactivated options included", () => {
    expect(
      filterOf(
        `${f(50)}=ohne&${f(50)}=&${f(51)}=1.50&${f(52)}=2026-01-02` +
          `&${f(53)}=nein&${f(53)}=ohne&${f(54)}=${id(61)}&${f(55)}=${id(62)}` +
          `&${f(56)}=ich&${f(56)}=niemand`,
      ).customFields,
    ).toEqual({
      [id(50)]: ["ohne", null],
      [id(51)]: [1.5],
      [id(52)]: ["2026-01-02"],
      [id(53)]: [false, null],
      [id(54)]: [id(61)],
      [id(55)]: [id(62)],
      [id(56)]: [ME, null],
    });
  });

  it("names the filtered fields with their values", () => {
    const view = read(`zustaendig=ich&deadline=2026-03-01&${f(54)}=${id(61)}`);
    expect(
      activeFilters(view.filters, filterGroups(source)).map(
        (a) => `${a.name}: ${a.values}`,
      ),
    ).toEqual([
      "Zuständig: Ich",
      "Deadline: bis 01.03.2026",
      "single_select (archiviert): B (deaktiviert)",
    ]);
  });
});

describe("hidden statuses", () => {
  it("are the active ones the default display leaves out", () => {
    expect(hiddenStatuses(read("zustaendig=ich"), source)).toEqual([
      { id: id(11), query: "?zeige=erledigt&zustaendig=ich" },
    ]);
    expect(hiddenStatuses(read("zeige=erledigt"), source)).toEqual([]);
    expect(hiddenStatuses(read(`status=${id(10)}`), source)).toEqual([]);
  });
});

describe("sort and grouping", () => {
  it("offers all of them and maps them", () => {
    expect(sortChoices(source).map((c) => c.id)).toEqual([
      "reihenfolge",
      "prioritaet",
      "deadline",
      "angelegt",
      "geaendert",
      ...source.fields.map((x) => `feld.${x.fieldId}`),
    ]);
    expect(groupChoices(source).map((c) => c.id)).toEqual([
      "keine",
      "abschnitt",
      "status",
      "zustaendig",
      "prioritaet",
      "typ",
      f(53),
      f(54),
      f(56),
    ]);
    expect(taskQuery(read(`sortierung=${f(50)}`), source).sort).toEqual({
      fieldId: id(50),
    });
    expect(taskQuery(read("sortierung=geaendert"), source).sort).toBe(
      "updatedAt",
    );
    expect(groupingOf(read(`gruppe=${f(53)}`), source)).toEqual({
      fieldId: id(53),
    });
    expect(groupingOf(DEFAULT_VIEW, source)).toBe("section");
  });

  const groups = (
    query: string,
    counts: TaskGroup[] = [{ value: null, count: 2 }],
  ) => viewGroups(read(query), source, counts);

  it("lists empty groups and the one without a value", () => {
    expect(groups("").map((g) => [g.name, g.count, g.filter.section])).toEqual([
      ["Start", 0, [id(40)]],
      ["Ohne Abschnitt", 2, [null]],
    ]);
    expect(groups("gruppe=keine")).toMatchObject([{ key: "alle", count: 2 }]);
  });

  it("leaves out groups the filter excludes and empty retired ones", () => {
    expect(groups("gruppe=status", []).map((g) => g.name)).toEqual(["Offen"]);
    expect(
      groups("gruppe=status&zeige=erledigt", [{ value: id(12), count: 1 }]).map(
        (g) => g.name,
      ),
    ).toEqual(["Offen", "Fertig", "Alt (deaktiviert)"]);
    expect(groups("gruppe=zustaendig&zustaendig=ich")).toMatchObject([
      { name: "Ada", filter: { assignee: [ME] } },
    ]);
    expect(
      groups(`gruppe=${f(53)}&${f(53)}=ohne`).map((g) => g.filter.customFields),
    ).toEqual([{ [id(53)]: [null] }]);
  });

  it("keeps the tasks of values it has no name for", () => {
    expect(
      groups("gruppe=zustaendig", [{ value: id(9), count: 3 }]).at(-1),
    ).toMatchObject({ name: "Unbekannt", count: 3 });
  });

  it("forms groups for every grouping", () => {
    for (const { id: group } of groupChoices(source)) {
      expect(groups(`gruppe=${group}`).length).toBeGreaterThan(0);
    }
  });
});

describe("columns of the table", () => {
  it("reads choice and order, and ignores what does not exist", () => {
    expect(read("").fields).toBeNull();
    expect(
      read(`felder=deadline&felder=${f(51)}&felder=x&felder=deadline`).fields,
    ).toEqual(["deadline", f(51)]);
    expect(read("felder=x&felder=titel").fields).toBeNull();
    expect(read("felder=").fields).toEqual([]);
    const all = defaultColumns(source);
    expect(read(all.map((id) => `felder=${id}`).join("&")).fields).toBeNull();
  });

  it("writes them in their order and keeps them beside the filters", () => {
    const query = `?felder=${f(54)}&felder=status&prioritaet=high`;
    expect(viewQuery(read(query.slice(1)))).toBe(query);
    expect(viewQuery(read("felder="))).toBe("?felder=");
  });

  it("offers archived fields but does not show them by default", () => {
    expect(columnChoices(source).map(({ id }) => id)).toContain(f(54));
    expect(defaultColumns(source)).not.toContain(f(54));
    expect(columnChoices(source).find(({ id }) => id === f(54))?.name).toBe(
      "single_select (archiviert)",
    );
  });

  it("reads and writes widths, and ignores what is no width of a column", () => {
    const query = `?breite=${f(51)}:120&breite=titel:400`;
    const { widths } = read(query.slice(1));
    expect(widths).toEqual({ [f(51)]: 120, titel: 400 });
    expect(viewQuery(read(query.slice(1)))).toBe(query.replaceAll(":", "%3A"));
    for (const wrong of [
      "status",
      "status:",
      "status:1",
      "status:99999",
      "status:90.5",
      "x:120",
      ":120",
    ]) {
      expect(read(`breite=${wrong}`), wrong).toEqual(read(""));
      expect(read(`breite=${wrong}`), wrong).not.toHaveProperty("widths");
    }
  });
});

describe("the filter for milestones", () => {
  it("narrows to them or to the others, and reads one value", () => {
    const of = (query: string) =>
      taskQuery(readView(new URLSearchParams(query), source), source).filter
        .milestone;
    expect(of("meilenstein=ja")).toBe(true);
    expect(of("meilenstein=nein")).toBe(false);
    expect(of("meilenstein=ja&meilenstein=nein")).toBe(true);
    expect(of("meilenstein=x")).toBeUndefined();
  });
});

describe("the filter for incomplete tasks", () => {
  it("narrows to them or to the others", () => {
    const of = (query: string) =>
      taskQuery(readView(new URLSearchParams(query), source), source).filter
        .incomplete;
    expect(of("unvollstaendig=ja")).toBe(true);
    expect(of("unvollstaendig=nein")).toBe(false);
    expect(of("unvollstaendig=x")).toBeUndefined();
  });
});

describe("several lists of statuses and types", () => {
  const listed = (
    n: number,
    name: string,
    listId: string,
    category?: "open" | "done" | "discarded",
    active = true,
  ) => ({
    ...entry(n, name, active),
    ...{ listId, category, isDefaultDone: category === "done" },
  });
  const statuses = [
    listed(70, "Offen", "a", "open"),
    listed(71, "Fertig", "a", "done"),
    listed(80, "Lead", "b", "open"),
    listed(81, "Offen", "b", "open"),
    listed(82, "Gewonnen", "b", "done"),
    listed(83, "Verloren", "b", "discarded"),
    listed(90, "Idee", "c", "open"),
  ];
  const types = [
    listed(75, "Fehler", "ta"),
    listed(85, "Fehler", "tb"),
    listed(86, "Anruf", "tb"),
  ];
  const project: ViewSource = {
    ...source,
    statuses,
    types,
    lists: { status: "a", type: "ta" },
    listsElsewhere: ["b", "tb"],
  };
  const across: ViewSource = {
    ...source,
    statuses,
    types,
    sections: [],
    acrossProjects: true,
  };
  const display = (query: string, of: ViewSource) =>
    readView(new URLSearchParams(query), of);
  const groups = (query: string, of: ViewSource, counts: TaskGroup[] = []) =>
    viewGroups(display(query, of), of, counts).map(
      ({ key, name, count, filter }) => ({
        ...{ key, name, count },
        status: filter.status,
        type: filter.type,
      }),
    );
  const options = (of: ViewSource, key: string) =>
    filterGroups(of)
      .find((group) => group.id === key)!
      .options.map(({ name }) => name);

  it("put every task of a project into a group of its own statuses", () => {
    const counts = [
      { value: id(70), count: 2 },
      { value: id(80), count: 3 },
      { value: id(81), count: 1 },
      // Created after the page read what there is.
      { value: id(99), count: 4 },
    ];
    const shown = groups("gruppe=status", project, counts);
    expect(shown.map(({ name, count }) => [name, count])).toEqual([
      ["Offen", 6],
      ["Unbekannt", 4],
    ]);
    expect(shown[0]).toMatchObject({
      key: id(70),
      status: [id(70), id(80), id(81), id(90)],
    });
    // The closed ones stay hidden under the category, not under the list.
    expect(groups("gruppe=status&zeige=erledigt", project)[1]).toMatchObject({
      name: "Fertig",
      status: [id(71), id(82), id(83)],
    });
  });

  it("have one filter for one name, with those of the project in front", () => {
    expect(options(project, "status")).toEqual([
      ...["Offen", "Fertig", "Lead", "Gewonnen", "Verloren"],
    ]);
    expect(options(project, "typ")).toEqual(["Fehler", "Anruf", "Ohne Typ"]);
    const alone = { ...project, listsElsewhere: [] };
    expect(options(alone, "status")).toEqual(["Offen", "Fertig"]);
    expect(options(alone, "typ")).toEqual(["Fehler", "Ohne Typ"]);

    const view = display(`status=${id(81)}&typ=${id(85)}&typ=ohne`, alone);
    expect(view.filters).toEqual({ status: [id(70)], typ: [id(75), "ohne"] });
    expect(taskQuery(view, alone).filter).toEqual({
      status: [id(70), id(81)],
      type: [id(75), id(85), null],
    });
    // Within a group only the chosen ones of it count.
    expect(
      groups(`gruppe=status&status=${id(80)}`, project, [
        { value: id(80), count: 3 },
      ]),
    ).toEqual([{ key: id(70), name: "Offen", count: 3, status: [id(80)] }]);
  });

  it("ignore and name what no task here can have, instead of showing nothing", () => {
    const query = new URLSearchParams(
      `status=${id(90)}&status=${id(81)}&typ=${id(98)}&prioritaet=x`,
    );
    expect(readView(query, project).filters).toEqual({ status: [id(70)] });
    expect(unknownFilters(query, project)).toEqual([
      { key: "status" },
      { key: "typ" },
    ]);
    expect(
      unknownFilters(new URLSearchParams(`status=${id(81)}`), project),
    ).toEqual([]);
  });

  it("form groups by name over several projects, others only with tasks", () => {
    const counts = [
      { value: id(70), count: 1 },
      { value: id(81), count: 2 },
      { value: id(80), count: 1 },
    ];
    expect(
      groups("gruppe=status&zeige=erledigt", across, counts).map(
        ({ name, count }) => [name, count],
      ),
    ).toEqual([
      ["Offen", 3],
      ["Lead", 1],
      ["Fertig", 0],
    ]);
    // The same place in their lists: the first list comes first.
    expect(
      groups("gruppe=typ", across, [
        { value: id(75), count: 1 },
        { value: id(85), count: 2 },
      ])[0],
    ).toMatchObject({ name: "Fehler", count: 3, type: [id(75), id(85)] });
    // Only the columns of the first list are there without tasks.
    expect(
      hiddenStatuses(display("", across), across).map((one) => one.id),
    ).toEqual([id(71)]);
  });
});
