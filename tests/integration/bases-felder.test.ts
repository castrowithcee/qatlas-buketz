import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseField,
  changeBaseFieldOption,
  createBase,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  duplicateBaseTable,
  getBase,
  getBaseField,
  getBaseTable,
  listBaseFieldOptions,
  listBaseFields,
} from "@/lib/bases";
import type { BaseFieldType } from "@/lib/fields/value";
import { psql, psqlSession } from "./stack";

// The fields and options of the tables of a base. The operations run against the runtime role
// through psql-db.ts, what the database does by itself with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "editor", // of the base, may not change its structure
  "reader",
  "plain", // member of the workspace without a role in the base
  "stranger", // of no workspace
  "outsider", // admin of another workspace
  "gone", // member, deleted in a test
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const manager = actor("manager");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-felder-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Felder 1 ${run}'), ('${ws.other}', 'Felder 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "editor", "reader", "plain", "gone"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "admin"),
  ].join(",")};`);
});

afterAll(() =>
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

/** A base with one table, the editor and the reader in it. */
async function setup() {
  const made = await createBase(manager, ws.own, {
    name: `B ${randomUUID()}`,
  });
  if (made.status !== "created") throw new Error(made.status);
  const base = made.base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.editor}', ${role("project_editor")}),
  ('${base}', '${ws.own}', 'base', '${ids.reader}', ${role("project_viewer")});`);
  const table = await createBaseTable(manager, base, { name: "T" });
  if (table.status !== "created") throw new Error(table.status);
  return { base, table: table.table.id };
}

const fieldsOf = async (base: string, table: string, who = manager) =>
  (await listBaseFields(who, base, table, { limit: 100, after: null }))?.items;

async function addField(
  base: string,
  table: string,
  name: string,
  type: BaseFieldType,
) {
  const result = await createBaseField(manager, base, table, { name, type });
  if (result.status !== "created") throw new Error(result.status);
  return result.field;
}
async function addOption(
  base: string,
  table: string,
  field: string,
  name: string,
) {
  const result = await createBaseFieldOption(manager, base, table, field, {
    name,
    color: "gray",
  });
  if (result.status !== "created") throw new Error(result.status);
  return result.option;
}

describe("the first column", () => {
  it("is a text field Name from the start and keeps a type that names an entry", async () => {
    const { base, table } = await setup();
    const [first] = (await fieldsOf(base, table))!;
    expect(first).toMatchObject({ name: "Name", type: "text", version: 1 });
    const box = await addField(base, table, "Box", "checkbox");
    const mail = await addField(base, table, "Mail", "email");
    const move = (field: string, version: number, after: string | null) =>
      changeBaseField(manager, base, table, field, { version, after });
    expect(await move(box.id, 1, null)).toEqual({
      status: "invalid_first_field",
    });
    // Moving Name back would leave the checkbox in front.
    expect(await move(first!.id, 1, mail.id)).toEqual({
      status: "invalid_first_field",
    });
    expect(await move(mail.id, 1, null)).toMatchObject({ status: "changed" });
    expect(await move(box.id, 1, box.id)).toEqual({ status: "invalid_after" });
    expect((await fieldsOf(base, table))!.map(({ name }) => name)).toEqual([
      "Mail",
      "Name",
      "Box",
    ]);
  });
});

