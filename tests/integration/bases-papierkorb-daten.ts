import { randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseEntry,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseTable,
  createBaseView,
  deleteBaseEntry,
  deleteBaseField,
  deleteBaseTable,
  getBase,
  getBaseEntry,
  getBaseField,
  getBaseTable,
  listBaseEntries,
  listBaseFields,
  listBaseTrash,
  listBaseViews,
  resolveAllBaseOptions,
  restoreBaseEntry,
  restoreBaseField,
  restoreBaseTable,
  type TrashedBaseObject,
} from "@/lib/bases";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// What the tests of the trash of bases share: accounts, two workspaces and two linked tables. A test
// file mocks "@/lib/db" with psql-db.ts, so the operations run against the runtime role. The worker is
// the one of the stack.

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // of every base
  "editor", // of both bases
  "reader", // of both bases
  "half", // manages the orders, does not see the goods
  "plain", // member of the workspace without a role in the bases
  "stranger", // of no workspace
  "outsider", // admin of another workspace
  "gone", // is deleted in a test
] as const;
export type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
export const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
export const ws = { own: randomUUID(), other: randomUUID() };
export const actor = (n: Name): Actor => ({ accountId: ids[n] });
export const manager = actor("manager");

export const sql = (text: string) => psql("postgres", text);
export const json = <T>(text: string) => JSON.parse(sql(text)) as T;
export const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
/** One transaction of the runtime role for the account. Errors stay in the output. */
export const acting = (n: Name, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statements}
COMMIT;`,
  );

export function send(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  who: Name = "manager",
  body?: object,
  version?: number,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
}

export function setUp(): void {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const inWorkspace = names.filter((n) => n !== "stranger" && n !== "outsider");
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-trash-${run}' || '@' || 'buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Papierkorb 1 ${run}'), ('${ws.other}', 'Papierkorb 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...inWorkspace.map((n) => member(ws.own, n, "member")),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'Agent ${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
}
export const tearDown = () =>
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.instance_admin WHERE user_id = '${ids.outsider}';
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`);

type With<R, S> = R extends { status: infer Any }
  ? S extends Any
    ? R
    : never
  : never;
/** The result, if it has this status. */
export function got<R extends { status: string }, S extends R["status"]>(
  result: R,
  status: S,
): With<R, S> {
  expect(result, JSON.stringify(result)).toMatchObject({ status });
  return result as With<R, S>;
}

export async function newBase(
  name: string,
  members: Partial<Record<Name, "manager" | "editor" | "viewer">> = {},
): Promise<string> {
  const { id } = got(
    await createBase(manager, ws.own, { name }),
    "created",
  ).base;
  for (const [n, key] of Object.entries(members)) {
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${id}', '${ws.own}', 'base', '${ids[n as Name]}', ${role(`project_${key}`)});`);
  }
  return id;
}

/** name is the id of the field that names the entries. */
export type Table = { base: string; id: string; name: string };
export async function newTable(base: string, name: string): Promise<Table> {
  const { id } = got(
    await createBaseTable(manager, base, { name }),
    "created",
  ).table;
  const fields = await listBaseFields(manager, base, id, {
    limit: 1,
    after: null,
  });
  return { base, id, name: fields!.items[0]!.id };
}
export const addField = async (
  { base, id }: Table,
  input: Parameters<typeof createBaseField>[3],
) => got(await createBaseField(manager, base, id, input), "created").field;
type Values = Record<string, unknown>;
export const addEntry = async ({ base, id }: Table, values: Values) =>
  got(await createBaseEntry(manager, base, id, { values }), "created").entry.id;
export const readEntry = async ({ base, id }: Table, entry: string) =>
  (await getBaseEntry(manager, base, id, entry))!;
export async function change(table: Table, entry: string, values: Values) {
  const { version } = await readEntry(table, entry);
  return changeBaseEntry(manager, table.base, table.id, entry, {
    version,
    values,
  });
}

export const remove = {
  table: async ({ base, id }: Table) => {
    const { version } = (await getBaseTable(manager, base, id))!;
    return got(await deleteBaseTable(manager, base, id, version), "deleted")
      .table;
  },
  field: async ({ base, id }: Table, field: string) => {
    const { version } = (await getBaseField(manager, base, id, field))!;
    return got(
      await deleteBaseField(manager, base, id, field, version),
      "deleted",
    ).field;
  },
  entry: async (table: Table, entry: string) => {
    const { version } = await readEntry(table, entry);
    return got(
      await deleteBaseEntry(manager, table.base, table.id, entry, version),
      "deleted",
    ).entry;
  },
};
export const restore = {
  table: async ({ base, id }: Table, { version }: TrashedBaseObject) =>
    got(await restoreBaseTable(manager, base, id, version), "restored"),
  field: async ({ base, id }: Table, field: TrashedBaseObject) =>
    got(
      await restoreBaseField(manager, base, id, field.id, field.version),
      "restored",
    ),
  entry: async ({ base, id }: Table, entry: TrashedBaseObject) =>
    got(
      await restoreBaseEntry(manager, base, id, entry.id, entry.version),
      "restored",
    ),
};
export const trashOf = async (base: string) =>
  got(
    await listBaseTrash(manager, base, { limit: 100, after: null }),
    "ok",
  ).items.map(({ kind, id }) => `${kind} ${id}`);

