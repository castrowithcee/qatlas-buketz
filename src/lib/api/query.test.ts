import { describe, expect, it } from "vitest";
import { ApiError } from "./errors";
import {
  decodeCursor,
  encodeCursor,
  parseQuery,
  project,
  selectFields,
} from "./query";
import {
  WORKSPACE_CORE_FIELDS,
  workspaceCursorSchema,
  workspaceListQuerySchema,
} from "./endpoints/zugriff";

const url = (query: string) =>
  new URL(`http://app.test/api/v1/workspaces${query}`);
const failure = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof ApiError) return error.init;
    throw error;
  }
  throw new Error("did not fail");
};

describe("parseQuery", () => {
  it("applies defaults and accepts the list parameters", () => {
    expect(parseQuery(workspaceListQuerySchema, url(""))).toEqual({
      limit: 25,
    });
    expect(
      parseQuery(
        workspaceListQuerySchema,
        url("?limit=3&cursor=abc&fields=id,name"),
      ),
    ).toEqual({ limit: 3, cursor: "abc", fields: "id,name" });
  });

  it("answers 400 with the field for a bad limit, unknown parameter and unknown field", () => {
    for (const [query, field] of [
      ["?limit=0", "limit"],
      ["?limit=101", "limit"],
      ["?limit=abc", "limit"],
      ["?limit=1.5", "limit"],
      ["?bogus=1", "bogus"],
      ["?fields=id,secret", "fields"],
      ["?fields=", "fields"],
      ["?limit=1&limit=2", "limit"],
    ] as const) {
      const init = failure(() =>
        parseQuery(workspaceListQuerySchema, url(query)),
      );
      expect(init.status, query).toBe(400);
      expect(init.code).toBe("invalid_request");
      expect(init.field, query).toBe(field);
      expect(init.next).toBeTruthy();
    }
  });
});

describe("fields", () => {
  it("projects exactly the requested fields, core fields by default", () => {
    const row = { id: "1", name: "n", canManageMembers: true };
    expect(
      project(row, selectFields(undefined, WORKSPACE_CORE_FIELDS)),
    ).toEqual({
      id: "1",
      name: "n",
    });
    expect(
      project(row, selectFields("canManageMembers", WORKSPACE_CORE_FIELDS)),
    ).toEqual({
      canManageMembers: true,
    });
    expect(selectFields("id,id", WORKSPACE_CORE_FIELDS)).toEqual(["id"]);
  });
});

describe("cursor", () => {
  const key = { name: "acme", id: "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10" };

  it("round trips and is opaque", () => {
    const cursor = encodeCursor(key);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor, workspaceCursorSchema)).toEqual(key);
  });

  it("rejects foreign or damaged cursors with 400 on cursor", () => {
    for (const bad of [
      "!!!",
      "e30",
      encodeCursor({ name: 1, id: "x" }),
      Buffer.from("not json").toString("base64url"),
    ]) {
      const init = failure(() => decodeCursor(bad, workspaceCursorSchema));
      expect(init.status).toBe(400);
      expect(init.field).toBe("cursor");
    }
  });
});