describe("fields", () => {
  it("change against the version and check their default and format", async () => {
    const { base, table } = await setup();
    const price = await addField(base, table, " Preis ", "number");
    expect(price).toMatchObject({
      name: "Preis",
      format: { kind: "plain" },
      required: false,
      defaultValue: null,
    });
    const change = (
      version: number,
      rest: Omit<Parameters<typeof changeBaseField>[4], "version">,
    ) => changeBaseField(manager, base, table, price.id, { version, ...rest });
    expect(
      await change(1, {
        format: { kind: "currency", currency: "EUR" },
        required: true,
        defaultValue: 0,
      }),
    ).toMatchObject({
      status: "changed",
      field: {
        format: { kind: "currency", currency: "EUR" },
        required: true,
        defaultValue: 0,
        version: 2,
      },
    });
    expect(await change(1, { name: "X" })).toEqual({
      status: "version_conflict",
      currentVersion: 2,
    });
    expect(await change(2, { defaultValue: "1" })).toMatchObject({
      status: "invalid_default",
    });
    expect(await change(2, { defaultValue: null })).toMatchObject({
      status: "changed",
      field: { defaultValue: null, version: 3 },
    });
    // Nothing new, so no new version.
    expect(await change(3, { name: "Preis" })).toMatchObject({
      field: { version: 3 },
    });

    for (const [input, status] of [
      [{ type: "text", format: { kind: "percent" } }, "invalid_format"],
      [
        { type: "number", format: { kind: "currency", currency: "euro" } },
        "invalid_format",
      ],
      [{ type: "updated_by", required: true }, "computed_type"],
      [{ type: "created_at", defaultValue: "2027-01-01" }, "computed_type"],
      [
        { type: "single_select", defaultValue: randomUUID() },
        "invalid_default",
      ],
      [{ type: "person", defaultValue: ids.outsider }, "invalid_default"],
      [{ type: "url", defaultValue: "example.org" }, "invalid_default"],
    ] as const) {
      expect(
        await createBaseField(manager, base, table, { name: "X", ...input }),
        input.type,
      ).toMatchObject({ status });
    }
    expect(await fieldsOf(base, table)).toHaveLength(2);
  });

  it("keep a default that can no longer be chosen, and lose that of a deleted account", async () => {
    const { base, table } = await setup();
    const color = await addField(base, table, "Farbe", "single_select");
    const red = await addOption(base, table, color.id, "Rot");
    const who = await addField(base, table, "Wer", "person");
    const set = (field: string, version: number, defaultValue: string) =>
      changeBaseField(manager, base, table, field, { version, defaultValue });
    expect(await set(color.id, 1, red.id)).toMatchObject({
      status: "changed",
    });
    expect(await set(who.id, 1, ids.gone)).toMatchObject({
      status: "changed",
    });
    expect(
      await changeBaseFieldOption(manager, base, table, color.id, red.id, {
        version: 1,
        active: false,
      }),
    ).toMatchObject({ status: "changed", option: { active: false } });
    expect(await set(color.id, 2, red.id)).toMatchObject({
      status: "changed",
      field: { version: 2 },
    });
    admin(
      `UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id = '${ids.gone}';`,
    );
    expect(await getBaseField(manager, base, table, who.id)).toMatchObject({
      defaultValue: null,
    });
  });

  it("are copied with their options and defaults under new ids", async () => {
    const { base, table } = await setup();
    const one = await addField(base, table, "Eins", "single_select");
    const many = await addField(base, table, "Viele", "multi_select");
    const a = await addOption(base, table, one.id, "A");
    const b = await addOption(base, table, many.id, "B");
    const c = await addOption(base, table, many.id, "C");
    await changeBaseFieldOption(manager, base, table, many.id, c.id, {
      version: 1,
      color: "red",
    });
    await changeBaseField(manager, base, table, one.id, {
      version: 1,
      defaultValue: a.id,
    });
    await changeBaseField(manager, base, table, many.id, {
      version: 1,
      defaultValue: [c.id, b.id],
    });
    const copy = await duplicateBaseTable(manager, base, table, { name: "K" });
    if (copy.status !== "created") throw new Error(copy.status);
    const [name, oneCopy, manyCopy] = (await fieldsOf(base, copy.table.id))!;
    expect([name!.name, oneCopy!.name, manyCopy!.name]).toEqual([
      "Name",
      "Eins",
      "Viele",
    ]);
    const options = async (field: string) =>
      (await listBaseFieldOptions(manager, base, copy.table.id, field, {
        limit: 10,
        after: null,
      }))!.items;
    const [a2] = await options(oneCopy!.id);
    const [b2, c2] = await options(manyCopy!.id);
    expect([a2!.name, b2!.name, c2!.name]).toEqual(["A", "B", "C"]);
    expect([b2!.color, c2!.color]).toEqual(["gray", "red"]);
    const copied = [oneCopy!.id, manyCopy!.id, a2!.id, b2!.id, c2!.id];
    for (const id of [one.id, many.id, a.id, b.id, c.id]) {
      expect(copied).not.toContain(id);
    }
    expect(oneCopy!.defaultValue).toBe(a2!.id);
    expect(manyCopy!.defaultValue).toEqual([c2!.id, b2!.id]);
  });
});

