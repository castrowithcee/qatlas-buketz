import { describe, expect, it } from "vitest";
import { resolveScope, type ScopeOption } from "./scope";

const project = (id: string) => ({ id, name: id, archived: false });
const options: ScopeOption[] = [
  { id: "A", name: "A", projects: [project("a1"), project("a2")] },
  { id: "B", name: "B", projects: [project("b1")] },
  { id: "C", name: "C", projects: [] },
];
const resolve = (workspaceIds: string[], projectIds: string[]) =>
  resolveScope(options, { workspaceIds, projectIds });

describe("resolveScope", () => {
  it("leaves a token without a selection unrestricted", () => {
    expect(resolve([], [])).toEqual({ workspaceIds: null, projectIds: null });
  });

  it("keeps whole workspaces and single projects, without duplicates", () => {
    expect(resolve(["C", "C"], ["a2", "a2"])).toEqual({
      workspaceIds: ["C"],
      projectIds: ["a2"],
    });
  });

  it("narrows a workspace to its selected projects", () => {
    expect(resolve(["A", "B"], ["a1"])).toEqual({
      workspaceIds: ["B"],
      projectIds: ["a1"],
    });
  });

  it("refuses anything that is not offered instead of dropping it", () => {
    expect(resolve(["X"], [])).toBeNull();
    expect(resolve([], ["x1"])).toBeNull();
    expect(resolve(["A"], ["x1"])).toBeNull();
    expect(resolve(["a1"], [])).toBeNull();
  });
});
