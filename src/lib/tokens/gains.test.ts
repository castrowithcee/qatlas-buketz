import { describe, expect, it } from "vitest";
import { gainKey, gainsOf, type TokenRights } from "./gains";
import { resolveAccess, type AccessInput, type TokenAccess } from "./levels";
import type { ScopeOption } from "./scope";

const place = (id: string, personal = false) => ({
  ...{ id, name: id, archived: false, personal },
});
const options: ScopeOption[] = [
  {
    ...{ id: "A", name: "A", projects: [place("a1"), place("a2", true)] },
    ...{ teamspaces: [place("t1")], bases: [place("d1")] },
    personal: [{ id: "m1", name: "m1" }],
  },
  {
    ...{ id: "B", name: "B", projects: [], teamspaces: [], bases: [] },
    personal: [],
  },
];
const access = (input: AccessInput) => resolveAccess(input) as TokenAccess;
const all: TokenRights = {
  ...{ workspaceIds: null, placeIds: null, excludesPersonal: false },
  ...access({ readOnly: false }),
  limits: { requests: null, changes: null, concurrent: null },
};
const only = (workspaceIds: string[], placeIds: string[] = []) => ({
  ...all,
  ...{ workspaceIds, placeIds },
});
const keys = (before: TokenRights, after: TokenRights) =>
  gainsOf(options, before, after).map(gainKey);
const limited = (requests: number | null) => ({
  ...all,
  limits: { ...all.limits, requests },
});

describe("gainsOf", () => {
  it("finds nothing in less, or in the same", () => {
    const readOnly = access({ readOnly: true });
    const strict = { ...only(["A"]), ...readOnly, excludesPersonal: true };
    for (const [before, after] of [
      [all, all],
      [all, only(["A", "B"])],
      [all, { ...all, ...readOnly, excludesPersonal: true }],
      [only(["A", "B"]), only(["B"], ["a1", "m1"])],
      [only([], ["a1", "t1"]), only([], ["t1"])],
      // Out of reach of the account, and kept.
      [only(["X"], ["x1"]), only(["X"], ["x1"])],
      [strict, strict],
      [all, limited(5)],
      [limited(6), limited(5)],
    ] as const) {
      expect(keys(before, after)).toEqual([]);
    }
  });

  it("names writing and the personal areas", () => {
    const strict = {
      ...{ ...all, ...access({ readOnly: true }) },
      excludesPersonal: true,
    };
    expect(keys(strict, all)).toEqual([
      "write",
      "right:delete",
      "right:import",
      "personal",
    ]);
  });

  it("names every level and right that is raised", () => {
    const reads = {
      projects: "read",
      knowledge: "none",
      bases: "edit",
    } as const;
    const some = { ...all, ...access({ levels: reads }) };
    const more = {
      levels: { ...reads, knowledge: "read", bases: "comment" },
      rights: { delete: false, export: true, import: false },
    } as const;
    expect(keys(some, { ...all, ...access(more) })).toEqual([
      "level:knowledge:read",
      "right:export",
    ]);
    const automating = { levels: reads, rights: { ...some.rights } };
    automating.rights.automate = true;
    expect(keys(some, { ...all, ...access(automating) })).toEqual([
      "right:automate",
    ]);
    // A token from before them already reads everything, and more.
    const old = { ...all, ...access({ readOnly: true }) };
    expect(keys(old, some)).toEqual(["write", "right:delete"]);
    expect(keys(some, old)).toEqual([
      "level:projects:manage",
      "level:knowledge:manage",
      "level:bases:manage",
      "right:export",
    ]);
    const readsAll = access({
      levels: { projects: "read", knowledge: "read", bases: "read" },
      rights: { delete: false, export: false, import: false },
    });
    expect(
      keys(
        { ...all, ...readsAll },
        {
          ...all,
          ...access({
            levels: { projects: "edit", knowledge: "read", bases: "read" },
            rights: readsAll.rights,
          }),
        },
      ),
    ).toEqual(["level:projects:edit"]);
  });

  it("names a level for the chat that is raised, and only that", () => {
    const [none, read, write] = (["none", "read", "write"] as const).map(
      (chat) => ({ ...all, ...access({ readOnly: true, chat }) }),
    ) as [TokenRights, TokenRights, TokenRights];
    expect(gainsOf(options, none, read)).toEqual([
      { kind: "chat", from: "none", to: "read" },
    ]);
    expect(keys(read, write)).toEqual(["chat:write"]);
    expect(keys(write, read)).toEqual([]);
    expect(keys(write, none)).toEqual([]);
  });

  it("names every workspace and place that is added", () => {
    expect(keys(only(["A"]), all)).toEqual(["all"]);
    expect(keys(only(["A"]), { ...all, excludesPersonal: true })).toEqual([
      "all:team",
    ]);
    // From a place of it to the whole.
    expect(keys(only([], ["a1"]), only(["A"]))).toEqual(["workspace:A"]);
    expect(keys(only(["A"]), only(["B"], ["a1"]))).toEqual(["workspace:B"]);
    expect(
      gainsOf(options, only([], ["t1"]), only([], ["t1", "a2", "d1", "m1"])),
    ).toMatchObject([
      { place: "project", id: "a2", personal: true, workspaceName: "A" },
      { place: "base", id: "d1", personal: false },
      { place: "personal", id: "m1" },
    ]);
  });

  it("names a limit that is higher or gone", () => {
    expect(keys(limited(5), limited(6))).toEqual(["limit:requests:6"]);
    expect(gainsOf(options, limited(5), all)).toEqual([
      { kind: "limit", limit: "requests", from: 5, to: null },
    ]);
  });
});
