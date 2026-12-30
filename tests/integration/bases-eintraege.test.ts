import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseEntry,
  changeBaseField,
  changeBaseFieldOption,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  getBase,
  getBaseEntry,
  listBaseFields,
  writeBaseEntries,
} from "@/lib/bases";
import type { BaseFieldType } from "@/lib/fields/value";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// The entries of the tables of a base. The operations run against the runtime role through
// psql-db.ts, what the database refuses by itself with SQL, the contract over HTTP.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "editor",
  "reader",
  "plain", // member of the workspace without a role in the base
  "stranger", // of no workspace
  "outsider", // admin of another workspace and of the instance
  "left", // member, leaves the workspace in a test
  "gone", // member, deleted in a test
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const token = createApiTokenValue(); // of the editor
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const manager = actor("manager");
const editor = actor("editor");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const quoted = (value: unknown) =>
  `'${JSON.stringify(value).replace(/'/g, "''")}'`;
/** A statement of the runtime role, that stays when it succeeds. */
const acting = (n: Name, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statement}
COMMIT;`,
  );

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-eintraege-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Einträge 1 ${run}'), ('${ws.other}', 'Einträge 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "editor", "reader", "plain", "left", "gone"] as const).map(
      (n) => member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix)
  VALUES ('${ids.editor}', 'eintraege ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() =>
  admin(`DELETE FROM app.instance_admin WHERE user_id = '${ids.outsider}';
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.account_event WHERE target_id = '${ids.gone}';
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

type Place = { base: string; table: string; name: string };