describe("icons of options", () => {
  it("are set, changed, removed and copied, and only those of the library", async () => {
    const { base, table } = await setup();
    const field = await addField(base, table, "Bereich", "single_select");
    const create = (name: string, icon?: string | null) =>
      createBaseFieldOption(manager, base, table, field.id, { name, icon });
    const first = await create("Eins", "wine");
    const second = await create("Zwei");
    if (first.status !== "created" || second.status !== "created") {
      throw new Error("not created");
    }
    expect([first.option.icon, second.option.icon]).toEqual(["wine", null]);
    // Without a color the options get one in turn.
    expect([first.option.color, second.option.color]).toEqual([
      "red",
      "orange",
    ]);
    expect(await create("Drei", "no-such-icon")).toEqual({
      status: "invalid_icon",
    });
    const change = (
      version: number,
      more: { name?: string; icon?: string | null },
    ) =>
      changeBaseFieldOption(manager, base, table, field.id, second.option.id, {
        version,
        ...more,
      });
    expect(await change(1, { icon: "" })).toEqual({ status: "invalid_icon" });
    expect(await change(1, { icon: "rocket" })).toMatchObject({
      option: { icon: "rocket" },
    });
    expect(await change(2, { name: "Zwo" })).toMatchObject({
      option: { icon: "rocket" },
    });

    const copy = await duplicateBaseTable(manager, base, table, { name: "K" });
    if (copy.status !== "created") throw new Error(copy.status);
    const [, copied] = (await fieldsOf(base, copy.table.id))!;
    const icons = async () =>
      (await listBaseFieldOptions(manager, base, copy.table.id, copied!.id, {
        limit: 10,
        after: null,
      }))!.items.map(({ icon }) => icon);
    expect(await icons()).toEqual(["wine", "rocket"]);

    expect(await change(3, { icon: null })).toMatchObject({
      option: { icon: null },
    });
  });
});

describe("a field with options", () => {
  it("is created in one step, or not at all", async () => {
    const { base, table } = await setup();
    const create = (
      options: { name: string; icon?: string }[],
      type: "single_select" | "text" = "single_select",
    ) => createBaseField(manager, base, table, { name: "Area", type, options });

    expect(await create([{ name: "A" }, { name: "a" }])).toMatchObject({
      status: "invalid_name",
    });
    expect(await create([{ name: " " }])).toMatchObject({
      status: "invalid_name",
    });
    expect(await create([{ name: "A", icon: "nope" }])).toMatchObject({
      status: "invalid_icon",
    });
    expect(await create([{ name: "A" }], "text")).toMatchObject({
      status: "no_options",
    });
    expect(await fieldsOf(base, table)).toHaveLength(1);

    const made = await create([{ name: "A", icon: "wine" }, { name: "B" }]);
    if (made.status !== "created") throw new Error(made.status);
    const page = await listBaseFieldOptions(
      manager,
      base,
      table,
      made.field.id,
      { limit: 10, after: null },
    );
    expect(page!.items.map(({ name, icon }) => [name, icon])).toEqual([
      ["A", "wine"],
      ["B", null],
    ]);
  });
});

