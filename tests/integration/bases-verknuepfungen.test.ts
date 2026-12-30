import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseEntry,
  changeBaseField,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  duplicateBaseTable,
  getBase,
  getBaseEntry,
  getBaseField,
  listBaseEntries,
  listBaseFields,
  summarizeBaseEntries,
  writeBaseEntries,
} from "@/lib/bases";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Links between the entries of bases. The operations run against the runtime role through
// psql-db.ts, what the database refuses by itself with SQL, the contract over HTTP.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // of every base, also of the one in the other workspace
  "editor", // edits in the first base, sees the second one
  "half", // manages the first base, does not see the second one
  "reader", // sees both
  "plain", // member of the workspace without a role in the bases
  "stranger", // of no workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const token = createApiTokenValue(); // of the manager
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const [manager, editor, half, reader] = [
  actor("manager"),
  actor("editor"),
  actor("half"),
  actor("reader"),
];
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const quoted = (value: unknown) =>
  `'${JSON.stringify(value).replace(/'/g, "''")}'`;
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
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-links-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Links 1 ${run}'), ('${ws.other}', 'Links 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "editor", "half", "reader", "plain"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "manager", "member"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix)
  VALUES ('${ids.manager}', 'links ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() =>
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

type Place = { base: string; table: string; name: string };

/** A base of the manager with one table. name is its first field. */
async function newPlace(
  roles: Partial<Record<Name, string>> = {},
  workspace = ws.own,
): Promise<Place> {
  const made = await createBase(manager, workspace, {
    name: `B ${randomUUID()}`,
  });
  if (made.status !== "created") throw new Error(made.status);
  const base = made.base.id;
  for (const [n, key] of Object.entries(roles)) {
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${workspace}', 'base', '${ids[n as Name]}', ${role(key)});`);
  }
  return newTable(base);
}
async function newTable(base: string): Promise<Place> {
  const table = await createBaseTable(manager, base, { name: "T" });
  if (table.status !== "created") throw new Error(table.status);
  return placeOf(base, table.table.id);
}
async function placeOf(base: string, table: string): Promise<Place> {
  const fields = await fieldsOf({ base, table });
  return { base, table, name: fields[0]!.id };
}
/** The first base, whose table holds the links, and the second one. */
const setup = async () => ({
  source: await newPlace({
    editor: "project_editor",
    half: "project_manager",
    reader: "project_viewer",
  }),
  target: await newPlace({
    editor: "project_viewer",
    reader: "project_viewer",
  }),
});

const fieldsOf = async (
  { base, table }: Pick<Place, "base" | "table">,
  who = manager,
) =>
  (await listBaseFields(who, base, table, { limit: 100, after: null }))!.items;

type Side = { multiple?: boolean };
/** A field of the source for entries of the target, with the id of the other side if there is one. */
async function link(
  { base, table }: Place,
  target: Place,
  { multiple = true }: Side = {},
  other?: Side,
) {
  const result = await createBaseField(manager, base, table, {
    name: "L",
    type: "link",
    link: {
      kind: "entry",
      tableId: target.table,
      multiple,
      ...(other && {
        otherSide: { name: "R", multiple: other.multiple ?? true },
      }),
    },
  });
  if (result.status !== "created") throw new Error(result.status);
  return {
    field: result.field.id,
    back: result.field.link!.target!.fieldId ?? "",
  };
}

async function add(
  { base, table, name }: Place,
  text: string,
  values: Record<string, unknown> = {},
) {
  const result = await createBaseEntry(manager, base, table, {
    values: { [name]: text, ...values },
  });
  if (!("entry" in result)) throw new Error(JSON.stringify(result));
  return result.entry.id;
}
const addAll = async (place: Place, ...texts: string[]) => {
  const made: string[] = [];
  for (const text of texts) made.push(await add(place, text));
  return made;
};
const read = ({ base, table }: Place, entry: string, who = manager) =>
  getBaseEntry(who, base, table, entry);
/** Sets the list of an entry, based on its current version. */
async function set(
  place: Place,
  entry: string,
  field: string,
  targets: string[] | null,
  who = manager,
) {
  const { version } = (await read(place, entry))!;
  return changeBaseEntry(who, place.base, place.table, entry, {
    version,
    values: { [field]: targets },
  });
}
const listed = async (place: Place, entry: string, field: string) =>
  (await read(place, entry))!.values[field] ?? [];
const version = (entry: string) =>
  Number(sql(`SELECT version FROM app.base_entry WHERE id = '${entry}'`));
const lastSeq = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
/** What was recorded since then: base, entry and version. */
const recorded = (from: number) =>
  sql(
    `SELECT COALESCE(string_agg(concat_ws(' ', project_id, object_id, version), ','), '')
       FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from} AND object_type = 'base_entry'`,
  )
    .split(",")
    .filter(Boolean)
    .sort();
/** Everything that a refused call must leave as it is. */
const stateOf = (...places: Place[]) =>
  sql(
    `SELECT (SELECT string_agg(e::text, ';' ORDER BY id) FROM app.base_entry e WHERE base_id IN (${places.map(({ base }) => `'${base}'`).join()}))
         || (SELECT COALESCE(string_agg(l::text, ';' ORDER BY entry_id, field_id, target_entry_id), '')
               FROM app.base_entry_link l WHERE base_id IN (${places.map(({ base }) => `'${base}'`).join()}))
         || (SELECT string_agg(f::text, ';' ORDER BY id) FROM app.base_field f WHERE base_id IN (${places.map(({ base }) => `'${base}'`).join()}))`,
  );
const UNKNOWN = expect.stringContaining("that the account can see");

describe("a link field", () => {
  it("is added with its other side, for both to lead to each other", async () => {
    const { source, target } = await setup();
    const from = lastSeq();
    const { field, back } = await link(
      source,
      target,
      { multiple: false },
      { multiple: true },
    );
    expect(
      await getBaseField(manager, source.base, source.table, field),
    ).toMatchObject({
      type: "link",
      required: false,
      link: {
        multiple: false,
        target: { baseId: target.base, tableId: target.table, fieldId: back },
      },
    });
    expect((await fieldsOf(target)).at(-1)).toMatchObject({
      id: back,
      name: "R",
      type: "link",
      link: {
        multiple: true,
        target: { baseId: source.base, tableId: source.table, fieldId: field },
      },
    });
    expect((await fieldsOf(target))[0]!.link).toBeNull();
    expect(
      sql(
        `SELECT string_agg(project_id || ' ' || object_id, ',' ORDER BY seq) FROM app.change
          WHERE workspace_id = '${ws.own}' AND seq > ${from} AND object_type = 'base_field'`,
      ),
    ).toBe(`${source.base} ${field},${target.base} ${back}`);
  });

  it("is never in front, required, with a default or without a target", async () => {
    const { source, target } = await setup();
    const { base, table } = source;
    const { field } = await link(source, target);
    const before = stateOf(source, target);
    const to = {
      kind: "entry" as const,
      tableId: target.table,
      multiple: true,
    };
    for (const [input, status] of [
      [{ type: "link" }, "invalid_link"],
      [{ type: "text", link: to }, "invalid_link"],
      [{ type: "link", link: to, required: true }, "link_type"],
      [{ type: "link", link: to, defaultValue: "x" }, "link_type"],
      [
        {
          type: "link",
          link: { ...to, otherSide: { name: " ", multiple: true } },
        },
        "invalid_other_name",
      ],
    ] as const) {
      expect(
        await createBaseField(manager, base, table, { name: "X", ...input }),
        JSON.stringify(input),
      ).toEqual({ status });
    }
    const change = (
      id: string,
      rest: Omit<Parameters<typeof changeBaseField>[4], "version">,
    ) => changeBaseField(manager, base, table, id, { version: 1, ...rest });
    expect(await change(field, { after: null })).toEqual({
      status: "invalid_first_field",
    });
    expect(await change(field, { required: true })).toEqual({
      status: "link_type",
    });
    expect(await change(field, { defaultValue: [] })).toEqual({
      status: "link_type",
    });
    expect(await change(source.name, { link: { multiple: true } })).toEqual({
      status: "invalid_link",
    });
    expect(stateOf(source, target)).toBe(before);
  });

  it("cannot be limited to one link while entries have several, and tells how many", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, {}, {});
    const [a, b, c] = await addAll(source, "A", "B", "C");
    const [x, y] = await addAll(target, "X", "Y");
    await set(source, a!, field, [x!, y!]);
    await set(source, b!, field, [y!, x!]);
    await set(source, c!, field, [x!]);
    const limit = (place: Place, id: string) =>
      changeBaseField(manager, place.base, place.table, id, {
        version: 1,
        link: { multiple: false },
      });
    expect(await limit(source, field)).toEqual({
      status: "several_links",
      entryCount: 2,
    });
    expect(await limit(target, back)).toEqual({
      status: "several_links",
      entryCount: 2,
    });
    // Those that somebody cannot see count as well.
    expect(
      await changeBaseField(half, source.base, source.table, field, {
        version: 1,
        link: { multiple: false },
      }),
    ).toEqual({ status: "several_links", entryCount: 2 });
    await set(source, a!, field, [x!]);
    await set(source, b!, field, [x!]);
    expect(await limit(source, field)).toMatchObject({
      status: "changed",
      field: { link: { multiple: false }, version: 2 },
    });
    expect(await set(source, a!, field, [x!, y!])).toMatchObject({
      status: "invalid_value",
      fieldId: field,
      message: "The field takes one link.",
    });
    // One that only one side shows has the same limit.
    const { field: single } = await link(source, target);
    await set(source, a!, single, [x!, y!]);
    expect(await limit(source, single)).toEqual({
      status: "several_links",
      entryCount: 1,
    });
  });

  it("is copied with the table, to the same target or within the copy", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, { multiple: false }, {});
    const { field: parent, back: children } = await link(
      source,
      source,
      { multiple: false },
      {},
    );
    const copy = async (place: Place, who = manager) => {
      const made = await duplicateBaseTable(who, place.base, place.table, {
        name: "K",
      });
      if (made.status !== "created") throw new Error(made.status);
      return {
        table: made.table.id,
        fields: await fieldsOf({ base: place.base, table: made.table.id }),
      };
    };
    const own = await copy(source);
    const [, l, p, c] = own.fields;
    expect(l!.link).toEqual({
      kind: "entry",
      multiple: false,
      target: { baseId: target.base, tableId: target.table, fieldId: null },
    });
    const within = { baseId: source.base, tableId: own.table };
    expect(p!.link).toEqual({
      kind: "entry",
      multiple: false,
      target: { ...within, fieldId: c!.id },
    });
    expect(c!.link).toEqual({
      kind: "entry",
      multiple: true,
      target: { ...within, fieldId: p!.id },
    });
    for (const id of [field, parent, children]) {
      expect([l!.id, p!.id, c!.id]).not.toContain(id);
    }
    // The original keeps its other side, and the other side is copied as well.
    expect((await fieldsOf(target)).map(({ id }) => id)).toEqual([
      target.name,
      back,
    ]);
    expect((await copy(target)).fields[1]!.link).toEqual({
      kind: "entry",
      multiple: true,
      target: { baseId: source.base, tableId: source.table, fieldId: null },
    });
    // Whoever does not see the target does not copy a link to it.
    expect((await copy(source, half)).fields.map(({ name }) => name)).toEqual([
      "Name",
      "L",
      "R",
    ]);
  });
});

