import { describe, expect, it } from "vitest";
import { resolveScope, type ScopeOption } from "./scope";

const place = (id: string) => ({ id, name: id, archived: false });
const options: ScopeOption[] = [
  {
    id: "A",
    name: "A",
    projects: [place("a1"), place("a2")],
    teamspaces: [place("t1")],
  },
  { id: "B", name: "B", projects: [place("b1")], teamspaces: [] },
  { id: "C", name: "C", projects: [], teamspaces: [] },
];
const resolve = (
  workspaceIds: string[],
  projectIds: string[],
  teamspaceIds: string[] = [],
) => resolveScope(options, { workspaceIds, projectIds, teamspaceIds });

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

  it("refuses anything that is not offered instead of dropping it", () => {
    expect(resolve(["X"], [])).toBeNull();
    expect(resolve([], ["x1"])).toBeNull();
    expect(resolve(["A"], ["x1"])).toBeNull();
    expect(resolve(["a1"], [])).toBeNull();
  });
});
