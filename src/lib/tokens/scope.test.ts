import { describe, expect, it } from "vitest";
import { resolveScope, type ScopeOption } from "./scope";

const place = (id: string) => ({ id, name: id, archived: false });
const project = (id: string, personal = false) => ({ ...place(id), personal });
const options: ScopeOption[] = [
  {
    id: "A",
    name: "A",
    projects: [project("a1"), project("a2", true)],
    teamspaces: [place("t1")],
    bases: [project("d1")],
    personal: [{ id: "m1", name: "m1" }],
  },
  {
    id: "B",
    name: "B",
    projects: [project("b1")],
    teamspaces: [],
    bases: [],
    personal: [],
  },
  {
    id: "C",
    name: "C",
    projects: [],
    teamspaces: [],
    bases: [],
    personal: [],
  },
];
const resolve = (
  workspaceIds: string[],
  projectIds: string[],
  teamspaceIds: string[] = [],
  baseIds: string[] = [],
  personalIds?: string[],
) =>
  resolveScope(options, {
    workspaceIds,
    projectIds,
    teamspaceIds,
    baseIds,
    personalIds,
  });

describe("resolveScope", () => {
  it("leaves a token without a selection unrestricted", () => {
    expect(resolve([], [])).toEqual({ workspaceIds: null, placeIds: null });
  });

  it("keeps whole workspaces and single projects, without duplicates", () => {
    expect(resolve(["C", "C"], ["a2", "a2"])).toEqual({
      workspaceIds: ["C"],
      placeIds: ["a2"],
    });
  });

  it("narrows a workspace to its selected projects", () => {
    expect(resolve(["A", "B"], ["a1"])).toEqual({
      workspaceIds: ["B"],
      placeIds: ["a1"],
    });
  });

  it("takes single teamspaces like single projects", () => {
    expect(resolve(["A", "B"], [], ["t1"])).toEqual({
      workspaceIds: ["B"],
      placeIds: ["t1"],
    });
    expect(resolve([], ["b1"], ["t1"])).toEqual({
      workspaceIds: [],
      placeIds: ["t1", "b1"],
    });
    // Named as the other kind it is not offered.
    expect(resolve([], ["t1"])).toBeNull();
    expect(resolve([], [], ["a1"])).toBeNull();
  });

  it("takes a single personal area the same way", () => {
    expect(resolve(["A", "B"], [], [], [], ["m1"])).toEqual({
      workspaceIds: ["B"],
      placeIds: ["m1"],
    });
    expect(resolve([], [], [], [], ["a1"])).toBeNull();
  });

  it("takes single bases the same way", () => {
    expect(resolve(["A", "B"], ["a1"], [], ["d1"])).toEqual({
      workspaceIds: ["B"],
      placeIds: ["a1", "d1"],
    });
    expect(resolve([], [], ["d1"])).toBeNull();
    expect(resolve([], [], [], ["t1"])).toBeNull();
  });

  it("refuses anything that is not offered instead of dropping it", () => {
    expect(resolve(["X"], [])).toBeNull();
    expect(resolve([], ["x1"])).toBeNull();
    expect(resolve(["A"], ["x1"])).toBeNull();
    expect(resolve(["a1"], [])).toBeNull();
  });
});