describe("links", () => {
  it("are the same at both ends after setting, replacing, removing and deleting", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, {}, {});
    const [a, b] = await addAll(source, "A", "B");
    const [x, y, z] = await addAll(target, "X", "Y", "Z");
    /** Checks both ends against the links by source entry. */
    const expectLinks = async (links: Record<string, string[]>) => {
      for (const entry of [a!, b!]) {
        expect(await listed(source, entry, field)).toEqual(links[entry] ?? []);
      }
      for (const entry of [x!, y!, z!]) {
        const linking = [a!, b!].filter((id) => links[id]?.includes(entry));
        const found = (await listed(target, entry, back)) as string[];
        expect([...found].sort()).toEqual(linking.sort());
      }
    };
    expect(await set(source, a!, field, [y!, x!])).toMatchObject({
      status: "changed",
      entry: {
        values: { [field]: [y, x] },
        links: {
          [field]: {
            targets: [
              { id: y, name: "Y" },
              { id: x, name: "X" },
            ],
            hidden: 0,
          },
        },
        version: 2,
      },
    });
    await expectLinks({ [a!]: [y!, x!] });
    // From the other end, behind what is there already.
    await set(target, z!, back, [b!, a!]);
    await expectLinks({ [a!]: [y!, x!, z!], [b!]: [z!] });
    await set(source, a!, field, [z!, y!]);
    await expectLinks({ [a!]: [z!, y!], [b!]: [z!] });
    await set(target, z!, back, null);
    await expectLinks({ [a!]: [y!] });
    await set(source, b!, field, [y!, z!]);
    admin(`DELETE FROM app.base_entry WHERE id = '${y}';`);
    expect(await listed(source, a!, field)).toEqual([]);
    expect(await listed(source, b!, field)).toEqual([z]);
    // A link is a row, no document knows it.
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry WHERE base_id IN ('${source.base}', '${target.base}') AND (doc ? '${field}' OR doc ? '${back}')`,
      ),
    ).toBe("0");
  });

  it("count the version of both ends once, and record it in both bases", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, {}, {});
    const [a, b] = await addAll(source, "A", "B");
    const [x, y] = await addAll(target, "X", "Y");
    const from = lastSeq();
    const result = await writeBaseEntries(editor, source.base, source.table, [
      { id: a!, version: 1, values: { [field]: [x], [source.name]: "A2" } },
      { id: b!, version: 1, values: { [field]: [x, y] } },
      { values: { [source.name]: "C", [field]: [x] } },
    ]);
    if (result.status !== "written") throw new Error(result.status);
    expect(result.results).toMatchObject([
      { status: "changed", id: a, version: 2 },
      { status: "changed", id: b, version: 2 },
      { status: "created", version: 1 },
    ]);
    const c = (result.results[2] as { id: string }).id;
    // The changes and the new entry are two steps for the target, of which the last one is recorded.
    expect([version(x!), version(y!)]).toEqual([3, 2]);
    expect(recorded(from)).toEqual(
      [
        `${source.base} ${a} 2`,
        `${source.base} ${b} 2`,
        `${source.base} ${c} 1`,
        `${target.base} ${x} 3`,
        `${target.base} ${y} 2`,
      ].sort(),
    );
    expect(await listed(target, x!, back)).toEqual([a, b, c]);
    expect(
      sql(
        `SELECT (changed ->> '${back}') || ' ' || (updated_by = '${ids.editor}') FROM app.base_entry WHERE id = '${x}'`,
      ),
    ).toBe("3 true");
    // The list of the target changed since version 1, its name did not.
    const change = (values: Record<string, unknown>) =>
      changeBaseEntry(manager, target.base, target.table, x!, {
        version: 1,
        values,
      });
    expect(await change({ [back]: [] })).toEqual({
      status: "version_conflict",
      currentVersion: 3,
    });
    expect(await change({ [target.name]: "X2" })).toMatchObject({
      status: "changed",
      entry: { version: 4 },
    });
    // Nothing new, so no new version. Another order is one for this end alone.
    expect(await set(source, b!, field, [x!, y!])).toMatchObject({
      entry: { version: 2 },
    });
    expect(await set(source, b!, field, [y!, x!])).toMatchObject({
      entry: { values: { [field]: [y, x] }, version: 3 },
    });
    expect([version(x!), version(y!)]).toEqual([4, 2]);
  });

  it("of many entries are set in one call like one after the other", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, {}, {});
    const [x, y, z] = await addAll(target, "X", "Y", "Z");
    const [a, b, c] = await addAll(source, "A", "B", "C");
    await set(target, x!, back, [c!]);
    const write = async (...lists: [string, string[]][]) => {
      const written = await writeBaseEntries(
        manager,
        source.base,
        source.table,
        lists.map(([id, targets]) => ({
          id,
          version: version(id),
          values: { [field]: targets },
        })),
      );
      if (written.status !== "written") throw new Error(written.status);
      return written.results.map(({ status }) => status);
    };
    const ends = async () => [
      await Promise.all([a, b, c].map((id) => listed(source, id!, field))),
      await Promise.all([x, y, z].map((id) => listed(target, id!, back))),
    ];
    const changed = "changed";
    expect(await write([b!, [y!, x!]], [a!, [x!, z!]], [c!, [x!, y!]])).toEqual(
      [changed, changed, changed],
    );
    expect(await ends()).toEqual([
      [
        [x, z],
        [y, x],
        [x, y],
      ],
      [[c, b, a], [b, c], [a]],
    ]);
    const versions = [a, b, c, x, y, z].map((id) => version(id!));
    // One loses a link, one only changes its order and one stays as it is.
    await write([a!, [z!]], [b!, [x!, y!]], [c!, [x!, y!]]);
    expect(await ends()).toEqual([
      [[z], [x, y], [x, y]],
      [[c, b], [b, c], [a]],
    ]);
    expect([a, b, c, x, y, z].map((id) => version(id!))).toEqual(
      versions.map((before, n) => before + [1, 1, 0, 1, 0, 0][n]!),
    );
    // One that is refused leaves the others.
    expect(await write([a!, [randomUUID()]], [b!, []])).toEqual([
      "invalid_value",
      changed,
    ]);
    expect(await ends()).toEqual([
      [[z], [], [x, y]],
      [[c], [c], [a]],
    ]);
  });

  it("without another side leave the target alone, and a changed target those that link it", async () => {
    const { source, target } = await setup();
    const { field } = await link(source, target);
    const x = await add(target, "X");
    const from = lastSeq();
    const a = await add(source, "A", { [field]: [x] });
    await set(source, a, field, null);
    await set(source, a, field, [x]);
    expect(version(x)).toBe(1);
    expect(recorded(from).every((entry) => entry.startsWith(source.base))).toBe(
      true,
    );
    const before = version(a);
    await changeBaseEntry(manager, target.base, target.table, x, {
      version: 1,
      values: { [target.name]: "X2" },
    });
    expect(version(a)).toBe(before);
    expect((await read(source, a))!.links![field]!.targets).toEqual([
      { id: x, name: "X2" },
    ]);
  });

  it("work within a table, with and without another side", async () => {
    const place = (await setup()).source;
    const { field: parent, back: children } = await link(
      place,
      place,
      { multiple: false },
      {},
    );
    const { field: related } = await link(place, place);
    const [root, one, two] = await addAll(place, "Root", "One", "Two");
    await set(place, root!, children, [two!, one!]);
    expect(await listed(place, one!, parent)).toEqual([root]);
    // A new parent takes it from the old one.
    await set(place, two!, parent, [one!]);
    expect(await listed(place, root!, children)).toEqual([one]);
    expect(await listed(place, one!, children)).toEqual([two]);
    await set(place, root!, related, [root!, one!]);
    expect(await listed(place, root!, related)).toEqual([root, one]);
    expect((await read(place, one!))!.links).not.toHaveProperty(related);
    // Both ends of one link in one call, in the order given.
    const now = [version(root!), version(one!)];
    const both = await writeBaseEntries(manager, place.base, place.table, [
      { id: root!, version: now[0]!, values: { [children]: [] } },
      { id: one!, version: now[1]!, values: { [parent]: [two!] } },
    ]);
    expect(both).toMatchObject({
      results: [
        { status: "changed", version: now[0]! + 1 },
        { status: "changed", version: now[1]! + 1 },
      ],
    });
    expect(await listed(place, root!, children)).toEqual([]);
    expect(await listed(place, two!, children)).toEqual([one]);
  });

  it("are not taken away from a target that takes one, except by its own end", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, {}, { multiple: false });
    const [a, b] = await addAll(source, "A", "B");
    const [x, y] = await addAll(target, "X", "Y");
    await set(source, a!, field, [x!]);
    const before = stateOf(source, target);
    const taken = {
      status: "invalid_value",
      fieldId: field,
      message: expect.stringContaining("linked with another one already"),
    };
    // The whole entry stays as it is.
    expect(
      await changeBaseEntry(manager, source.base, source.table, b!, {
        version: 1,
        values: { [field]: [y, x], [source.name]: "B2" },
      }),
    ).toMatchObject(taken);
    expect(
      await createBaseEntry(manager, source.base, source.table, {
        values: { [field]: [x] },
      }),
    ).toMatchObject(taken);
    expect(stateOf(source, target)).toBe(before);
    // One wrong entry does not stop the others, and one can leave a target to the next.
    const many = await writeBaseEntries(manager, source.base, source.table, [
      { values: { [field]: [x] } },
      { id: a!, version: version(a!), values: { [field]: [] } },
      { id: b!, version: 1, values: { [field]: [x] } },
      { values: { [field]: [y] } },
    ]);
    expect(many).toMatchObject({
      results: [
        taken,
        { status: "changed" },
        { status: "changed" },
        { status: "created" },
      ],
    });
    expect(await listed(target, x!, back)).toEqual([b]);
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry WHERE table_id = '${source.table}'`,
      ),
    ).toBe("3");
    await set(target, x!, back, [a!]);
    expect(await listed(source, a!, field)).toEqual([x]);
    expect(await listed(source, b!, field)).toEqual([]);
  });

  it("lead to an entry of the linked table alone, by the name of its first field", async () => {
    const { source, target } = await setup();
    const { field } = await link(source, target);
    const elsewhere = await newTable(target.base);
    const foreign = await newPlace({}, ws.other);
    const a = await add(source, "A");
    for (const id of [
      randomUUID(),
      a,
      await add(elsewhere, "E"),
      await add(foreign, "F"),
    ]) {
      expect(await set(source, a, field, [id])).toEqual({
        status: "invalid_value",
        fieldId: field,
        message: UNKNOWN,
      });
    }
    for (const value of [a, [1], ["x"], { a }]) {
      expect(
        await changeBaseEntry(manager, source.base, source.table, a, {
          version: 1,
          values: { [field]: value },
        }),
      ).toMatchObject({ status: "invalid_value", fieldId: field });
    }
    expect(
      await createBaseField(manager, source.base, source.table, {
        name: "X",
        type: "link",
        link: { kind: "entry", tableId: foreign.table, multiple: true },
      }),
    ).toEqual({ status: "unknown_target" });

    const color = await createBaseField(manager, target.base, target.table, {
      name: "Farbe",
      type: "single_select",
    });
    if (color.status !== "created") throw new Error(color.status);
    const red = await createBaseFieldOption(
      manager,
      target.base,
      target.table,
      color.field.id,
      { name: "Rot", color: "red" },
    );
    if (red.status !== "created") throw new Error(red.status);
    const x = await add(target, "X", { [color.field.id]: red.option.id });
    const empty = await add(target, "Y");
    await set(source, a, field, [x, empty]);
    await changeBaseField(manager, target.base, target.table, color.field.id, {
      version: 1,
      after: null,
    });
    expect((await read(source, a))!.links![field]!.targets).toEqual([
      { id: x, name: "Rot" },
      { id: empty, name: null },
    ]);
  });

  it("are read in lists, and compared by equality alone", async () => {
    const { source, target } = await setup();
    const { field } = await link(source, target);
    const [x, y] = await addAll(target, "X", "Y");
    const a = await add(source, "A", { [field]: [y, x] });
    const b = await add(source, "B");
    const list = (rest: Partial<Parameters<typeof listBaseEntries>[3]> = {}) =>
      listBaseEntries(manager, source.base, source.table, {
        limit: 10,
        after: null,
        ...rest,
      });
    const linked = {
      id: a,
      values: { [field]: [y, x] },
      links: { [field]: { targets: [{ name: "Y" }, { name: "X" }] } },
    };
    expect(await list()).toMatchObject({
      items: [linked, { id: b, links: {} }],
    });
    expect(await list({ fieldIds: [field] })).toMatchObject({
      items: [linked, { id: b }],
    });
    expect(
      (await list({ fieldIds: [source.name] })) as { items: object[] },
    ).toMatchObject({ items: [{ id: a }, { id: b }] });
    // More about it in bases-werte-aus-verknuepfungen.test.ts.
    expect(
      await list({
        filter: [{ fieldId: field, comparison: "eq", values: [x] }],
        sort: [{ fieldId: field, descending: false }],
      }),
    ).toMatchObject({ items: [{ id: a }], next: null });
    expect(
      await list({
        filter: [{ fieldId: field, comparison: "gte", values: [x] }],
      }),
    ).toMatchObject({ status: "invalid", field: "filter" });
    expect(
      await summarizeBaseEntries(manager, source.base, source.table, {
        fieldIds: [field],
      }),
    ).toMatchObject({
      status: "ok",
      summary: { [field]: { filled: 1, hidden: 0 } },
    });
    expect(
      acting(
        "manager",
        `SELECT * FROM app.base_entry_page('${source.table}', ${quoted({ limit: 1, filter: [{ field, op: "gte", values: [x] }] })});`,
      ),
    ).toContain("the comparison does not fit the field");
  });
});

