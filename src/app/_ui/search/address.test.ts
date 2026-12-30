import { describe, expect, it } from "vitest";
import type { SearchChoices } from "@/lib/search";
import { SEARCH_KINDS } from "@/lib/search/kinds";
import {
  countText,
  PEOPLE_TAB,
  readSearch,
  searchFilter,
  searchGroups,
  searchQuery,
  SEARCH_TABS,
  tabCount,
  type SearchCounts,
  type SearchState,
} from "./address";

const choices: SearchChoices = {
  workspaces: [
    { id: "w1", name: "Werk" },
    { id: "w2", name: "Verein" },
  ],
  places: [
    {
      id: "t",
      kind: "teamspace",
      name: "Handbuch",
      workspaceId: "w1",
      archived: false,
      color: null,
      personalAreaId: null,
    },
    {
      id: "p",
      kind: "project",
      name: "Umzug",
      workspaceId: "w2",
      archived: true,
      color: null,
      personalAreaId: null,
    },
  ],
  shared: false,
  agents: [],
  labels: [
    { id: "l1", name: "Shop", active: true, workspaceId: "w1" },
    { id: "l2", name: "Shop", active: false, workspaceId: "w2" },
  ],
};
const people = [
  { id: "a", name: "Anna" },
  { id: "b", name: "Bert" },
];
const groups = searchGroups(choices, people);
const read = (query: string) => readSearch(new URLSearchParams(query), groups);
const nothing: SearchState = {
  text: "",
  tab: null,
  filters: {},
  titleOnly: false,
};

describe("the address of a search", () => {
  it("comes back as it was written, whatever the text holds", () => {
    const state: SearchState = {
      text: '<b>"a&b" | !c#d</b>',
      tab: "seiten",
      filters: {
        etikett: ["l1", "l2"],
        ort: ["p", "t"],
        person: ["a", "b"],
        workspace: ["w1"],
        zeitraum: ["woche"],
        zustand: ["papierkorb"],
      },
      titleOnly: true,
    };
    expect(read(searchQuery(state))).toEqual(state);
    expect(searchQuery(nothing)).toBe("");
    expect(read("")).toEqual(nothing);
  });

  it("is the same for the same search", () => {
    const one = read("person=b&ort=p&person=a&q= wein ");
    const other = read("q=wein&person=a&person=b&person=a&ort=p");
    expect(searchQuery(one)).toBe(searchQuery(other));
  });

  it("passes over what is invalid or not visible", () => {
    expect(
      read(
        "art=bretter&ort=fremd&ort=t&person=fremd&workspace=&zeitraum=nie&zustand=alles&titel=ja&x=1",
      ),
    ).toEqual({ ...nothing, filters: { ort: ["t"] } });
  });

  it("takes one value where only one applies", () => {
    expect(
      read("zustand=papierkorb&zustand=archiviert").filters.zustand,
    ).toHaveLength(1);
  });
});

describe("the filter of a search", () => {
  const filter = (query: string) => searchFilter(read(query), "2026-03-01");

  it("leaves out archived and deleted objects by default", () => {
    expect(filter("")).toMatchObject({ deleted: false, archived: false });
    expect(filter("zustand=archiviert")).toMatchObject({
      deleted: false,
      archived: true,
    });
    const trash = filter("zustand=papierkorb");
    expect(trash.deleted).toBe(true);
    // Something deleted may have been in an archived place.
    expect(trash.archived).toBeUndefined();
  });

  it("counts the days of a period back", () => {
    expect(filter("zeitraum=gestern")).toMatchObject({
      from: "2026-02-28",
      until: undefined,
    });
    expect(filter("zeitraum=monat").from).toBe("2026-01-30");
    expect(filter("zeitraum=aelter")).toMatchObject({
      from: undefined,
      until: "2026-01-29",
    });
  });

  it("carries labels, and nothing of what nobody may see", () => {
    expect(filter("etikett=l2&etikett=fremd").label).toEqual(["l2"]);
    expect(filter("etikett=fremd").label).toBeUndefined();
  });

  it("carries tab, places and people", () => {
    expect(
      filter("art=orte&ort=p&person=a&workspace=w2&titel=1"),
    ).toMatchObject({
      kind: ["project", "teamspace", "base", "personal"],
      place: ["p"],
      person: ["a"],
      workspace: ["w2"],
      titleOnly: true,
    });
    const base = ["base_table", "base_field", "base_entry"];
    expect(filter("art=bases").kind).toEqual(["base_app", ...base]);
    // An app in the trash could not be restored there.
    expect(filter("art=bases&zustand=papierkorb").kind).toEqual(base);
    expect(filter("zustand=papierkorb").kind).not.toContain("base_app");
  });
});

