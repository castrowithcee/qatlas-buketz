import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { encodeCursor } from "@/lib/api/query";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psqlSession } from "./stack";

// Bases over HTTP and in the search, as an agent with a token uses them. Accounts, workspaces and
// tokens are created and removed with SQL.
const run = randomBytes(4).toString("hex");
// "narrow" is the manager again, with a token for one other base.
const names = [
  "manager",
  "narrow",
  "guest",
  "plain",
  "stranger",
  "outsider",
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
ids.narrow = ids.manager;
const accounts = [...new Set(Object.values(ids))];
const tok = Object.fromEntries(
  names.map((n) => [n, createApiTokenValue()]),
) as Record<Name, ReturnType<typeof createApiTokenValue>>;
const ws = { own: randomUUID(), other: randomUUID() };
const elsewhere = randomUUID(); // a second base of the manager

const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

const send = (
  method: "GET" | "POST" | "PATCH",
  path: string,
  who: Name = "manager",
  body?: object,
  key: string = randomUUID(),
) =>
  fetch(new URL(`/api/v1/${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tok[who].token}`,
      ...(method === "GET"
        ? {}
        : { "Content-Type": "application/json", "Idempotency-Key": key }),
    },
    body: body && JSON.stringify(body),
    redirect: "manual",
  });

async function ok<T = Record<string, unknown>>(
  response: Promise<Response>,
  status = 200,
): Promise<T> {
  const answer = await response;
  const body = await answer.json();
  expect(answer.status, JSON.stringify(body)).toBe(status);
  return body as T;
}
async function refused(
  response: Promise<Response>,
  status: number,
  code: string,
) {
  const body = await ok<{ error: { code: string } }>(response, status);
  expect(body.error.code).toBe(code);
}

type Table = { id: string; name: string; version: number };
type Found = {
  data: { kind: string; id: string; title: string }[];
  counts: Record<string, { count: number }>;
};
const find = (q: string, who: Name = "manager") =>
  ok<Found>(send("GET", `search?${new URLSearchParams({ q })}`, who));
const hits = async (q: string, who: Name = "manager") =>
  (await find(q, who)).data.map(({ kind, id }) => `${kind} ${id}`);

let base = "";
const tables: Table[] = [];

beforeAll(async () => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const users = names
    .filter((n) => n !== "narrow")
    .map(
      (n) => `('${ids[n]}', '${n}', '${n}-basesapi-${run}@buketz.test', true)`,
    );
  const tokens = names.map(
    (n) =>
      `('${ids[n]}', 'bases ${n} ${run}', '${tok[n].hash}', '${tok[n].displayPrefix}', ${n === "narrow" ? `'{}', '{${elsewhere}}'` : "NULL, NULL"})`,
  );
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ${users.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Bases API 1 ${run}'), ('${ws.other}', 'Bases API 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "guest", "guest"),
    member(ws.own, "plain", "member"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.base (id, workspace_id, name) VALUES ('${elsewhere}', '${ws.own}', 'Nebenlager');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${elsewhere}', '${ws.own}', 'base', '${ids.manager}', ${role("project_manager")});
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES ${tokens.join(",")};`);

  // What an agent does alone: a base with three tables.
  base = (
    await ok<{ id: string }>(
      send("POST", `workspaces/${ws.own}/bases`, "manager", {
        name: "Zitrone",
        description: "Quittenbestand",
      }),
      201,
    )
  ).id;
  for (const [name, description] of [
    ["Aprikose", "Mirabellensorten"],
    ["Birne", ""],
    ["Kirsche", ""],
  ]) {
    tables.push(
      await ok<Table>(
        send("POST", `bases/${base}/tables`, "manager", { name, description }),
        201,
      ),
    );
  }
});

beforeEach(() => {
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE name LIKE 'bases % ${run}');`);
});