describe("at the same time", () => {
  it("both ends link without blocking each other and stay the same", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, {}, {});
    const sources = await addAll(source, "A", "B", "C");
    const targets = await addAll(target, "X", "Y", "Z");
    const write = (place: Place, list: string[], id: string, all: string[]) =>
      writeBaseEntries(
        manager,
        place.base,
        place.table,
        list.map((entry) => ({ id: entry, version: 1, values: { [id]: all } })),
      );
    const [first, second] = await Promise.all([
      write(source, sources, field, targets.toReversed()),
      write(target, targets.toReversed(), back, sources),
    ]);
    // The later one finds lists that changed after its version.
    const statuses = [first, second].map((result) => {
      if (result!.status !== "written") throw new Error(result!.status);
      return [...new Set(result!.results.map(({ status }) => status))];
    });
    expect(statuses.sort()).toEqual([["changed"], ["version_conflict"]]);
    for (const entry of sources) {
      const found = (await listed(source, entry, field)) as string[];
      expect([...found].sort()).toEqual([...targets].sort());
    }
  });

  it("only one gets a target that takes one, and a new limit holds", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, {}, { multiple: false });
    const x = await add(target, "X");
    const all = await addAll(source, "A", "B", "C", "D");
    const results = await Promise.all(
      all.map((entry) => set(source, entry, field, [x])),
    );
    expect(results.map(({ status }) => status).sort()).toEqual([
      "changed",
      "invalid_value",
      "invalid_value",
      "invalid_value",
    ]);
    expect(await listed(target, x, back)).toHaveLength(1);

    const { field: open } = await link(source, target);
    const y = await add(target, "Y");
    const [limited, linked] = await Promise.all([
      changeBaseField(manager, source.base, source.table, open, {
        version: 1,
        link: { multiple: false },
      }),
      set(source, all[0]!, open, [x, y]),
    ]);
    expect([limited!.status, linked!.status]).toEqual(
      limited!.status === "changed"
        ? ["changed", "invalid_value"]
        : ["several_links", "changed"],
    );
  });
});