it("offers what is shared with the account as one of the places", () => {
  const all = searchGroups({ ...choices, shared: true }, people);
  const filter = (query: string) =>
    searchFilter(readSearch(new URLSearchParams(query), all), "2026-03-01");
  expect(all.find(({ id }) => id === "ort")!.options[0]).toEqual({
    id: "geteilt",
    name: "Mit mir geteilt",
  });
  expect(filter("ort=geteilt")).toMatchObject({ place: [], shared: true });
  expect(filter("ort=geteilt&ort=p")).toMatchObject({
    place: ["p"],
    shared: true,
  });
  expect(filter("ort=p")).toMatchObject({ place: ["p"], shared: false });
  expect(filter("").shared).toBeUndefined();
  // Without anything shared the value is none.
  expect(read("ort=geteilt").filters).toEqual({});
});

describe("the number of hits in a tab", () => {
  const none = { count: 0, more: false };
  const counts = {
    ...(Object.fromEntries(
      SEARCH_KINDS.map((kind) => [kind, none]),
    ) as SearchCounts),
    task: { count: 4, more: false },
    people: { count: 3, more: false },
  };
  const count = (tab: string | null, text: string) =>
    tabCount(counts, { tab, text }, false).count;

  it("has people in their own tab, and with a text among all of them", () => {
    expect(count(PEOPLE_TAB, "")).toBe(3);
    expect(count(null, "anna")).toBe(7);
    expect(count(null, "")).toBe(4);
    expect(count("aufgaben", "anna")).toBe(4);
  });

  it("is exact until counting stopped", () => {
    expect(countText({ count: 1000, more: false })).toBe("1.000");
    expect(countText({ count: 1012, more: true })).toBe("über 1.000");
    // Where the right of every single person has to be asked for, it stops earlier.
    expect(countText({ count: 104, more: true })).toBe("über 104");
  });
});

it("narrows messages to channels, which are a filter only where there are some", () => {
  expect(groups.some(({ id }) => id === "channel")).toBe(false);
  const channel = { workspaceId: "w1", isDirect: false, archived: false };
  const all = searchGroups(choices, people, [
    { ...channel, id: "b", name: "Bert", isDirect: true },
    { ...channel, id: "k", name: "Kelter", archived: true },
  ]);
  const { options } = all.find(({ id }) => id === "channel")!;
  expect(options.map(({ id, group, detail }) => [id, group, detail])).toEqual([
    ["k", "Channels", "Werk, archiviert"],
    ["b", "Direktnachrichten", "Werk"],
  ]);
  const asked = readSearch(
    new URLSearchParams("art=nachrichten&channel=k&channel=fremd"),
    all,
  );
  expect(searchFilter(asked, "2026-03-01")).toMatchObject({
    kind: ["message"],
    channel: ["k"],
  });
});

it("asks for no kind of object in the tab of the people", () => {
  expect(searchFilter(read("art=personen"), "2026-03-01").kind).toEqual([]);
});

it("every kind of object that is shown has exactly one tab", () => {
  expect(SEARCH_TABS.flatMap(({ kinds }) => kinds).sort()).toEqual(
    [...SEARCH_KINDS].sort(),
  );
});

it("labels stand below their workspace, and are no filter where there are none", () => {
  const { options } = groups.find(({ id }) => id === "etikett")!;
  expect(options.map(({ group, detail }) => [group, detail])).toEqual([
    ["Werk", undefined],
    ["Verein", "deaktiviert"],
  ]);
  const none = searchGroups({ ...choices, labels: [] }, []);
  expect(none.some(({ id }) => id === "etikett")).toBe(false);
});

it("places with the same name can be told apart", () => {
  const { options } = groups.find(({ id }) => id === "ort")!;
  expect(options.map(({ group, detail }) => [group, detail])).toEqual([
    ["Projekte", "Verein, archiviert"],
    ["Teamspaces", "Werk"],
  ]);
});
