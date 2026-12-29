import { randomBytes, randomUUID } from "node:crypto";
import Ajv2020 from "ajv/dist/2020";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { encodeCursor } from "@/lib/api/query";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl } from "./stack";
import {
  accounts,
  addComment,
  addFile,
  addTask,
  places,
  setUp,
  sql,
  tearDown,
  ws,
} from "./suche-daten";

vi.mock("@/lib/db", async () => import("./psql-db"));

// The search and the synonyms over HTTP. What the search finds in detail is tested with the
// operations in the other suche-*.test.ts.

const run = randomBytes(4).toString("hex");
const names = [
  "editor",
  "viewer",
  "none",
  "admin",
  "outsider",
  "onlyA",
] as const;
type Name = (typeof names)[number];
const tok = Object.fromEntries(
  names.map((n) => [n, createApiTokenValue()]),
) as Record<Name, ReturnType<typeof createApiTokenValue>>;
const accountOf = (n: Name) => (n === "onlyA" ? accounts.editor : accounts[n]);

type Hit = Record<string, unknown> & { id: string; title: string };
type Result = {
  data: Hit[];
  nextCursor: string | null;
  counts?: Record<string, { count: number; more: boolean }>;
  notes: string[];
};

const get = (path: string, who: Name | null = "editor") =>
  fetch(new URL(path, baseUrl), {
    headers: who ? { Authorization: `Bearer ${tok[who].token}` } : {},
    redirect: "manual",
  });

async function find(
  parameters: Record<string, string>,
  who: Name = "editor",
): Promise<Result> {
  const response = await get(
    `/api/v1/search?${new URLSearchParams(parameters)}`,
    who,
  );
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body;
}

const titles = async (
  parameters: Record<string, string>,
  who: Name = "editor",
) => (await find(parameters, who)).data.map(({ title }) => title).sort();

const send = (
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body: object | null,
  who: Name | null = "admin",
  headers: Record<string, string> = {},
) =>
  fetch(new URL(path, baseUrl), {
    method,
    headers: {
      ...(who ? { Authorization: `Bearer ${tok[who].token}` } : {}),
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body: body === null ? undefined : JSON.stringify(body),
  });

async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}

let openStatus = "";
let red = "";

