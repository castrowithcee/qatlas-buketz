import { describe, expect, it, vi } from "vitest";
import {
  PERMISSIONS,
  PROJECT_PERMISSIONS,
  WORKSPACE_PERMISSIONS,
  isPermission,
  isProjectPermission,
  isWorkspacePermission,
  takesPermissions,
} from "./catalog";
import {
  clientHasProjectPermission,
  clientHasWorkspacePermission,
  type Queryable,
} from "./index";

const ws = "11111111-1111-4111-8111-111111111111";

function client(allowed: boolean | undefined) {
  const query = vi.fn(async () => ({
    rows: allowed === undefined ? [] : [{ allowed }],
  }));
  return { query } satisfies Queryable;
}

describe("permission catalog", () => {
  it("has unique, well-formed keys", () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
    for (const key of PERMISSIONS) {
      expect(key).toMatch(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
    }
  });

  it("keeps workspace and project permissions apart", () => {
    expect(PERMISSIONS).toEqual([
      ...WORKSPACE_PERMISSIONS,
      ...PROJECT_PERMISSIONS,
    ]);
    expect(isProjectPermission("project.manage")).toBe(true);
    expect(isProjectPermission("members.manage")).toBe(false);
    expect(isWorkspacePermission("project.view")).toBe(false);
    expect(isWorkspacePermission("projects.create")).toBe(true);
  });

  it("recognises only catalog keys", () => {
    expect(isPermission("project.edit")).toBe(true);
    expect(isPermission("members.manage")).toBe(true);
    expect(isPermission("admin")).toBe(false);
    expect(isPermission("members.manage ")).toBe(false);
    expect(isPermission(undefined)).toBe(false);
  });
});

describe("clientHasWorkspacePermission", () => {
  it("passes workspace and permission to the database function", async () => {
    const c = client(true);
    expect(await clientHasWorkspacePermission(c, ws, "members.manage")).toBe(
      true,
    );
    expect(c.query).toHaveBeenCalledWith(
      expect.stringContaining("app.has_workspace_permission"),
      [ws, "members.manage"],
    );
  });

  it("is false when the database says no or returns nothing", async () => {
    expect(
      await clientHasWorkspacePermission(client(false), ws, "projects.create"),
    ).toBe(false);
    expect(
      await clientHasWorkspacePermission(
        client(undefined),
        ws,
        "projects.create",
      ),
    ).toBe(false);
  });

  it("is false for a malformed workspace id without asking the database", async () => {
    const c = client(true);
    expect(
      await clientHasWorkspacePermission(c, "nope", "members.manage"),
    ).toBe(false);
    expect(c.query).not.toHaveBeenCalled();
  });

  it("rejects a permission outside the catalog", async () => {
    await expect(
      clientHasWorkspacePermission(
        client(true),
        ws,
        "admin" as unknown as "members.manage",
      ),
    ).rejects.toThrow("Unknown permission");
  });
});

describe("clientHasProjectPermission", () => {
  const project = "22222222-2222-4222-8222-222222222222";

  it("asks for the permission in a place that is a project", async () => {
    const c = client(true);
    expect(await clientHasProjectPermission(c, project, "project.view")).toBe(
      true,
    );
    expect(c.query).toHaveBeenCalledWith(
      expect.stringContaining("app.has_place_permission"),
      [project, "project.view", "project"],
    );
  });

  it("is false when the database says no or returns nothing", async () => {
    expect(
      await clientHasProjectPermission(client(false), project, "project.edit"),
    ).toBe(false);
    expect(
      await clientHasProjectPermission(
        client(undefined),
        project,
        "project.edit",
      ),
    ).toBe(false);
  });

  it("is false for a malformed project id without asking the database", async () => {
    const c = client(true);
    expect(await clientHasProjectPermission(c, "nope", "project.view")).toBe(
      false,
    );
    expect(c.query).not.toHaveBeenCalled();
  });

  it("rejects a workspace permission", async () => {
    await expect(
      clientHasProjectPermission(
        client(true),
        project,
        "members.manage" as unknown as "project.view",
      ),
    ).rejects.toThrow("Unknown permission");
  });
});

describe("takesPermissions", () => {
  const role = (...permissions: string[]) => ({ permissions });

  it("tells a loss also between roles with as many permissions", () => {
    expect(takesPermissions(role("a", "b"), role("a"))).toBe(true);
    expect(takesPermissions(role("a"), role("b", "c"))).toBe(true);
    expect(takesPermissions(role("a"), role("a", "b"))).toBe(false);
    expect(takesPermissions({}, role("a"))).toBe(true);
    expect(takesPermissions(role("a"), undefined)).toBe(true);
  });
});