/** A base with one table, the editor and the reader in it. name is its first field. */
async function setup(): Promise<Place> {
  const made = await createBase(manager, ws.own, { name: `B ${randomUUID()}` });
  if (made.status !== "created") throw new Error(made.status);
  const base = made.base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.editor}', ${role("project_editor")}),
  ('${base}', '${ws.own}', 'base', '${ids.reader}', ${role("project_viewer")});`);
  const table = await createBaseTable(manager, base, { name: "T" });
  if (table.status !== "created") throw new Error(table.status);
  const fields = await listBaseFields(manager, base, table.table.id, {
    limit: 1,
    after: null,
  });
  return { base, table: table.table.id, name: fields!.items[0]!.id };
}

async function addField(
  { base, table }: Place,
  type: BaseFieldType,
  rest: Partial<Parameters<typeof createBaseField>[3]> = {},
): Promise<string> {
  const result = await createBaseField(manager, base, table, {
    name: type,
    type,
    ...rest,
  });
  if (result.status !== "created") throw new Error(result.status);
  return result.field.id;
}
async function addOption({ base, table }: Place, field: string, name: string) {
  const result = await createBaseFieldOption(manager, base, table, field, {
    name,
    color: "gray",
  });
  if (result.status !== "created") throw new Error(result.status);
  return result.option.id;
}
async function deactivate(place: Place, field: string, option: string) {
  const { base, table } = place;
  expect(
    await changeBaseFieldOption(manager, base, table, field, option, {
      version: 1,
      active: false,
    }),
  ).toMatchObject({ status: "changed" });
}

type Input = Parameters<typeof createBaseEntry>[3];
async function add({ base, table }: Place, input: Input = {}) {
  const result = await createBaseEntry(editor, base, table, input);
  if (!("entry" in result)) throw new Error(JSON.stringify(result));
  return result.entry;
}
const change = (
  { base, table }: Place,
  entry: string,
  input: Parameters<typeof changeBaseEntry>[4],
  who = editor,
) => changeBaseEntry(who, base, table, entry, input);
const read = ({ base, table }: Place, entry: string, who = editor) =>
  getBaseEntry(who, base, table, entry);
const stateOf = ({ table }: Place) =>
  sql(
    `SELECT COALESCE(string_agg(e::text, ';' ORDER BY id), '') FROM app.base_entry e WHERE table_id = '${table}'`,
  );
const order = ({ table }: Place) =>
  sql(
    `SELECT string_agg(id::text, ',' ORDER BY position, id) FROM app.base_entry WHERE table_id = '${table}'`,
  ).split(",");

describe("values", () => {
  it("keep empty, 0 and false apart, and name the entry", async () => {
    const place = await setup();
    const number = await addField(place, "number");
    const box = await addField(place, "checkbox");
    const day = await addField(place, "date");
    const entry = await add(place, {
      values: { [place.name]: "It's 100 %", [number]: 0, [box]: false },
      description: " Text ",
    });
    expect(entry).toEqual({
      id: entry.id,
      tableId: place.table,
      name: "It's 100 %",
      values: { [place.name]: "It's 100 %", [number]: 0, [box]: false },
      description: " Text ",
      descriptionRevision: 1,
      version: 1,
    });
    expect(
      await change(place, entry.id, {
        version: 1,
        values: {
          [place.name]: " ",
          [number]: null,
          [box]: null,
          [day]: "2027-02-28",
        },
      }),
    ).toMatchObject({
      status: "changed",
      entry: { name: null, values: { [day]: "2027-02-28" }, version: 2 },
    });
    expect((await read(place, entry.id))!.values).toEqual({
      [day]: "2027-02-28",
    });
  });

  it("get their default and are required", async () => {
    const place = await setup();
    const { base, table } = place;
    const box = await addField(place, "checkbox", { defaultValue: false });
    const old = await add(place, { values: { [box]: null } });
    // Null means empty, not the default.
    expect(old.values).toEqual({});
    const number = await addField(place, "number", { required: true });
    const required = {
      status: "invalid_value",
      fieldId: number,
      message: "The field is required.",
    };
    for (const values of [{}, { [number]: null }]) {
      expect(await createBaseEntry(editor, base, table, { values })).toEqual(
        required,
      );
    }
    const entry = await add(place, { values: { [number]: 0 } });
    expect(entry.values).toEqual({ [number]: 0, [box]: false });
    expect(
      await change(place, entry.id, { version: 1, values: { [number]: null } }),
    ).toEqual(required);
    // Empty since before the field was required.
    expect(
      await change(place, old.id, {
        version: 1,
        values: { [place.name]: "X", [number]: null },
      }),
    ).toMatchObject({ status: "changed", entry: { name: "X" } });
    expect(
      await changeBaseField(manager, base, table, number, {
        version: 1,
        defaultValue: 7,
      }),
    ).toMatchObject({ status: "changed" });
    expect((await add(place)).values).toEqual({ [number]: 7, [box]: false });
  });

  it("keep a deactivated option and an account that left, which nobody chooses again", async () => {
    const place = await setup();
    const color = await addField(place, "single_select");
    const many = await addField(place, "multi_select");
    const who = await addField(place, "person");
    const red = await addOption(place, color, "Rot");
    const [a, b] = [
      await addOption(place, many, "A"),
      await addOption(place, many, "B"),
    ];
    const values = { [color]: red, [many]: [a, b], [who]: ids.left };
    const entry = await add(place, { values });
    const other = await add(place);
    await deactivate(place, color, red);
    await deactivate(place, many, a);
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.left}';`,
    );
    // The same in another order is no change.
    expect(
      await change(place, entry.id, {
        version: 1,
        values: { ...values, [many]: [b, a] },
      }),
    ).toMatchObject({ status: "changed", entry: { values, version: 1 } });
    expect(
      await change(place, entry.id, { version: 1, values: { [many]: [a] } }),
    ).toMatchObject({ entry: { values: { [many]: [a] }, version: 2 } });
    for (const [field, value] of Object.entries(values)) {
      const refused = { status: "invalid_value", fieldId: field };
      expect(
        await change(place, other.id, {
          version: 1,
          values: { [field]: value },
        }),
      ).toMatchObject(refused);
      expect(
        await createBaseEntry(editor, place.base, place.table, {
          values: { [field]: value },
        }),
      ).toMatchObject(refused);
    }
  });

  it("of computed fields come from the entry and are never written", async () => {
    const place = await setup();
    const { base, table } = place;
    const [createdAt, updatedAt, createdBy, updatedBy] = [
      await addField(place, "created_at"),
      await addField(place, "updated_at"),
      await addField(place, "created_by"),
      await addField(place, "updated_by"),
    ];
    const entry = await add(place);
    expect(entry.values).toEqual({
      [createdAt]: expect.stringMatching(/^\d{4}-.*Z$/),
      [updatedAt]: entry.values[createdAt],
      [createdBy]: ids.editor,
      [updatedBy]: ids.editor,
    });
    for (const field of [createdAt, updatedAt, createdBy, updatedBy]) {
      for (const value of [null, ids.manager]) {
        const refused = { status: "invalid_value", fieldId: field };
        expect(
          await createBaseEntry(editor, base, table, {
            values: { [field]: value },
          }),
        ).toMatchObject(refused);
        expect(
          await change(place, entry.id, {
            version: 1,
            values: { [field]: value },
          }),
        ).toMatchObject(refused);
      }
    }
    const changed = await change(
      place,
      entry.id,
      { version: 1, values: { [place.name]: "X" } },
      manager,
    );
    if (!("entry" in changed)) throw new Error(changed.status);
    expect(changed.entry.values).toMatchObject({
      [createdAt]: entry.values[createdAt],
      [createdBy]: ids.editor,
      [updatedBy]: ids.manager,
    });
    expect(changed.entry.values[updatedAt]).not.toBe(entry.values[updatedAt]);
  });
});