beforeAll(() => {
  setUp();
  const first = addTask({
    title: "Sache eins",
    changedAt: "2026-01-10T00:00:00Z",
  });
  addTask({
    title: "Sache zwei",
    in: ["c"],
    by: "outsider",
    changedAt: "2026-01-10T23:59:59.999Z",
  });
  addTask({
    title: "Probe drei",
    description: "Sache",
    in: ["b"],
    changedAt: "2026-01-11T00:00:00Z",
  });
  addComment(first, "Sache besprochen");
  addFile("Sache.pdf");
  addTask({ title: "Rückgabe" });
  addTask({ title: "Retoure" });
  [red, openStatus] = sql(`
WITH l AS (INSERT INTO app.label (workspace_id, name, position, color) VALUES ('${ws.w1}', 'rot', 1, 'red') RETURNING id)
SELECT id FROM l;
SELECT status_id FROM app.task WHERE id = '${first}';`).split("\n") as [
    string,
    string,
  ];
  sql(
    `INSERT INTO app.task_label (task_id, label_id, workspace_id) VALUES ('${first}', '${red}', '${ws.w1}');`,
  );
  sql(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ${names.map((n) => `('${accountOf(n)}', 'api ${n} ${run}', '${tok[n].hash}', '${tok[n].displayPrefix}', ${n === "onlyA" ? `'{}', ARRAY['${places.a}'::uuid]` : "NULL, NULL"})`).join(",")};`);
});

const forgetRequests = () =>
  sql(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE name LIKE 'api % ${run}');`);
beforeEach(() => {
  forgetRequests();
});

afterAll(() => {
  forgetRequests();
  tearDown();
});

const eins = "Sache eins";
const zwei = "Sache zwei";
const drei = "Probe drei";
const file = "Sache.pdf";

describe("GET /api/v1/search", () => {
  it("filters, several values meaning any of them", async () => {
    const q = "Sache";
    // The comment carries the title of its task.
    expect(await titles({ q })).toEqual([drei, eins, eins, zwei, file].sort());
    expect(await titles({ q, workspace: ws.w2 })).toEqual([zwei]);
    expect(await titles({ q, place: `${places.b},${places.c}` })).toEqual(
      [drei, zwei].sort(),
    );
    expect(await titles({ q, kind: "comment,file" })).toEqual(
      [eins, file].sort(),
    );
    expect(await titles({ q, person: accounts.outsider })).toEqual([zwei]);
    expect(await titles({ q, label: red, kind: "task" })).toEqual([eins]);
    expect(
      await titles({ q, status: openStatus, place: places.a, kind: "task" }),
    ).toEqual([eins]);
    expect(
      await titles({ q, from: "2026-01-10", until: "2026-01-10" }),
    ).toEqual([eins, zwei]);
    expect(await titles({ q, titleOnly: "true", kind: "task" })).toEqual(
      [eins, zwei].sort(),
    );
    expect(await titles({ q, archived: "true" })).toEqual([]);
    expect(await titles({ q, archived: "false" })).toHaveLength(5);
    for (const name of [
      "workspace",
      "place",
      "channel",
      "person",
      "status",
      "label",
      "pageType",
      "page",
    ]) {
      expect(await titles({ q, [name]: randomUUID() }), name).toEqual([]);
    }
  });

  it("returns counts beside the list and notes what it did not understand", async () => {
    const one = { count: 1, more: false };
    const none = { count: 0, more: false };
    const result = await find({ q: "Sache", kind: "file" });
    expect(result.data).toHaveLength(1);
    expect(result.notes).toEqual([]);
    expect(result.counts).toEqual({
      task: { count: 3, more: false },
      comment: one,
      file: one,
      project: none,
      teamspace: none,
      base: none,
      personal: none,
      base_table: none,
      base_field: none,
      base_entry: none,
      base_app: none,
      message: none,
      page: none,
      board: none,
    });
    expect((await find({ q: '"Sache' })).notes).toEqual(["unclosed_quote"]);
    expect((await find({ q: "!" })).notes).toContain("no_terms");

    const document = await (await get("/api/v1/openapi.json")).json();
    const validate = new Ajv2020({
      strict: false,
      validateFormats: false,
    }).compile(
      document.paths["/api/v1/search"].get.responses[200].content[
        "application/json"
      ].schema,
    );
    expect(validate(result), JSON.stringify(validate.errors)).toBe(true);
  });

  it("returns the core fields or exactly the requested ones", async () => {
    const [hit] = (await find({ q: "Sache", place: places.c })).data;
    expect(Object.keys(hit!).sort()).toEqual(
      [
        "contentState",
        "deletion",
        "excerpt",
        "id",
        "kind",
        "message",
        "parent",
        "path",
        "person",
        "place",
        "section",
        "shortId",
        "symbol",
        "title",
        "titleMatches",
        "updatedOn",
        "workspace",
      ].sort(),
    );
    expect(hit).toMatchObject({ titleMatches: [[0, 5]], deletion: null });
    const only = await find({ q: "Sache", fields: "id,updatedAt" });
    for (const entry of only.data) {
      expect(Object.keys(entry).sort()).toEqual(["id", "updatedAt"]);
    }
  });

  it("leaves time and person out without the right to the history", async () => {
    const { data } = await find(
      { q: "Sache", kind: "task", fields: "updatedAt,person,updatedOn" },
      "viewer",
    );
    expect(data).toEqual([
      { updatedAt: null, person: null, updatedOn: "2026-01-10" },
    ]);
  });

  it("pages with the cursor, counting on the first page only", async () => {
    const all = (await find({ limit: "100" })).data.map(({ id }) => id);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const result: Result = await find({
        limit: "3",
        ...(cursor ? { cursor } : {}),
      });
      expect(result.counts === undefined).toBe(cursor !== null);
      seen.push(...result.data.map(({ id }) => id));
      cursor = result.nextCursor;
      pages += 1;
    } while (cursor && pages < 20);
    expect(seen).toEqual(all);
  });

  it("answers 400 naming the parameter for what it cannot read", async () => {
    const forged = (change: object) =>
      encodeCursor({
        score: 0,
        at: "2026-01-01T00:00:00.000000Z",
        kind: "task",
        id: randomUUID(),
        byText: true,
        ...change,
      });
    for (const [query, field] of [
      ["kind=pages", "kind.0"],
      ["pageType=abc", "pageType.0"],
      ["page=abc", "page.0"],
      ["workspace=abc", "workspace.0"],
      ["from=2026-02-30", "from"],
      ["from=0000-01-01", "from"],
      ["until=tomorrow", "until"],
      ["archived=yes", "archived"],
      ["state=trash", "state"],
      ["limit=0", "limit"],
      ["fields=score", "fields"],
      ["unknown=1", "unknown"],
      ["cursor=garbage", "cursor"],
      [`cursor=${forged({ score: 3_000_000_000 })}`, "cursor"],
      [`cursor=${forged({ at: "2026-02-30T00:00:00Z" })}`, "cursor"],
      [`cursor=${forged({ at: "0000-01-01T00:00:00Z" })}`, "cursor"],
      [`cursor=${forged({ id: "1" })}`, "cursor"],
      [`cursor=${forged({ byText: "x" })}`, "cursor"],
    ] as const) {
      const error = await refusal(
        await get(`/api/v1/search?${query}`),
        400,
        "invalid_request",
      );
      expect(error.field, query).toBe(field);
    }
  });

  it("needs authentication and finds only what the token and the account see", async () => {
    await refusal(await get("/api/v1/search", null), 401, "unauthenticated");
    expect(await titles({ q: "Sache" }, "onlyA")).toEqual(
      [eins, eins, file].sort(),
    );
    for (const who of ["none", "outsider"] as const) {
      const result = await find({ q: "Sache", workspace: ws.w1 }, who);
      expect(result.data, who).toEqual([]);
      expect(
        Object.values(result.counts!).map(({ count }) => count),
        who,
      ).toEqual(Object.keys(result.counts!).map(() => 0));
    }
  });
});

describe("/api/v1/workspaces/{workspaceId}/synonyms", () => {
  const path = `/api/v1/workspaces/${ws.w1}/synonyms`;

  it("manages the words that stand for each other, with rights and versions", async () => {
    const terms = ["Rückgabe", "Retoure"];
    for (const who of ["editor", "none", "onlyA"] as const) {
      await refusal(await send("POST", path, { terms }, who), 403, "forbidden");
    }
    await refusal(
      await send("POST", path, { terms }, "outsider"),
      404,
      "not_found",
    );
    await refusal(
      await send("POST", path, { terms }, null),
      401,
      "unauthenticated",
    );
    const invalid = await refusal(
      await send("POST", path, { terms: ["AGB", "agb"] }),
      400,
      "invalid_request",
    );
    expect(invalid.field).toBe("terms");

    const key = { "Idempotency-Key": randomUUID() };
    const created = await send("POST", path, { terms }, "admin", key);
    expect(created.status).toBe(201);
    const entry = await created.json();
    expect(entry).toMatchObject({ terms, version: 1 });
    const again = await send("POST", path, { terms }, "admin", key);
    expect(await again.json()).toEqual(entry);
    expect(await titles({ q: "Rückgabe" })).toEqual(["Retoure", "Rückgabe"]);

    const list = await get(`${path}?fields=id,terms,version`, "none");
    expect(await list.json()).toEqual({ data: [entry], nextCursor: null });
    await refusal(await get(path, "outsider"), 404, "not_found");

    const one = `${path}/${entry.id}`;
    const change = { terms: ["Rückgabe", "Umtausch"] };
    await refusal(
      await send("PATCH", one, { ...change, version: 1 }, "editor"),
      403,
      "forbidden",
    );
    const conflict = await refusal(
      await send("PATCH", one, { ...change, version: 7 }),
      409,
      "version_conflict",
    );
    expect(conflict.currentVersion).toBe(1);
    const changed = await send("PATCH", one, { ...change, version: 1 });
    expect(await changed.json()).toEqual({
      id: entry.id,
      ...change,
      version: 2,
    });
    expect(await titles({ q: "Rückgabe" })).toEqual(["Rückgabe"]);

    await refusal(await send("DELETE", one, null), 400, "invalid_request");
    await refusal(
      await send("DELETE", one, null, "admin", { "If-Match": "1" }),
      409,
      "version_conflict",
    );
    const removed = await send("DELETE", one, null, "admin", {
      "If-Match": "2",
    });
    expect(removed.status).toBe(204);
    await refusal(
      await send("DELETE", one, null, "admin", { "If-Match": "2" }),
      404,
      "not_found",
    );
  });
});
