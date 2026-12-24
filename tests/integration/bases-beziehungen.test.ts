import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  arrangeBaseDiagram,
  createBase,
  createBaseField,
  createBaseTable,
  deleteBaseTable,
  getBaseDiagram,
  getBaseLinkEditing,
  getBaseTable,
  listBaseLinkTargets,
  listBaseLookupChoices,
  type NewBaseFieldLink,
} from "@/lib/bases";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psqlSession } from "./stack";

// The relations of a base and the places of their cards, against the runtime role through psql-db.ts, the
// contract over HTTP.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages all three bases
  "editor", // edits the base, sees neither the secret one nor manages anything
  "plain", // member of the workspace without a role in the base
  "stranger", // of no workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const tokens = {
  manager: createApiTokenValue(),
  editor: createApiTokenValue(),
  plain: createApiTokenValue(),
};
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const WITHOUT_ACCESS = ["plain", "stranger", "outsider"] as const;
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
function done<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as Extract<T, { status: S }>;
}

const newBase = async (name: string) =>
  done(await createBase(actor("manager"), ws.own, { name }), "created").base.id;
const newTable = async (base: string, name: string) =>
  done(await createBaseTable(actor("manager"), base, { name }), "created").table
    .id;
const addLink = async (
  base: string,
  table: string,
  name: string,
  link: NewBaseFieldLink,
) =>
  done(
    await createBaseField(actor("manager"), base, table, {
      name,
      type: "link",
      link,
    }),
    "created",
  ).field;

let base: string, open: string, secret: string;
let wines: string, suppliers: string, hidden: string;
let supplier: string, tasks: string, secretLink: string, incoming: string;

const read = async (who: Name, at = base) =>
  (await getBaseDiagram(actor(who), at))!;
const arrange = (who: Name, node: string, x = 10, at = base) =>
  arrangeBaseDiagram(actor(who), at, { moved: [{ node, x, y: 20 }] });

beforeAll(async () => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-base-bez-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'BaseBez 1 ${run}'), ('${ws.other}', 'BaseBez 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "editor", "member"),
    member(ws.own, "plain", "member"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${(["manager", "editor", "plain"] as const).map((n) => `('${ids[n]}', 'base-bez ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
  base = await newBase("Sortiment");
  open = await newBase("Einkauf");
  secret = await newBase("Geheim");
  for (const place of [base, open]) {
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place}', '${ws.own}', 'base', '${ids.editor}', ${role("project_editor")});`);
  }
  wines = await newTable(base, "Weine");
  suppliers = await newTable(open, "Lieferanten");
  hidden = await newTable(secret, "Verschlusssache");
  supplier = (
    await addLink(base, wines, "Lieferant", {
      kind: "entry",
      tableId: suppliers,
      multiple: false,
      otherSide: { name: "Weine", multiple: true },
    })
  ).id;
  tasks = (
    await addLink(base, wines, "Aufgaben", { kind: "task", multiple: true })
  ).id;
  secretLink = (
    await addLink(base, wines, "Akte", {
      kind: "entry",
      tableId: hidden,
      multiple: true,
    })
  ).id;
  incoming = (
    await addLink(secret, hidden, "Wein", {
      kind: "entry",
      tableId: wines,
      multiple: false,
    })
  ).id;
});

afterAll(() =>
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${names.map((n) => `'${ids[n]}'`).join(",")}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.base_diagram_position WHERE workspace_id = '${ws.own}') THEN RAISE EXCEPTION 'positions are left'; END IF;
END $$;
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