/** Two linked tables of two bases, with what reads through the link and what reads that. */
export async function shop() {
  const editing = { editor: "editor", reader: "viewer" } as const;
  const orders = await newTable(
    await newBase("Verkauf", { ...editing, half: "manager" }),
    "Aufträge",
  );
  const goods = await newTable(await newBase("Lager", editing), "Waren");
  const { id: price } = await addField(goods, {
    name: "Preis",
    type: "number",
  });
  const { id: taxed } = await addField(goods, {
    name: "Brutto",
    type: "formula",
    formula: "Preis * 2",
  });
  const made = await addField(orders, {
    name: "Waren",
    type: "link",
    link: {
      kind: "entry",
      tableId: goods.id,
      multiple: true,
      otherSide: { name: "Aufträge", multiple: true },
    },
  });
  const [link, back] = [made.id, made.link!.target!.fieldId!];
  const { id: amount } = await addField(orders, {
    name: "Menge",
    type: "number",
  });
  const calculate = async (name: string, formula: string) =>
    (await addField(orders, { name, type: "formula", formula })).id;
  const total = await calculate("Summe", "SUM({Waren.Brutto}) * Menge");
  const twice = await calculate("Doppelt", "Menge * 2");
  const fourfold = await calculate("Vierfach", "Doppelt * 2");
  const { id: most } = await addField(orders, {
    name: "Teuerste",
    type: "lookup",
    lookup: { linkFieldId: link, aggregation: "max", fieldId: taxed },
  });
  const [a, b, c] = [
    await addEntry(goods, { [goods.name]: "a", [price]: 1 }),
    await addEntry(goods, { [goods.name]: "b", [price]: 2 }),
    await addEntry(goods, { [goods.name]: "c", [price]: 3 }),
  ];
  const first = await addEntry(orders, {
    [orders.name]: "erster",
    [amount]: 2,
    [link]: [c, a, b],
  });
  const second = await addEntry(orders, {
    [orders.name]: "zweiter",
    [amount]: 3,
    [link]: [b, c],
  });
  // An order of its own at the other end.
  got(await change(goods, b, { [back]: [second, first] }), "changed");
  const { view } = got(
    await createBaseView(manager, orders.base, orders.id, {
      name: "Große",
      presentation: "table",
      options: {
        sort: [{ fieldId: twice, descending: true }],
        fields: [amount, link],
        summaries: { [amount]: "sum" },
        filter: {
          match: "all",
          conditions: [{ fieldId: amount, comparison: "gt", values: [1] }],
        },
      },
    }),
    "created",
  );
  got(
    await createBaseView(actor("reader"), orders.base, orders.id, {
      name: "Nur meine",
      presentation: "table",
      options: { fields: [amount] },
    }),
    "created",
  );
  return {
    orders,
    goods,
    price,
    taxed,
    link,
    back,
    amount,
    total,
    twice,
    fourfold,
    most,
    a,
    b,
    c,
    first,
    second,
    view,
  };
}

/** Waits until the worker has calculated what is kept in the table. */
async function calculated(table: string): Promise<void> {
  const left = await waitFor(
    async () =>
      sql(`SELECT count(*) FROM app.job WHERE type = 'bases.calculate' AND key = '${table}'
             AND status IN ('queued', 'running')`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(left, "jobs that are not done").toBe("0");
}
const withoutVersions = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutVersions);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "version" && key !== "updatedAt")
      .map(([key, inner]) => [key, withoutVersions(inner)]),
  );
};
/** Everything of these tables as the manager reads it, except for versions and times of change. */
export async function stateOf(...tables: Table[]): Promise<unknown> {
  const all = { limit: 100, after: null };
  const states = [];
  for (const { id } of tables) await calculated(id);
  for (const { base, id } of tables) {
    const views = (await listBaseViews(manager, base, id, all))?.items ?? [];
    states.push({
      tables: (await getBase(manager, base))!.tables,
      table: await getBaseTable(manager, base, id),
      fields: await listBaseFields(manager, base, id, all),
      entries: await listBaseEntries(manager, base, id, all),
      views,
      resolved: await resolveAllBaseOptions(
        manager,
        base,
        id,
        views.map(({ options }) => options),
      ),
    });
  }
  return withoutVersions(states);
}

type Kind = TrashedBaseObject["kind"];
/** The time that its workspace keeps it is over. */
export const expire = (kind: Kind, ...objects: string[]) =>
  admin(
    `UPDATE app.base_${kind}_with_trash SET deleted_at = now() - interval '9999 days' WHERE id IN (${objects.map((id) => `'${id}'`).join(",")});`,
  );
export const isStored = (kind: Kind, id: string) =>
  sql(`SELECT count(*) FROM app.base_${kind}_with_trash WHERE id = '${id}'`) ===
  "1";
/** Lets the worker delete what is over, until none of it is left. */
export async function purge(...objects: [Kind, string][]): Promise<void> {
  psql("buketz_app", "INSERT INTO job (type) VALUES ('bases.purge')");
  const left = await waitFor(
    async () => objects.filter(([kind, id]) => isStored(kind, id)),
    (still) => still.length === 0,
    60_000,
    200,
  );
  expect(left).toEqual([]);
}