describe("access", () => {
  it("to a hidden base tells the number of links and nothing else", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, {}, {});
    const [x, y, z] = await addAll(target, "Geheim", "Y", "Z");
    const a = await add(source, "A", { [field]: [x, y] });
    const b = await add(source, "B");
    const secrets = [target.base, target.table, back, x!, y!, "Geheim"];
    const hidden = { links: { [field]: { targets: [], hidden: 2 } } };
    // Of an account and of a token that is restricted to the first base.
    const restricted = createApiTokenValue();
    const tokenId = randomUUID();
    admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${tokenId}', '${ids.manager}', 'one base', '${restricted.hash}', '${restricted.displayPrefix}', '{}', '{${source.base}}');`);
    for (const who of [half, { ...manager, tokenId }]) {
      const entry = await read(source, a, who);
      expect(entry).toMatchObject(hidden);
      expect(entry!.values).not.toHaveProperty(field);
      const page = await listBaseEntries(who, source.base, source.table, {
        limit: 10,
        after: null,
      });
      expect(page).toMatchObject({ items: [hidden, { links: {} }] });
      const fields = await fieldsOf(source, who);
      expect(fields.at(-1)!.link).toEqual({
        kind: "entry",
        multiple: true,
        target: null,
      });
      const seen = JSON.stringify([entry, page, fields]);
      for (const secret of secrets) expect(seen).not.toContain(secret);

      // The id of an entry that is linked already gets the same answer as any other.
      const before = stateOf(source, target);
      const answers = [];
      for (const targets of [[x!, y!], [x!], [z!], [randomUUID()]]) {
        answers.push(await set(source, a, field, targets, who));
        answers.push(await set(source, b, field, targets, who));
      }
      expect(new Set(answers.map((answer) => JSON.stringify(answer)))).toEqual(
        new Set([JSON.stringify(answers[0])]),
      );
      expect(answers[0]).toEqual({
        status: "invalid_value",
        fieldId: field,
        message: UNKNOWN,
      });
      const unknown = [];
      for (const tableId of [target.table, randomUUID()]) {
        unknown.push(
          await createBaseField(who, source.base, source.table, {
            name: "X",
            type: "link",
            link: { kind: "entry", tableId, multiple: true },
          }),
        );
      }
      expect(unknown).toEqual([
        { status: "unknown_target" },
        { status: "unknown_target" },
      ]);
      // An empty list leaves what the account cannot see.
      expect(await set(source, a, field, [], who)).toMatchObject({
        status: "changed",
        entry: hidden,
      });
      expect(stateOf(source, target)).toBe(before);
      const from = lastSeq();
      await changeBaseEntry(who, source.base, source.table, a, {
        version: version(a),
        values: { [source.name]: `A ${randomUUID()}`, [field]: null },
      });
      expect(recorded(from)).toEqual([`${source.base} ${a} ${version(a)}`]);
      expect(await listed(source, a, field)).toEqual([x, y]);
    }
    // The database itself neither.
    expect(
      acting(
        "half",
        `SELECT (SELECT count(*) FROM app.base_link WHERE field_id = '${field}')
              + (SELECT count(*) FROM app.base_entry_link WHERE field_id = '${field}');`,
      ),
    ).toMatch(/^0$/m);
    expect(
      sql(
        `SELECT count(*) FROM app.change WHERE workspace_id = '${ws.own}' AND project_id = '${source.base}' AND object_id IN ('${x}', '${y}', '${back}')`,
      ),
    ).toBe("0");
  });

  it("needs the right to edit at the own end and to see the other one", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, {}, {});
    const a = await add(source, "A");
    const x = await add(target, "X");
    expect(await set(source, a, field, [x], editor)).toMatchObject({
      status: "changed",
      entry: { values: { [field]: [x] } },
    });
    const before = stateOf(source, target);
    expect(await set(target, x, back, [], editor)).toEqual({
      status: "forbidden",
    });
    expect(await set(source, a, field, [], reader)).toEqual({
      status: "forbidden",
    });
    for (const n of ["plain", "stranger", "outsider"] as const) {
      const who = actor(n);
      expect(await read(source, a, who), n).toBeNull();
      expect(await set(source, a, field, [], who), n).toEqual({
        status: "not_found",
      });
    }
    expect(stateOf(source, target)).toBe(before);
  });

  it("to manage needs both bases for another side", async () => {
    const { source, target } = await setup();
    const before = stateOf(source, target);
    const create = (who: Actor, from: Place, to: Place, both: boolean) =>
      createBaseField(who, from.base, from.table, {
        name: "X",
        type: "link",
        link: {
          kind: "entry",
          tableId: to.table,
          multiple: true,
          ...(both && { otherSide: { name: "Y", multiple: true } }),
        },
      });
    for (const both of [false, true]) {
      for (const [n, status] of [
        ["editor", "forbidden"],
        ["reader", "forbidden"],
        ["plain", "not_found"],
        ["stranger", "not_found"],
        ["outsider", "not_found"],
      ] as const) {
        expect(await create(actor(n), source, target, both), n).toEqual({
          status,
        });
      }
    }
    expect(stateOf(source, target)).toBe(before);
    // Seeing the target is enough for one side.
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${target.base}', '${ws.own}', 'base', '${ids.half}', ${role("project_viewer")});`);
    expect(await create(half, source, target, true)).toEqual({
      status: "other_forbidden",
    });
    expect(await create(half, source, target, false)).toMatchObject({
      status: "created",
    });
    await changeBase(manager, target.base, {
      version: (await getBase(manager, target.base))!.version,
      archived: true,
    });
    expect(await create(manager, source, target, true)).toEqual({
      status: "other_archived",
    });
  });

  it("leaves the entries of an archived base as they are", async () => {
    const { source, target } = await setup();
    const { field } = await link(source, target, {}, {});
    const { field: single } = await link(source, target);
    const [x, y] = await addAll(target, "X", "Y");
    const a = await add(source, "A", { [field]: [x, y] });
    await changeBase(manager, target.base, {
      version: (await getBase(manager, target.base))!.version,
      archived: true,
    });
    const before = stateOf(target);
    for (const targets of [[], [x!]]) {
      expect(await set(source, a, field, targets)).toMatchObject({
        status: "invalid_value",
        message: expect.stringContaining("archived"),
      });
    }
    // Neither its own order nor a link without another side changes anything there.
    expect(await set(source, a, field, [y!, x!])).toMatchObject({
      entry: { values: { [field]: [y, x] } },
    });
    expect(await set(source, a, single, [x!])).toMatchObject({
      entry: { values: { [single]: [x] } },
    });
    expect(stateOf(target)).toBe(before);
  });

  it("is checked by every function of the database, which are the only way", async () => {
    const { source, target } = await setup();
    const { field, back } = await link(source, target, {}, { multiple: false });
    const [a, b] = await addAll(source, "A", "B");
    const x = await add(target, "X");
    await set(source, a!, field, [x]);
    const before = stateOf(source, target);
    const links = { [field]: [x] };
    const change = (entry: object) =>
      `SELECT outcome FROM app.change_base_entries('${source.table}', ${quoted([{ id: b, version: 1, ...entry }])});`;
    const writes = [
      `SELECT app.create_base_entries('${source.table}', ${quoted([{ id: randomUUID(), links }])});`,
      change({ links }),
      `SELECT app.hold_base_entries('${source.table}', ${quoted([{ id: b, links }])});`,
    ];
    const seen = `SELECT count(*) FROM app.base_entry_links('${source.table}', '{${a}}', NULL, 10);`;
    const count = `SELECT app.base_entries_with_several_links('${field}') IS NULL;`;
    for (const n of ["reader", "plain", "stranger", "outsider"] as const) {
      for (const statement of writes) {
        expect(acting(n, statement), n).toContain("may not write entries");
      }
      expect(acting(n, seen), n).toMatch(n === "reader" ? /^1$/m : /^0$/m);
      expect(acting(n, count), n).toMatch(/^t$/m);
    }
    expect(acting("editor", count)).toMatch(/^t$/m);
    expect(acting("manager", count)).toMatch(/^f$/m);
    // What an operation would refuse before, the functions refuse as well.
    for (const [entry, reason] of [
      [{ links }, "link_taken"],
      [{ links: { [field]: [a] } }, "link_unknown"],
      [{ links: { [field]: [x, x] } }, "does not fit"],
      [{ links: { [field]: x } }, "does not fit"],
      [{ links: { [field]: ["x"] } }, "does not fit"],
      [{ links: { [source.name]: [] } }, "does not fit"],
      [{ links: { [back]: [] } }, "does not fit"],
      [{ values: { [field]: x } }, "does not fit"],
      [{ values: { [field]: null } }, "does not fit"],
    ] as const) {
      expect(acting("manager", change(entry)), JSON.stringify(entry)).toContain(
        reason,
      );
    }
    expect(
      acting(
        "manager",
        `SELECT app.change_base_entries('${target.table}', ${quoted([{ id: x, version: 9, links: { [back]: [a, b] } }])});`,
      ),
    ).toContain("does not fit");
    for (const statement of [
      `INSERT INTO app.base_entry_link VALUES ('${field}', '${source.base}', '${b}', '${target.base}', '${x}', 1, 1);`,
      `UPDATE app.base_entry_link SET position = 2 WHERE field_id = '${field}';`,
      `DELETE FROM app.base_entry_link WHERE field_id = '${field}';`,
      `UPDATE app.base_link SET target_field_id = NULL WHERE field_id = '${field}';`,
      `DELETE FROM app.base_link WHERE field_id = '${field}';`,
      `SELECT app.write_base_links('${source.table}', '[]');`,
      `SELECT app.set_all_base_links('${source.table}', '[]', '{}');`,
      `SELECT app.set_base_links('${source.base}', '${a}', NULL, '{}');`,
      `SELECT * FROM app.base_link_ends('${source.table}');`,
      `SELECT * FROM app.base_linked_ids('${a}', '${field}', true);`,
    ]) {
      expect(acting("manager", statement), statement).toContain(
        "permission denied",
      );
    }
    expect(stateOf(source, target)).toBe(before);
  });
});