afterAll(() => {
  const list = accounts.map((id) => `'${id}'`).join(",");
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${list});`);
});

describe("bases over the API", () => {
  it("reads and lists the base and its tables", async () => {
    const read = await ok<{ tables: { name: string; entryCount: number }[] }>(
      send("GET", `bases/${base}`),
    );
    expect(read.tables.map((t) => [t.name, t.entryCount])).toEqual([
      ["Aprikose", 0],
      ["Birne", 0],
      ["Kirsche", 0],
    ]);
    const first = await ok<{ data: Table[]; nextCursor: string }>(
      send("GET", `bases/${base}/tables?limit=2`),
    );
    const rest = await ok<{ data: Table[] }>(
      send("GET", `bases/${base}/tables?cursor=${first.nextCursor}`),
    );
    expect([...first.data, ...rest.data].map((t) => t.id)).toEqual(
      tables.map((t) => t.id),
    );
    const list = await ok<{ data: { id: string }[] }>(
      send("GET", `workspaces/${ws.own}/bases`),
    );
    expect(list.data.map((b) => b.id).sort()).toEqual([base, elsewhere].sort());
  });

  it("creates one table for two requests at once with one Idempotency-Key", async () => {
    const key = randomUUID();
    const add = () =>
      ok<Table>(
        send(
          "POST",
          `bases/${elsewhere}/tables`,
          "manager",
          { name: "Einmal" },
          key,
        ),
        201,
      );
    const [first, second] = await Promise.all([add(), add()]);
    expect(second).toEqual(first);
    const list = await ok<{ data: Table[] }>(
      send("GET", `bases/${elsewhere}/tables`),
    );
    expect(list.data.map((t) => t.id)).toEqual([first.id]);
  });

  it("moves and duplicates tables, with versions and its error codes", async () => {
    const [first, , last] = tables as [Table, Table, Table];
    const path = `bases/${elsewhere}/tables`;
    const table = await ok<Table>(
      send("POST", path, "manager", { name: "Vorlage" }),
      201,
    );
    const copy = await ok<Table>(
      send("POST", `${path}/${table.id}/duplicate`, "manager", {
        name: "Kopie",
      }),
      201,
    );
    await ok(
      send("PATCH", `${path}/${copy.id}`, "manager", {
        version: copy.version,
        after: null,
      }),
    );
    const list = await ok<{ data: Table[] }>(send("GET", path));
    expect(list.data[0]!.id).toBe(copy.id);
    await refused(
      send("PATCH", `${path}/${table.id}`, "manager", {
        version: table.version + 1,
        name: "x",
      }),
      409,
      "version_conflict",
    );
    await refused(
      send("PATCH", `bases/${base}/tables/${first.id}`, "manager", {
        version: first.version,
        after: table.id,
      }),
      400,
      "invalid_after",
    );
    await ok(
      send("PATCH", `bases/${elsewhere}`, "manager", {
        version: 1,
        archived: true,
      }),
    );
    await refused(
      send("POST", path, "manager", { name: "x" }),
      409,
      "base_archived",
    );
    // A table is only reached through its own base.
    await refused(
      send("GET", `bases/${elsewhere}/tables/${last.id}`),
      404,
      "not_found",
    );
  });

  it("adds and changes fields and options, also in a batch", async () => {
    const table = await ok<Table>(
      send("POST", `bases/${base}/tables`, "manager", { name: "Felder" }),
      201,
    );
    const path = `bases/${base}/tables/${table.id}/fields`;
    const price = await ok<{ id: string; version: number; format: object }>(
      send("POST", path, "manager", {
        name: "Preis",
        type: "number",
        format: { kind: "currency", currency: "EUR" },
        defaultValue: 0,
      }),
      201,
    );
    expect(price.format).toEqual({ kind: "currency", currency: "EUR" });
    const color = await ok<{ id: string }>(
      send("POST", path, "manager", { name: "Farbe", type: "single_select" }),
      201,
    );
    const option = await ok<{ id: string; version: number; color: string }>(
      send("POST", `${path}/${color.id}/options`, "manager", { name: "Rot" }),
      201,
    );
    expect(option.color).toBe("gray");
    await refused(
      send("POST", `${path}/${color.id}/options`, "manager", {
        name: "x",
        color: "#f00",
      }),
      400,
      "invalid_request",
    );
    await ok(
      send("PATCH", `${path}/${color.id}/options/${option.id}`, "manager", {
        version: option.version,
        active: false,
      }),
    );
    await refused(
      send("POST", `${path}/${price.id}/options`, "manager", { name: "x" }),
      409,
      "no_options",
    );
    await refused(
      send("POST", path, "manager", {
        name: "x",
        type: "created_at",
        required: true,
      }),
      400,
      "computed_type",
    );
    const batch = await ok<{ results: { status: number }[] }>(
      send("POST", "batch", "manager", {
        operations: [
          {
            method: "POST",
            path: `/api/v1/${path}`,
            body: { name: "Web", type: "url" },
          },
          {
            method: "PATCH",
            path: `/api/v1/${path}/${price.id}`,
            body: { version: price.version, name: "Betrag" },
          },
        ],
      }),
    );
    expect(batch.results.map(({ status }) => status)).toEqual([201, 200]);
    const list = await ok<{ data: { name: string }[] }>(send("GET", path));
    expect(list.data.map(({ name }) => name)).toEqual([
      "Name",
      "Betrag",
      "Farbe",
      "Web",
    ]);
  });

  it("refuses a token for members and groups", async () => {
    for (const path of ["members", "groups"]) {
      await refused(
        send("POST", `bases/${base}/${path}`, "manager", {}),
        403,
        "token_not_allowed",
      );
    }
  });

  it("finds the base by its own words and those of its tables", async () => {
    for (const q of [
      "=zitrone",
      "=quittenbestand",
      "=aprikose",
      "=mirabellensorten",
    ]) {
      expect(await hits(q), q).toEqual([`base ${base}`]);
    }
    expect((await find("=aprikose")).counts.base!.count).toBe(1);
  });

  it("tells nobody else of the base, on no way of reading", async () => {
    const changes = (who: Name) =>
      send(
        "GET",
        `workspaces/${ws.own}/changes?limit=100&after=${encodeCursor({ workspaceId: ws.own, seq: 0 })}`,
        who,
      );
    const secrets = [base, ...tables.map((t) => t.id)];
    expect(await (await changes("manager")).text()).toContain(base);
    for (const who of [
      "narrow",
      "guest",
      "plain",
      "stranger",
      "outsider",
    ] as const) {
      for (const path of [
        `bases/${base}`,
        `bases/${base}/tables`,
        `bases/${base}/tables/${tables[0]!.id}`,
        `bases/${base}/members`,
        `bases/${base}/groups`,
      ]) {
        await refused(send("GET", path, who), 404, "not_found");
      }
      const member = who !== "stranger" && who !== "outsider";
      const list = await send("GET", `workspaces/${ws.own}/bases`, who);
      expect(list.status, who).toBe(member ? 200 : 404);
      const feed = await changes(who);
      expect(feed.status, who).toBe(member ? 200 : 404);
      for (const text of [await list.text(), await feed.text()]) {
        for (const id of secrets) expect(text, who).not.toContain(id);
      }
      for (const q of ["=zitrone", "=aprikose"]) {
        const found = await find(q, who);
        expect(found.data, `${who} ${q}`).toEqual([]);
        expect(found.counts.base!.count, `${who} ${q}`).toBe(0);
      }
    }
    // The narrowed token reaches its own base, so the refusals above are not those of a dead one.
    await ok(send("GET", `bases/${elsewhere}`, "narrow"));
  });

  // Last, it renames what the tests above search for.
  it("finds a renamed base and table by the new name only", async () => {
    await ok(
      send("PATCH", `bases/${base}`, "manager", {
        version: 1,
        name: "Walnuss",
      }),
    );
    await ok(
      send("PATCH", `bases/${base}/tables/${tables[0]!.id}`, "manager", {
        version: tables[0]!.version,
        name: "Holunder",
      }),
    );
    expect(await hits("=walnuss")).toEqual([`base ${base}`]);
    expect(await hits("=holunder")).toEqual([`base ${base}`]);
    expect(await hits("=zitrone")).toEqual([]);
    expect(await hits("=aprikose")).toEqual([]);
  });
});
