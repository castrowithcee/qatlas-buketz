import { describe, expect, it } from "vitest";
import { workspaceViewOptionsSchema } from "@/lib/api/endpoints/aufgaben";
import type { ViewSource } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/view-options";
import { resolveOptions } from "./content";
import {
  normalizeViewName,
  OPTIONS_MAX_LENGTH,
  projectViewOptionsSchema,
  viewOptionsSchema,
} from "./rules";

const FIELD = "11111111-1111-4111-8111-111111111111";
const OPTION = "22222222-2222-4222-8222-222222222222";
const source: ViewSource = {
  me: "33333333-3333-4333-8333-333333333333",
  statuses: [],
  types: [],
  labels: [],
  sections: [],
  peopleScope: { kind: "search_filter" },
  people: [],
  fields: [
    {
      fieldId: FIELD,
      name: "F",
      description: "",
      type: "single_select",
      archived: true,
      options: [{ id: OPTION, name: "O", color: "red", active: true }] as never,
    },
  ],
};

describe("saved view options", () => {
  it("keeps everything the project offers, with 'ich' as 'ich'", () => {
    const stored = viewOptionsSchema.parse({
      group: `feld.${FIELD}`,
      filters: { zustaendig: ["ich"], [`feld.${FIELD}`]: [OPTION] },
      fields: ["status", `feld.${FIELD}`],
      widths: { titel: 320, [`feld.${FIELD}`]: 120 },
    });
    const { options, query, ignored } = resolveOptions(stored, source);
    expect(ignored).toEqual([]);
    expect(options).toEqual(stored);
    expect(query).toContain("zustaendig=ich");
  });

  it("keeps what moving a task in a Gantt chart does", () => {
    const stored = viewOptionsSchema.parse({ rule: "gap", skipWeekends: true });
    const { options, query, ignored } = resolveOptions(stored, source);
    expect(ignored).toEqual([]);
    expect(options).toEqual(stored);
    expect(query).toBe("?abhaengige=abstand&wochenenden=ohne");
    // A view from before says nothing about it, and nobody else has to.
    expect(viewOptionsSchema.parse({})).not.toHaveProperty("rule");
    expect(viewOptionsSchema.safeParse({ rule: "later" }).success).toBe(false);
    expect(projectViewOptionsSchema.safeParse({ rule: "gap" }).success).toBe(
      false,
    );
  });

  it("keeps the filter for milestones", () => {
    const stored = viewOptionsSchema.parse({
      filters: { meilenstein: ["ja"] },
    });
    const { query, ignored } = resolveOptions(stored, source);
    expect(ignored).toEqual([]);
    expect(query).toBe("?meilenstein=ja");
  });

  it("keeps the filter for incomplete tasks", () => {
    const stored = viewOptionsSchema.parse({
      filters: { unvollstaendig: ["ja"] },
    });
    const { query, ignored } = resolveOptions(stored, source);
    expect(ignored).toEqual([]);
    expect(query).toBe("?unvollstaendig=ja");
  });

  it("finds a status of another list by its name, and names one that nothing stands for", () => {
    const status = (id: string, name: string, listId: string) => ({
      ...{ id, name, listId, active: true, version: 1 },
      category: "open" as const,
    });
    const now: ViewSource = {
      ...source,
      statuses: [status("new", "Offen", "b"), status("old", "Offen", "a")],
      types: [],
      lists: { status: "b", type: "t" },
    };
    const at = (value: string) =>
      resolveOptions(
        viewOptionsSchema.parse({ filters: { status: [value] } }),
        now,
      );
    expect(at("old")).toMatchObject({ query: "?status=new", ignored: [] });
    expect(at("gone")).toMatchObject({
      query: "",
      ignored: [{ key: "status", value: "gone" }],
    });
  });

  it("leaves out what no longer exists and names it", () => {
    const gone = "44444444-4444-4444-8444-444444444444";
    const stored = viewOptionsSchema.parse({
      group: `feld.${gone}`,
      sort: `feld.${gone}`,
      filters: {
        [`feld.${FIELD}`]: [OPTION, gone],
        [`feld.${gone}`]: ["ja"],
        constructor: ["x"],
      },
      fields: ["status", `feld.${gone}`],
      widths: { status: 100, [`feld.${gone}`]: 100 },
    });
    const { options, ignored } = resolveOptions(stored, source);
    expect(options.group).toBe("abschnitt");
    expect(options.filters).toEqual({ [`feld.${FIELD}`]: [OPTION] });
    expect(options.fields).toEqual(["status"]);
    expect(options.widths).toEqual({ status: 100 });
    expect(ignored.map(({ key }) => key).sort()).toEqual(
      [
        "breite",
        "constructor",
        "felder",
        `feld.${FIELD}`,
        `feld.${gone}`,
        "gruppe",
        "sortierung",
      ].sort(),
    );
  });

  it("reads one that was stored before there were widths", () => {
    const { options, ignored } = resolveOptions(
      viewOptionsSchema.parse({ fields: ["status"] }),
      source,
    );
    expect(ignored).toEqual([]);
    expect(options).not.toHaveProperty("widths");
  });

  it("limits shape and size", () => {
    const tooLong = { filters: { status: ["x".repeat(501)] } };
    const tooLarge = {
      fields: Array(200).fill("x".repeat(60)),
      filters: {
        status: Array(OPTIONS_MAX_LENGTH / 400).fill("x".repeat(400)),
      },
    };
    for (const options of [
      tooLong,
      tooLarge,
      { other: 1 },
      { group: "a\0" },
      { widths: { status: 10 } },
      { widths: { status: 100.5 } },
    ]) {
      expect(viewOptionsSchema.safeParse(options).success).toBe(false);
    }
    expect(normalizeViewName("  Meine \n Sicht ")).toBe("Meine Sicht");
    expect(normalizeViewName(" ")).toBeNull();
    expect(normalizeViewName("x".repeat(101))).toBeNull();
  });
});

describe("workspace task view options", () => {
  it("are judged like the query parameters of the list", () => {
    expect(
      workspaceViewOptionsSchema.safeParse({
        project: FIELD,
        assignee: "me,none",
        deadline: "thisWeek",
        sort: "deadline",
        order: "desc",
        groupBy: "project",
      }).success,
    ).toBe(true);
    for (const options of [
      { project: "x" },
      { assignee: "ich" },
      { deadline: "soon" },
      { sort: "name" },
      { groupBy: "label" },
      { limit: "5" },
    ]) {
      expect(workspaceViewOptionsSchema.safeParse(options).success).toBe(false);
    }
  });
});

describe("options of the project overview", () => {
  it("has its own defaults and only status columns", () => {
    expect(projectViewOptionsSchema.parse({})).toEqual({
      group: "keine",
      sort: "name",
      descending: false,
      columns: "status",
      filters: {},
      fields: null,
    });
    expect(
      projectViewOptionsSchema.safeParse({ columns: "abschnitt" }).success,
    ).toBe(false);
  });

  it("refuses unknown parts and unusable text", () => {
    for (const input of [
      { project: "x" },
      { group: "a\0" },
      { sort: "x".repeat(61) },
      { filters: { status: [] } },
    ]) {
      expect(
        projectViewOptionsSchema.safeParse(input).success,
        JSON.stringify(input),
      ).toBe(false);
    }
  });
});
