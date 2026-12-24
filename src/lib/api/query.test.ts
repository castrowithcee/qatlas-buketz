import { decode } from "@toon-format/toon";
import { describe, expect, it } from "vitest";
import { ApiError } from "./errors";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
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
      ["?format=xml", "format"],
      ["?format=", "format"],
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
      encodeCursor({ ...key, name: "ac\0me" }),
      Buffer.from("not json").toString("base64url"),
    ]) {
      const init = failure(() => decodeCursor(bad, workspaceCursorSchema));
      expect(init.status).toBe(400);
      expect(init.field).toBe("cursor");
    }
  });
});

describe("listResponse", () => {
  const answer = (
    data: unknown[],
    nextCursor: string | null,
    { query = "", accept }: { query?: string; accept?: string } = {},
  ) =>
    listResponse(
      new Request(url(query), accept ? { headers: { Accept: accept } } : {}),
      data,
      nextCursor,
    );
  const contentType = (response: Response) =>
    response.headers.get("content-type")!;

  it("answers TOON only on request, format before Accept", () => {
    for (const [query, accept, toon] of [
      ["", undefined, false],
      ["", "*/*", false],
      ["", "application/json", false],
      ["", "text/toon", true],
      ["", "Text/TOON; charset=utf-8", true],
      ["", "text/toon, application/json", true],
      ["", "application/json, text/toon;q=0.5", false],
      ["", "text/toon;q=0", false],
      ["?format=toon", undefined, true],
      ["?format=toon", "application/json", true],
      ["?format=json", "text/toon", false],
    ] as const) {
      expect(
        contentType(answer([], null, { query, accept })),
        `${query} ${accept}`,
      ).toMatch(toon ? /^text\/toon; charset=utf-8$/ : /^application\/json/);
    }
  });

  it("decodes to the same data as JSON", async () => {
    const texts = [
      "plain",
      "",
      " padded ",
      "a,b|c\td",
      'quote " and \\',
      "line\nbreak: - [2]{x}:",
      "true",
      "null",
      "042",
      "1e3",
      "Größe 日本 🎉",
      "# x",
    ];
    for (const [data, cursor] of [
      [[], null],
      [texts.map((name, i) => ({ id: String(i), name })), "eyJhIjoxfQ"],
      [[{ id: "1" }, { id: "2", name: "other fields" }], null],
      [
        [
          { n: 1.5, big: 1e21, none: null, at: new Date(0), tags: ["a", "1"] },
          { n: -0.001, big: 0, none: null, at: new Date(1), tags: [] },
        ],
        null,
      ],
      [[{ nested: { list: [{ a: 1, b: { c: "x" } }], empty: {} } }], null],
    ] as const) {
      const json = await answer([...data], cursor).json();
      const toon = await answer([...data], cursor, {
        query: "?format=toon",
      }).text();
      expect(decode(toon)).toEqual(json);
    }
  });

  it("is smaller than JSON for 25 workspaces", async () => {
    const data = Array.from({ length: 25 }, (_, i) => ({
      id: `0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e${10 + i}`,
      name: `Workspace ${i}`,
    }));
    const cursor = encodeCursor(data.at(-1)!);
    const size = async (query: string) =>
      (await answer(data, cursor, { query }).arrayBuffer()).byteLength;
    const [json, toon] = [await size(""), await size("?format=toon")];
    expect(toon).toBeLessThan(json * 0.8);
  });
});
