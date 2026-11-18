import { describe, expect, it, vi } from "vitest";
import { PERMISSIONS, isPermission } from "./catalog";
import { clientHasWorkspacePermission, type Queryable } from "./index";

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

  it("recognises only catalog keys", () => {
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