describe("changes at the same time", () => {
  it("stay both when they name different things, and conflict otherwise", async () => {
    const place = await setup();
    const number = await addField(place, "number");
    const entry = await add(place);
    const both = await Promise.all([
      change(place, entry.id, { version: 1, values: { [place.name]: "A" } }),
      change(place, entry.id, { version: 1, values: { [number]: 5 } }, manager),
    ]);
    expect(both.map(({ status }) => status)).toEqual(["changed", "changed"]);
    expect(await read(place, entry.id)).toMatchObject({
      values: { [place.name]: "A", [number]: 5 },
      version: 3,
    });

    const same = await Promise.all(
      [6, 7].map((value) =>
        change(place, entry.id, { version: 3, values: { [number]: value } }),
      ),
    );
    expect(same.map(({ status }) => status).sort()).toEqual([
      "changed",
      "version_conflict",
    ]);
    expect(same).toContainEqual({
      status: "version_conflict",
      currentVersion: 4,
    });
    // The order counts like a field.
    const order = (version: number, after: string | null) =>
      change(place, entry.id, { version, after });
    const other = await add(place);
    expect(await order(1, other.id)).toMatchObject({ entry: { version: 5 } });
    expect(await order(4, null)).toEqual({
      status: "version_conflict",
      currentVersion: 5,
    });
    // A version that does not exist yet.
    expect(
      await change(place, entry.id, { version: 6, values: { [number]: 1 } }),
    ).toEqual({ status: "version_conflict", currentVersion: 5 });
    // Nothing new, so no new version.
    expect(
      await change(place, entry.id, {
        version: 5,
        values: { [place.name]: "A" },
      }),
    ).toMatchObject({ status: "changed", entry: { version: 5 } });
  });

  it("do not block each other in batches of opposite order", async () => {
    const place = await setup();
    const number = await addField(place, "number");
    const { base, table } = place;
    const made = await writeBaseEntries(
      editor,
      base,
      table,
      Array.from({ length: 200 }, () => ({})),
    );
    if (made.status !== "written") throw new Error(made.status);
    const entries = made.results.map((r) => ("id" in r ? r.id : ""));
    const write = (list: string[], field: string, value: unknown) =>
      writeBaseEntries(
        editor,
        base,
        table,
        list.map((id) => ({ id, version: 1, values: { [field]: value } })),
      );
    const [first, second] = await Promise.all([
      write(entries, place.name, "X"),
      write(entries.toReversed(), number, 1),
    ]);
    for (const result of [first, second]) {
      if (result!.status !== "written") throw new Error(result!.status);
      expect(new Set(result!.results.map(({ status }) => status))).toEqual(
        new Set(["changed"]),
      );
    }
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry WHERE table_id = '${table}' AND version = 3 AND doc = '{"${place.name}": "X", "${number}": 1}'`,
      ),
    ).toBe("200");
  });
});

describe("the order", () => {
  it("is that of the creation until an entry moves", async () => {
    const place = await setup();
    const [a, b, c] = [
      (await add(place)).id,
      (await add(place)).id,
      (await add(place)).id,
    ];
    expect(order(place)).toEqual([a, b, c]);
    const move = (id: string, version: number, after: string | null) =>
      change(place, id, { version, after });
    // It tells what the entry stood behind, to take the move back.
    expect(await move(c, 1, null)).toMatchObject({
      entry: { version: 2 },
      behind: b,
    });
    expect(order(place)).toEqual([c, a, b]);
    expect(await move(c, 2, a)).toMatchObject({
      entry: { version: 3 },
      behind: null,
    });
    expect(order(place)).toEqual([a, c, b]);
    // It stands there already.
    expect(await move(c, 3, a)).toMatchObject({ entry: { version: 3 } });
    expect(await move(c, 2, null)).toEqual({
      status: "version_conflict",
      currentVersion: 3,
    });
    const elsewhere = await add(await setup());
    for (const after of [c, elsewhere.id, randomUUID()]) {
      expect(await move(c, 3, after)).toEqual({ status: "invalid_after" });
    }
  });
});

describe("many at once", () => {
  it("name exactly what is wrong and write the others", async () => {
    const place = await setup();
    const { base, table, name } = place;
    const number = await addField(place, "number");
    const [one, two] = [await add(place), await add(place)];
    await change(place, two.id, { version: 1, values: { [name]: "neu" } });
    const from = Number(
      sql(
        `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
      ),
    );
    const result = await writeBaseEntries(editor, base, table, [
      { values: { [name]: "a", [number]: 1 } },
      { values: { [name]: "b", [number]: "1" } },
      { id: one.id, version: 1, values: { [number]: 0 } },
      { id: two.id, version: 1, values: { [name]: "alt" } },
      { id: one.id, version: 1, values: { [number]: 2 } },
      { id: randomUUID(), version: 1, values: { [number]: 2 } },
      { values: { [randomUUID()]: 1 } },
      { description: "x".repeat(100_001) },
      { id: two.id.toUpperCase(), version: 2, values: {} },
      { values: { [name]: "c" } },
    ]);
    if (result.status !== "written") throw new Error(result.status);
    const { results } = result;
    expect(results).toMatchObject([
      { status: "created", version: 1 },
      {
        status: "invalid_value",
        fieldId: number,
        message: "Expected a number.",
      },
      { status: "changed", id: one.id, version: 2 },
      { status: "version_conflict", currentVersion: 2 },
      { status: "named_twice" },
      { status: "no_entry" },
      { status: "invalid_value", message: "Not a field of this table." },
      { status: "invalid_description" },
      { status: "named_twice" },
      { status: "created", version: 1 },
    ]);
    const made = results.flatMap((r) => (r.status === "created" ? [r.id] : []));
    expect(order(place)).toEqual([one.id, two.id, ...made]);
    expect(await read(place, one.id)).toMatchObject({
      values: { [number]: 0 },
    });
    // One entry each in the sequence, without a gap and none for what changed nothing.
    const same = await writeBaseEntries(editor, base, table, [
      { id: one.id, version: 2, values: { [number]: 0 } },
    ]);
    expect(same).toMatchObject({
      results: [{ status: "changed", version: 2 }],
    });
    expect(
      sql(
        `SELECT string_agg(concat_ws(' ', seq - ${from}, project_id, object_type, object_id, kind, version), ',' ORDER BY seq)
           FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from}`,
      ).split(","),
    ).toEqual(
      [
        [one.id, 2],
        [made[0], 1],
        [made[1], 1],
      ].map(
        ([id, version], n) =>
          `${n + 1} ${base} base_entry ${id} upsert ${version}`,
      ),
    );
  });
});