describe("the relations of a base", () => {
  it("shows whoever sees everything the tables and links of both directions", async () => {
    const diagram = await read("manager");
    expect(
      diagram.tables.map(({ name, baseName }) => [name, baseName]),
    ).toEqual([
      ["Weine", null],
      ["Lieferanten", "Einkauf"],
      ["Verschlusssache", "Geheim"],
    ]);
    expect(
      diagram.relations.map(({ fieldId, to, many, shared }) => ({
        fieldId,
        to,
        many,
        shared,
      })),
    ).toEqual([
      { fieldId: supplier, to: suppliers, many: false, shared: true },
      { fieldId: tasks, to: "task", many: true, shared: true },
      { fieldId: secretLink, to: hidden, many: true, shared: true },
      { fieldId: incoming, to: wines, many: false, shared: true },
    ]);
    expect(diagram.canArrange).toBe(true);
  });

  it("tells nothing of a target that the account does not see", async () => {
    const diagram = await read("editor");
    expect(diagram.relations.map(({ fieldId, to }) => [fieldId, to])).toEqual([
      [supplier, suppliers],
      [tasks, "task"],
      [secretLink, "hidden"],
    ]);
    const told = JSON.stringify(diagram);
    for (const secretly of [secret, hidden, incoming, "Verschlusssache"]) {
      expect(told).not.toContain(secretly);
    }
    expect(diagram.canArrange).toBe(false);
  });

  it("does not exist for anybody without access", async () => {
    for (const who of WITHOUT_ACCESS) {
      expect(await getBaseDiagram(actor(who), base), who).toBeNull();
      expect(await arrange(who, wines), who).toEqual({ status: "not_found" });
    }
    expect((await read("manager")).positions).toEqual([]);
  });

  it("is arranged by managers alone, for everybody", async () => {
    expect(await arrange("editor", wines)).toEqual({ status: "forbidden" });
    expect(
      await arrangeBaseDiagram(actor("manager"), base, {
        moved: [{ node: wines, x: 30, y: 40 }],
        placed: [
          { node: wines, x: 0, y: 0 },
          { node: hidden, x: 500, y: 0 },
          { node: "task", x: 250, y: 0 },
        ],
      }),
    ).toEqual({ status: "arranged" });
    // A card that has a place keeps it when it is only named as placed.
    expect(await arrange("manager", wines, 60)).toEqual({ status: "arranged" });
    expect((await read("manager")).positions).toHaveLength(3);
    expect((await read("editor")).positions).toEqual([
      { node: wines, x: 60, y: 20 },
      { node: "task", x: 250, y: 0 },
    ]);
  });

  it("takes no place off the sheet and none for an unknown table", async () => {
    const invalid = { status: "invalid_position" };
    expect(await arrange("manager", wines, -1)).toEqual(invalid);
    expect(await arrange("manager", wines, 20_001)).toEqual(invalid);
    expect(await arrange("manager", randomUUID())).toEqual(invalid);
    expect(await arrange("manager", "nothing")).toEqual(invalid);
  });

  it("keeps the database to the same rights", async () => {
    const acting = (n: Name, statement: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statement}
COMMIT;`,
      );
    expect(
      acting(
        "editor",
        `INSERT INTO app.base_diagram_position VALUES ('${ws.own}', '${base}', NULL, 'page', 1, 1);`,
      ),
    ).toContain("ERROR");
    acting("editor", `UPDATE app.base_diagram_position SET x = 1;`);
    expect((await read("manager")).positions).toContainEqual({
      node: wines,
      x: 60,
      y: 20,
    });
  });

  it("offers targets, lookups and the window of a link to managers alone", async () => {
    for (const who of ["editor", ...WITHOUT_ACCESS] as const) {
      expect(await listBaseLinkTargets(actor(who), base), who).toBeNull();
      expect(
        await listBaseLookupChoices(actor(who), base, wines),
        who,
      ).toBeNull();
      expect(
        await getBaseLinkEditing(actor(who), base, wines, supplier),
        who,
      ).toBeNull();
    }
    const targets = (await listBaseLinkTargets(actor("manager"), base))!;
    expect(
      targets.map(({ name, baseName, otherSide }) => [
        name,
        baseName,
        otherSide,
      ]),
    ).toEqual([
      ["Weine", null, "ok"],
      ["Lieferanten", "Einkauf", "ok"],
      ["Verschlusssache", "Geheim", "ok"],
    ]);
    const links = (await listBaseLookupChoices(actor("manager"), base, wines))!;
    expect(links.map(({ fieldId }) => fieldId)).toEqual([
      supplier,
      tasks,
      secretLink,
    ]);
    expect(links[0]!.fields).toEqual([
      expect.objectContaining({ name: "Name", aggregations: ["list"] }),
    ]);
    expect(links[1]!.fields).toEqual([]);
    expect(
      await getBaseLinkEditing(actor("manager"), base, wines, supplier),
    ).toMatchObject({
      tableName: "Weine",
      target: { name: "Lieferanten", baseName: "Einkauf" },
      other: { name: "Weine", multiple: true },
    });
  });

  it("answers over the API with the same rights", async () => {
    const send = async (
      n: keyof typeof tokens,
      method: string,
      body?: object,
    ) => {
      const response = await fetch(
        new URL(`/api/v1/bases/${base}/layout`, baseUrl),
        {
          method,
          headers: {
            Authorization: `Bearer ${tokens[n].token}`,
            ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
            ...(body && { "Content-Type": "application/json" }),
          },
          body: body && JSON.stringify(body),
        },
      );
      return { status: response.status, body: await response.json() };
    };
    const body = { positions: [{ node: "page", x: 5, y: 6 }] };
    expect((await send("editor", "PATCH", body)).status).toBe(403);
    expect((await send("plain", "GET")).status).toBe(404);
    const patched = await send("manager", "PATCH", body);
    expect(patched.status).toBe(200);
    expect(patched.body.positions).toContainEqual(body.positions[0]);
    expect((await send("editor", "GET")).body.positions).toContainEqual(
      body.positions[0],
    );
  });

  it("leaves out a deleted table, and keeps an archived base as it is", async () => {
    const extra = await newTable(base, "Weg");
    expect(await arrange("manager", extra)).toEqual({ status: "arranged" });
    const { version } = (await getBaseTable(actor("manager"), base, extra))!;
    done(
      await deleteBaseTable(actor("manager"), base, extra, version),
      "deleted",
    );
    const diagram = await read("manager");
    expect(JSON.stringify(diagram)).not.toContain(extra);

    admin(`UPDATE app.base SET archived_at = now() WHERE id = '${base}';`);
    expect(await arrange("manager", wines)).toEqual({ status: "archived" });
    expect((await read("manager")).canArrange).toBe(false);
  });
});