describe("access", () => {
  it("is refused to everybody without the right, by every operation", async () => {
    const { base, table } = await setup();
    const color = await addField(base, table, "Farbe", "single_select");
    const red = await addOption(base, table, color.id, "Rot");
    const page = { limit: 10, after: null };
    const state = () =>
      sql(
        `SELECT (SELECT string_agg(f::text, ';' ORDER BY id) FROM app.base_field f WHERE base_id = '${base}')
             || (SELECT string_agg(o::text, ';' ORDER BY id) FROM app.base_field_option o WHERE base_id = '${base}')`,
      );
    const before = state();
    const reads = (who: Actor) =>
      Promise.all([
        listBaseFields(who, base, table, page),
        getBaseField(who, base, table, color.id),
        listBaseFieldOptions(who, base, table, color.id, page),
      ]);
    const writes = (who: Actor) =>
      Promise.all([
        createBaseField(who, base, table, { name: "X", type: "text" }),
        changeBaseField(who, base, table, color.id, { version: 1, name: "X" }),
        createBaseFieldOption(who, base, table, color.id, {
          name: "X",
          color: "gray",
        }),
        changeBaseFieldOption(who, base, table, color.id, red.id, {
          version: 1,
          name: "X",
        }),
      ]);
    for (const who of ["editor", "reader"] as const) {
      for (const read of await reads(actor(who))) expect(read).not.toBeNull();
      for (const write of await writes(actor(who))) {
        expect(write, who).toEqual({ status: "forbidden" });
      }
    }
    for (const who of ["plain", "stranger", "outsider"] as const) {
      expect(await reads(actor(who)), who).toEqual([null, null, null]);
      for (const write of await writes(actor(who))) {
        expect(write, who).toEqual({ status: "not_found" });
      }
    }
    // A field is found in its own table of its own base alone.
    const elsewhere = await setup();
    expect(
      await getBaseField(manager, elsewhere.base, elsewhere.table, color.id),
    ).toBeNull();
    expect(
      await listBaseFields(manager, elsewhere.base, table, page),
    ).toBeNull();
    expect(state()).toBe(before);
  });

  it("is refused to everybody in an archived base", async () => {
    const { base, table } = await setup();
    const color = await addField(base, table, "Farbe", "single_select");
    const red = await addOption(base, table, color.id, "Rot");
    await changeBase(manager, base, {
      version: (await getBase(manager, base))!.version,
      archived: true,
    });
    for (const refused of [
      createBaseField(manager, base, table, { name: "X", type: "text" }),
      changeBaseField(manager, base, table, color.id, {
        version: 1,
        name: "X",
      }),
      createBaseFieldOption(manager, base, table, color.id, {
        name: "X",
        color: "gray",
      }),
      changeBaseFieldOption(manager, base, table, color.id, red.id, {
        version: 1,
        name: "X",
      }),
    ]) {
      expect(await refused).toEqual({ status: "archived" });
    }
    expect(await fieldsOf(base, table, actor("reader"))).toHaveLength(2);
  });

  it("counts entries for those who see the table, and no runtime role writes one", async () => {
    const { base, table } = await setup();
    admin(`INSERT INTO app.base_entry (workspace_id, base_id, table_id, position)
  VALUES ('${ws.own}', '${base}', '${table}', 1), ('${ws.own}', '${base}', '${table}', 2);`);
    expect(await getBaseTable(actor("reader"), base, table)).toMatchObject({
      entryCount: 2,
    });
    expect((await getBase(manager, base))!.tables[0]).toMatchObject({
      entryCount: 2,
    });
    const acting = (n: Name, statement: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statement}
ROLLBACK;`,
      );
    for (const n of ["plain", "stranger", "outsider"] as const) {
      expect(acting(n, `SELECT app.base_entry_count('${table}');`), n).toMatch(
        /^0$/m,
      );
      expect(
        acting(
          n,
          `SELECT count(*) FROM app.base_entry WHERE table_id = '${table}';`,
        ),
        n,
      ).toMatch(/^0$/m);
    }
    for (const statement of [
      `INSERT INTO app.base_entry (workspace_id, base_id, table_id, position) VALUES ('${ws.own}', '${base}', '${table}', 3);`,
      `UPDATE app.base_entry SET doc = '{}' WHERE table_id = '${table}';`,
      `DELETE FROM app.base_entry WHERE table_id = '${table}';`,
    ]) {
      expect(acting("manager", statement), statement).toContain(
        "permission denied",
      );
    }
  });
});
