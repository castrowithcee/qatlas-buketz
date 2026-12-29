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
  allWorkspaces?: boolean,
) =>
  resolveScope(options, {
    workspaceIds,
    projectIds,
    teamspaceIds,
    baseIds,
    personalIds,
    allWorkspaces,
  });

describe("resolveScope", () => {
  const all = (workspaceIds: string[], projectIds: string[] = []) =>
    resolve(workspaceIds, projectIds, [], [], undefined, true);

  it("leaves a token unrestricted only when all workspaces are asked for", () => {
    expect(all([])).toEqual({ workspaceIds: null, placeIds: null });
    expect(resolve([], [])).toBe("empty_scope");
    expect(all(["A"])).toBe("mixed_scope");
    expect(all([], ["a1"])).toBe("mixed_scope");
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
    expect(resolve([], ["t1"])).toBe("invalid_scope");
    expect(resolve([], [], ["a1"])).toBe("invalid_scope");
  });

  it("takes a single personal area the same way", () => {
    expect(resolve(["A", "B"], [], [], [], ["m1"])).toEqual({
      workspaceIds: ["B"],
      placeIds: ["m1"],
    });
    expect(resolve([], [], [], [], ["a1"])).toBe("invalid_scope");
  });

  it("takes single bases the same way", () => {
    expect(resolve(["A", "B"], ["a1"], [], ["d1"])).toEqual({
      workspaceIds: ["B"],
      placeIds: ["a1", "d1"],
    });
    expect(resolve([], [], ["d1"])).toBe("invalid_scope");
    expect(resolve([], [], [], ["t1"])).toBe("invalid_scope");
  });

  it("refuses anything that is not offered instead of dropping it", () => {
    expect(resolve(["X"], [])).toBe("invalid_scope");
    expect(resolve([], ["x1"])).toBe("invalid_scope");
    expect(resolve(["A"], ["x1"])).toBe("invalid_scope");
    expect(resolve(["a1"], [])).toBe("invalid_scope");
  });
});