describe("access", () => {
  it("is refused to everybody without the right, by every operation", async () => {
    const place = await setup();
    const { base, table, name } = place;
    const entry = await add(place, { values: { [name]: "A" } });
    const before = stateOf(place);
    const values = { [name]: "X" };
    const writes = async (who: Actor) => [
      await createBaseEntry(who, base, table, { values }),
      await change(place, entry.id, { version: 1, values }, who),
      await writeBaseEntries(who, base, table, [{ values }]),
    ];
    const functions = [
      `SELECT app.create_base_entries('${table}', ${quoted([{ id: randomUUID(), values }])});`,
      `SELECT app.change_base_entries('${table}', ${quoted([{ id: entry.id, version: 1, values }])});`,
    ];
    for (const [n, status] of [
      ["reader", "forbidden"],
      ["plain", "not_found"],
      ["stranger", "not_found"],
      ["outsider", "not_found"],
    ] as const) {
      for (const result of await writes(actor(n))) {
        expect(result, n).toEqual({ status });
      }
      for (const statement of functions) {
        expect(acting(n, statement), n).toContain("may not write entries");
      }
      expect(
        acting(n, `SELECT app.hold_base_table('${table}') IS NULL;`),
        n,
      ).toMatch(/^t$/m);
      const seen = await read(place, entry.id, actor(n));
      if (n === "reader") expect(seen).toMatchObject({ name: "A" });
      else expect(seen, n).toBeNull();
      expect(
        acting(
          n,
          `SELECT count(*) FROM app.base_entry WHERE table_id = '${table}';`,
        ),
        n,
      ).toMatch(n === "reader" ? /^1$/m : /^0$/m);
    }
    // An entry is found in its own table of its own base alone.
    const elsewhere = await setup();
    expect(await read(elsewhere, entry.id)).toBeNull();
    expect(
      await change(elsewhere, entry.id, { version: 1, after: null }),
    ).toEqual({ status: "no_entry" });
    expect(
      await createBaseEntry(editor, elsewhere.base, table, { values }),
    ).toEqual({ status: "not_found" });
    expect(stateOf(place)).toBe(before);
  });

  it("is refused in an archived base", async () => {
    const place = await setup();
    const { base, table } = place;
    const entry = await add(place);
    await changeBase(manager, base, {
      version: (await getBase(manager, base))!.version,
      archived: true,
    });
    const before = stateOf(place);
    for (const refused of [
      createBaseEntry(manager, base, table, {}),
      change(place, entry.id, { version: 1, after: null }, manager),
      writeBaseEntries(manager, base, table, [{}]),
    ]) {
      expect(await refused).toEqual({ status: "archived" });
    }
    expect(
      acting(
        "manager",
        `SELECT app.create_base_entries('${table}', ${quoted([{ id: randomUUID() }])});`,
      ),
    ).toContain("may not write entries");
    expect(stateOf(place)).toBe(before);
    expect(await read(place, entry.id)).toMatchObject({ version: 1 });
  });

  it("of the runtime role ends at the functions, which check table, field and form", async () => {
    const place = await setup();
    const elsewhere = await setup();
    const { base, table, name } = place;
    const field = {
      number: await addField(place, "number"),
      date: await addField(place, "date"),
      checkbox: await addField(place, "checkbox"),
      single: await addField(place, "single_select"),
      multi: await addField(place, "multi_select"),
      person: await addField(place, "person"),
      computed: await addField(place, "updated_by"),
    };
    const entry = await add(place);
    const foreign = await add(elsewhere);
    const before = stateOf(place) + stateOf(elsewhere);
    const create = (values: object, to = table) =>
      `SELECT app.create_base_entries('${to}', ${quoted([{ id: randomUUID(), values }])});`;
    const update = (...changes: object[]) =>
      `SELECT app.change_base_entries('${table}', ${quoted(changes)});`;
    for (const values of [
      { [elsewhere.name]: "X" },
      { [randomUUID()]: "X" },
      { [name]: 1 },
      { [name]: "" },
      { [name]: { a: 1 } },
      { [field.number]: "1" },
      { [field.date]: "28.02.2027" },
      { [field.checkbox]: "true" },
      { [field.single]: "Rot" },
      { [field.multi]: [] },
      { [field.multi]: ["Rot"] },
      { [field.multi]: randomUUID() },
      { [field.person]: ids.editor.toUpperCase() },
      { [field.computed]: ids.editor },
      { [field.computed]: null },
    ]) {
      const what = JSON.stringify(values);
      expect(acting("editor", create(values)), what).toContain("does not fit");
      expect(
        acting("editor", update({ id: entry.id, version: 1, values })),
        what,
      ).toContain("does not fit");
    }
    const values = { [name]: "X" };
    for (const [statement, reason] of [
      [create(values, elsewhere.table), "does not fit"],
      [create(values, randomUUID()), "may not write entries"],
      [
        update(
          { id: entry.id, version: 1, values },
          { id: foreign.id, version: 1 },
        ),
        "not an entry of the table",
      ],
      [
        update(
          { id: entry.id, version: 1, values },
          { id: entry.id, version: 1 },
        ),
        "not an entry of the table",
      ],
      [
        `INSERT INTO app.base_entry (workspace_id, base_id, table_id, position) VALUES ('${ws.own}', '${base}', '${table}', 3);`,
        "permission denied",
      ],
      [
        `UPDATE app.base_entry SET doc = '{}' WHERE table_id = '${table}';`,
        "permission denied",
      ],
      [
        `DELETE FROM app.base_entry WHERE table_id = '${table}';`,
        "permission denied",
      ],
      [
        `SELECT app.append_changes('${ws.own}', '${base}', 'base_entry', 'upsert', '{${entry.id}}', '{9}');`,
        "permission denied",
      ],
      [
        `SELECT app.delete_account_outside_bases('${ids.gone}');`,
        "permission denied",
      ],
    ] as const) {
      expect(acting("editor", statement), statement).toContain(reason);
    }
    for (const n of ["stranger", "outsider"] as const) {
      expect(
        acting(
          n,
          `SELECT app.record_changes('${ws.own}', '${base}', 'base_entry', 'upsert', '{${entry.id}}', '{9}');`,
        ),
      ).toContain("no member of the workspace");
    }
    expect(stateOf(place) + stateOf(elsewhere)).toBe(before);
  });
});