describe("over the API", () => {
  const send = async (
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: object,
  ) => {
    const response = await fetch(new URL(`/api/v1/${path}`, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${token.token}`,
        ...(method !== "GET" && {
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  it("adds a field, links one entry and many, and reads them", async () => {
    const { source, target } = await setup();
    const path = `bases/${source.base}/tables/${source.table}`;
    const made = await send("POST", `${path}/fields`, {
      name: "Kunde",
      type: "link",
      link: {
        kind: "entry",
        tableId: target.table,
        otherSide: { name: "Bestellungen", multiple: false },
      },
    });
    expect(made).toMatchObject({
      status: 201,
      body: {
        format: null,
        link: {
          multiple: true,
          target: { baseId: target.base, tableId: target.table },
        },
      },
    });
    const field = made.body.id;
    const [x, y] = await addAll(target, "X", "Y");
    const first = await send("POST", `${path}/entries`, {
      values: { [field]: [x, y] },
    });
    expect(first).toMatchObject({
      status: 201,
      body: {
        values: { [field]: [x, y] },
        links: { [field]: { targets: [{ id: x, name: "X" }, {}], hidden: 0 } },
      },
    });
    expect(
      await send("POST", `${path}/entries/batch`, {
        entries: [
          { values: { [field]: [x] } },
          { values: { [field]: [randomUUID()] } },
          { values: {} },
        ],
      }),
    ).toMatchObject({
      status: 200,
      body: {
        results: [
          { status: 400, error: { field: `values.${field}` } },
          { status: 400, error: { field: `values.${field}` } },
          { status: 201 },
        ],
      },
    });
    const page = await send(
      "GET",
      `${path}/entries?fields=id,values.${field}&limit=1`,
    );
    expect(page.body.data).toEqual([
      {
        name: null,
        id: first.body.id,
        values: { [field]: [x, y] },
        links: first.body.links,
      },
    ]);
    expect(
      await send("PATCH", `${path}/fields/${field}`, {
        version: 1,
        link: { multiple: false },
      }),
    ).toMatchObject({
      status: 409,
      body: {
        error: {
          code: "several_links",
          message: "1 entry has more than one link in this field.",
        },
      },
    });
    expect(
      await send("GET", `${path}/entries?sort=values.${field}`),
    ).toMatchObject({
      status: 200,
      body: { data: [{ id: first.body.id }, { values: {} }] },
    });
    // Nothing about links where a table has none.
    const other = await send(
      "GET",
      `bases/${source.base}/tables/${(await newTable(source.base)).table}/entries`,
    );
    expect(other).toMatchObject({ status: 200, body: { data: [] } });
  });
});