describe("over the API", () => {
  const send = async (
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: object,
    key: string = randomUUID(),
  ) => {
    const response = await fetch(new URL(`/api/v1/${path}`, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${token.token}`,
        ...(method !== "GET" && {
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  it("writes once per key, one entry and many, with the same errors", async () => {
    const place = await setup();
    const number = await addField(place, "number");
    const path = `bases/${place.base}/tables/${place.table}/entries`;
    const key = randomUUID();
    const values = { [place.name]: "A", [number]: 0 };
    const first = await send("POST", path, { values }, key);
    expect(first).toMatchObject({
      status: 201,
      body: { name: "A", values, version: 1 },
    });
    expect(await send("POST", path, { values }, key)).toEqual(first);
    const entry = `${path}/${first.body.id}`;
    expect(await send("GET", entry)).toEqual({ status: 200, body: first.body });
    expect(
      await send("PATCH", entry, { version: 1, values: { [number]: null } }),
    ).toMatchObject({
      status: 200,
      body: { values: { [place.name]: "A" }, version: 2 },
    });

    const wrong = { values: { [number]: "1" } };
    const outdated = { version: 1, values: { [number]: 3 } };
    const single = [
      await send("POST", path, wrong),
      await send("PATCH", entry, outdated),
      await send("POST", path, { values: { [number]: {} } }),
    ];
    expect(single.map(({ status, body }) => [status, body.error.code])).toEqual(
      [
        [400, "invalid_request"],
        [409, "version_conflict"],
        [400, "invalid_request"],
      ],
    );
    const many = {
      entries: [
        { values: { [place.name]: "B" } },
        wrong,
        { id: first.body.id, ...outdated },
        { values: { [number]: {} } },
      ],
    };
    const batchKey = randomUUID();
    const batch = await send("POST", `${path}/batch`, many, batchKey);
    expect(batch).toEqual({
      status: 200,
      body: {
        results: [
          { index: 0, status: 201, id: expect.any(String), version: 1 },
          ...single.map(({ status, body }, n) => ({
            index: n + 1,
            status,
            error: body.error,
          })),
        ],
      },
    });
    expect(await send("POST", `${path}/batch`, many, batchKey)).toEqual(batch);
    expect(order(place)).toEqual([first.body.id, batch.body.results[0].id]);
    // The batch of the platform takes the single calls.
    const platform = await send("POST", "batch", {
      operations: [
        { method: "POST", path: `/api/v1/${path}`, body: {} },
        {
          method: "PATCH",
          path: `/api/v1/${entry}`,
          body: { description: "D", descriptionRevision: 0 },
        },
      ],
    });
    expect(
      platform.body.results.map(({ status }: { status: number }) => status),
    ).toEqual([201, 200]);
  });

  it("takes 1,000 entries at once and no more", async () => {
    const place = await setup();
    const path = `bases/${place.base}/tables/${place.table}/entries/batch`;
    const entries = Array.from({ length: 1000 }, (_, n) => ({
      values: { [place.name]: `${n}`.padEnd(6000, "x") },
    }));
    const written = await send("POST", path, { entries });
    expect(written.status).toBe(200);
    expect(written.body.results).toHaveLength(1000);
    expect(order(place)).toEqual(
      written.body.results.map(({ id }: { id: string }) => id),
    );
    expect(
      await send("POST", path, { entries: [...entries, {}] }),
    ).toMatchObject({ status: 400, body: { error: { field: "entries" } } });
    const large = { [place.name]: "x".repeat(9000) };
    expect(
      await send("POST", path, {
        entries: entries.map(() => ({ values: large })),
      }),
    ).toMatchObject({ status: 413, body: { error: { code: "too_large" } } });
  });
});

describe("a deleted account", () => {
  it("is in no value and no default any more", async () => {
    const place = await setup();
    const { base, table } = place;
    const one = await addField(place, "person", { defaultValue: ids.gone });
    const two = await addField(place, "person");
    const named = await add(place, {
      values: { [place.name]: "A", [two]: ids.gone },
    });
    const kept = await add(place, { values: { [one]: ids.editor } });
    const from = sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    );
    // Deleting an account is for an instance admin with a second factor.
    admin(`INSERT INTO app.instance_admin (user_id) VALUES ('${ids.outsider}');
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.outsider}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.outsider}';`);
    expect(
      acting("editor", `SELECT app.delete_account('${ids.gone}');`),
    ).toContain("only an instance admin");
    expect(
      acting(
        "outsider",
        `SELECT app.delete_account('${ids.gone}') ->> 'status';`,
      ),
    ).toMatch(/^deleted$/m);
    expect(await read(place, named.id)).toMatchObject({
      values: { [place.name]: "A" },
      version: 2,
    });
    expect((await read(place, named.id))!.values).not.toHaveProperty(two);
    expect(await read(place, kept.id)).toMatchObject({ version: 1 });
    expect(
      sql(
        `SELECT string_agg(object_type || ' ' || object_id || ' ' || version, ',' ORDER BY object_type)
           FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from} AND project_id = '${base}'`,
      ),
    ).toBe(`base_entry ${named.id} 2,base_field ${one} 2`);
    // An older version does not bring it back, and nobody writes it by another way.
    expect(
      await change(place, named.id, {
        version: 1,
        values: { [two]: ids.gone },
      }),
    ).toEqual({ status: "version_conflict", currentVersion: 2 });
    expect(
      acting(
        "editor",
        `SELECT app.create_base_entries('${table}', ${quoted([{ id: randomUUID(), values: { [two]: ids.gone } }])});`,
      ),
    ).toContain("the account is locked or deleted");
    expect(
      acting(
        "manager",
        `UPDATE app.base_field SET default_value = '"${ids.gone}"' WHERE id = '${one}';`,
      ),
    ).toContain("the account is locked or deleted");
  });
});
