import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseEntry,
  changeBaseField,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseTable,
  duplicateBaseTable,
  getBaseEntry,
  listBaseEntries,
  listBaseFields,
  listLinkingEntries,
} from "@/lib/bases";
import type { NamedKind } from "@/lib/links";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Links of entries to tasks, projects and pages, and the way back. Like bases-verknuepfungen.test.ts
// the operations run against the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager", // of the bases and of both projects
  "editor", // edits in the bases and in the open project, does not see the closed one
  "member", // reads in the open project, sees none of the bases
  "stranger", // of no workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const tokens = {
  manager: createApiTokenValue(),
  member: createApiTokenValue(),
  outsider: createApiTokenValue(),
};
const ws: Record<"own" | "other", string> = {
  own: randomUUID(),
  other: randomUUID(),
};
const open = randomUUID();
const closed = randomUUID();
const foreign = randomUUID();
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const [manager, editor, member] = [
  actor("manager"),
  actor("editor"),
  actor("member"),
];
const KINDS = ["task", "project", "page"] as const;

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

const placeMember = (
  place: string,
  kind: "base" | "project",
  n: Name,
  key: string,
  workspace = ws.own,
) =>
  `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role(key)});`;

beforeAll(() => {
  const joins = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-objects-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Objects 1 ${run}'), ('${ws.other}', 'Objects 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["manager", "editor", "member"] as const).map((n) =>
      joins(ws.own, n, "member"),
    ),
    joins(ws.other, "manager", "member"),
    joins(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${open}', '${ws.own}', 'Open'), ('${closed}', '${ws.own}', 'Closed'), ('${foreign}', '${ws.other}', 'Foreign');
${placeMember(open, "project", "manager", "project_manager")}
${placeMember(closed, "project", "manager", "project_manager")}
${placeMember(foreign, "project", "manager", "project_manager", ws.other)}
${placeMember(open, "project", "editor", "project_editor")}
${placeMember(open, "project", "member", "project_viewer")}
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${(["manager", "member", "outsider"] as const).map((n) => `('${ids[n]}', 'objects ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
});

afterAll(() =>
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

const workspaceOf = (project: string) =>
  project === foreign ? ws.other : ws.own;

/** A task in these projects. */
function task(title: string, ...projects: string[]): string {
  const id = randomUUID();
  const workspace = workspaceOf(projects[0]!);
  admin(`BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id) VALUES ('${id}', '${workspace}', '${title}',
  (SELECT id FROM app.task_status WHERE workspace_id = '${workspace}' ORDER BY id LIMIT 1));
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES
  ${projects.map((project) => `('${id}', '${project}', '${workspace}')`).join(",")};
COMMIT;`);
  return id;
}
function page(title: string, project: string): string {
  const id = randomUUID();
  const workspace = workspaceOf(project);
  const type = `(SELECT id FROM app.page_type WHERE workspace_id = '${workspace}' ORDER BY id LIMIT 1)`;
  admin(`BEGIN;
INSERT INTO app.page (id, workspace_id, place_id, title, type_id, position)
  VALUES ('${id}', '${workspace}', '${project}', '${title}', ${type}, 1);
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id)
  VALUES ('${id}', '${workspace}', 1, '${title}', ${type});
COMMIT;`);
  return id;
}
/** A project of the manager, with some others who read it. */
function project(name: string, workspace: string, ...readers: Name[]): string {
  const id = randomUUID();
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${workspace}', '${name}');
${placeMember(id, "project", "manager", "project_manager", workspace)}
${readers.map((n) => placeMember(id, "project", n, "project_viewer", workspace)).join("\n")}`);
  return id;
}
/** An object the editor and the member see, one they do not see and one of the other workspace. */
const objects = (kind: NamedKind) =>
  kind === "project"
    ? {
        seen: project("Seen", ws.own, "editor", "member"),
        secret: project("Secret", ws.own),
        foreign: project("Foreign", ws.other),
      }
    : kind === "task"
      ? {
          seen: task("Seen", open),
          secret: task("Secret", closed),
          foreign: task("Foreign", foreign),
        }
      : {
          seen: page("Seen", open),
          secret: page("Secret", closed),
          foreign: page("Foreign", foreign),
        };
const trash = (kind: "task" | "page", id: string, trashed = true) =>
  admin(
    `UPDATE app.${kind} SET deleted_at = ${trashed ? "now()" : "NULL"} WHERE id = '${id}';`,
  );

type Place = { base: string; table: string; name: string };

/** A base with one table, for the manager and the editor. */
async function newPlace(): Promise<Place> {
  const made = await createBase(manager, ws.own, { name: `B ${randomUUID()}` });
  if (made.status !== "created") throw new Error(made.status);
  const base = made.base.id;
  admin(placeMember(base, "base", "editor", "project_editor"));
  const table = await createBaseTable(manager, base, { name: "T" });
  if (table.status !== "created") throw new Error(table.status);
  const [first] = await fieldsOf({ base, table: table.table.id });
  return { base, table: table.table.id, name: first!.id };
}
const fieldsOf = async ({ base, table }: Pick<Place, "base" | "table">) =>
  (await listBaseFields(manager, base, table, { limit: 100, after: null }))!
    .items;
async function link(
  { base, table }: Place,
  kind: NamedKind,
  multiple = true,
): Promise<string> {
  const result = await createBaseField(manager, base, table, {
    name: `L ${kind}`,
    type: "link",
    link: { kind, multiple },
  });
  if (result.status !== "created") throw new Error(result.status);
  expect(result.field.link).toEqual({ kind, multiple, target: null });
  return result.field.id;
}
async function add(
  { base, table, name }: Place,
  text: string,
  values: Record<string, unknown> = {},
): Promise<string> {
  const result = await createBaseEntry(manager, base, table, {
    values: { [name]: text, ...values },
  });
  if (!("entry" in result)) throw new Error(JSON.stringify(result));
  return result.entry.id;
}
const read = ({ base, table }: Place, entry: string, who = manager) =>
  getBaseEntry(who, base, table, entry);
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
/** What an account learns about a field: the ids and the number of the others. */
async function shown(
  place: Place,
  entry: string,
  field: string,
  who = manager,
) {
  const { values, links } = (await read(place, entry, who))!;
  return [values[field] ?? [], links![field]?.hidden ?? 0];
}
const back = (who: Actor, kind: NamedKind, id: string, limit = 100) =>
  listLinkingEntries(who, kind, id, { limit, after: null });
/** All links of the base, to tell that nothing changed. */
const stateOf = ({ base }: Place) =>
  sql(
    `SELECT (SELECT string_agg(e::text, ';' ORDER BY id) FROM app.base_entry e WHERE base_id = '${base}')
         || (SELECT COALESCE(string_agg(l::text, ';' ORDER BY entry_id, field_id, target_id), '')
               FROM app.base_entry_link l WHERE base_id = '${base}')`,
  );
const unknown = (fieldId: string) => ({
  status: "invalid_value",
  fieldId,
  message: expect.stringContaining("that the account can see"),
});
const restricted = (place: string): Actor => {
  const tokenId = randomUUID();
  const value = createApiTokenValue();
  admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${tokenId}', '${ids.manager}', 'one place', '${value.hash}', '${value.displayPrefix}', '{}', '{${place}}');`);
  return { ...manager, tokenId };
};

describe("a link field for tasks, projects or pages", () => {
  it("shows what it links to, and is copied with the table", async () => {
    const place = await newPlace();
    for (const kind of KINDS) await link(place, kind, kind !== "page");
    const copy = await duplicateBaseTable(editor, place.base, place.table, {
      name: "K",
    });
    expect(copy).toEqual({ status: "forbidden" });
    const made = await duplicateBaseTable(manager, place.base, place.table, {
      name: "K",
    });
    if (made.status !== "created") throw new Error(made.status);
    expect(
      (await fieldsOf({ base: place.base, table: made.table.id }))
        .slice(1)
        .map((field) => field.link),
    ).toEqual([
      { kind: "task", multiple: true, target: null },
      { kind: "project", multiple: true, target: null },
      { kind: "page", multiple: false, target: null },
    ]);
  });

  it("takes only objects of its kind and workspace", async () => {
    const place = await newPlace();
    const a = await add(place, "A");
    for (const kind of KINDS) {
      const field = await link(place, kind);
      const { seen, foreign: other } = objects(kind);
      const wrong = objects(kind === "task" ? "page" : "task").seen;
      const before = stateOf(place);
      for (const id of [other, wrong, a, place.base, randomUUID()]) {
        expect(await set(place, a, field, [seen, id]), kind).toEqual(
          unknown(field),
        );
      }
      expect(stateOf(place)).toBe(before);
      expect(await set(place, a, field, [seen]), kind).toMatchObject({
        status: "changed",
        entry: {
          values: { [field]: [seen] },
          links: { [field]: { targets: [{ id: seen }], hidden: 0 } },
        },
      });
    }
  });

  it("changes the entry alone, not what it links to", async () => {
    const place = await newPlace();
    const field = await link(place, "task");
    const { seen } = objects("task");
    const versionOf = () =>
      sql(`SELECT version FROM app.task WHERE id = '${seen}'`);
    const before = versionOf();
    const from = sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    );
    const a = await add(place, "A", { [field]: [seen] });
    await set(place, a, field, []);
    // The same list again is no change.
    expect(await set(place, a, field, [])).toMatchObject({
      entry: { version: 2 },
    });
    expect(versionOf()).toBe(before);
    expect(
      sql(
        `SELECT string_agg(concat_ws(' ', project_id, object_type, object_id, version), ',' ORDER BY seq)
           FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from}`,
      ),
    ).toBe([1, 2].map((v) => `${place.base} base_entry ${a} ${v}`).join(","));
  });
});

describe("hidden objects", () => {
  it("are only told as a number, and answer like none at all", async () => {
    const place = await newPlace();
    const a = await add(place, "A");
    const b = await add(place, "B");
    for (const kind of KINDS) {
      const field = await link(place, kind);
      const { seen, secret } = objects(kind);
      await set(place, a, field, [secret, seen]);
      expect(await shown(place, a, field)).toEqual([[secret, seen], 0]);
      expect(await shown(place, a, field, editor)).toEqual([[seen], 1]);
      const page = await listBaseEntries(editor, place.base, place.table, {
        limit: 10,
        after: null,
      });
      const entry = await read(place, a, editor);
      for (const text of [entry, page].map((answer) =>
        JSON.stringify(answer),
      )) {
        expect(text, kind).not.toContain(secret);
        expect(text, kind).not.toContain("Secret");
      }
      const before = stateOf(place);
      const answers = [];
      for (const entryId of [a, b]) {
        for (const id of [secret, randomUUID()]) {
          answers.push(await set(place, entryId, field, [id], editor));
          answers.push(await set(place, entryId, field, [seen, id], editor));
        }
      }
      for (const answer of answers) expect(answer).toEqual(unknown(field));
      expect(stateOf(place)).toBe(before);
    }
  });

  it("stay behind the visible ones when these are replaced, moved or removed", async () => {
    const place = await newPlace();
    const field = await link(place, "task");
    const [o1, o2, o3] = ["1", "2", "3"].map((n) => task(n, open));
    const [c1, c2] = ["4", "5"].map((n) => task(n, closed));
    const both = task("6", closed, open);
    const a = await add(place, "A", { [field]: [o1, c2, o2, c1, both] });
    expect(await shown(place, a, field, editor)).toEqual([[o1, o2, both], 2]);
    const before = stateOf(place);
    // Only what it sees and as it is, so nothing changes, not even the order of the hidden ones.
    expect(await set(place, a, field, [o1!, o2!, both], editor)).toMatchObject({
      status: "changed",
      entry: { version: 1 },
    });
    expect(stateOf(place)).toBe(before);

    expect(await set(place, a, field, [both, o3!, o1!], editor)).toMatchObject({
      entry: {
        values: { [field]: [both, o3, o1] },
        links: { [field]: { hidden: 2 } },
        version: 2,
      },
    });
    expect(await shown(place, a, field)).toEqual([[both, o3, o1, c2, c1], 0]);
    await set(place, a, field, [o1!, both], editor);
    expect(await shown(place, a, field)).toEqual([[o1, both, c2, c1], 0]);
    expect(await set(place, a, field, null, editor)).toMatchObject({
      entry: { links: { [field]: { targets: [], hidden: 2 } } },
    });
    expect(await shown(place, a, field)).toEqual([[c2, c1], 0]);
    await set(place, a, field, [o2!], editor);
    expect(await shown(place, a, field)).toEqual([[o2, c2, c1], 0]);
    // Whoever sees them all orders them all.
    await set(place, a, field, [c1!, o2!]);
    expect(await shown(place, a, field)).toEqual([[c1, o2], 0]);
  });

  it("give way to a new value in a field for one link, but not to none", async () => {
    const place = await newPlace();
    const field = await link(place, "page", false);
    const { seen, secret } = objects("page");
    const a = await add(place, "A", { [field]: [secret] });
    const before = stateOf(place);
    expect(await set(place, a, field, [], editor)).toMatchObject({
      status: "changed",
      entry: { version: 1, links: { [field]: { targets: [], hidden: 1 } } },
    });
    expect(await set(place, a, field, [secret], editor)).toEqual(
      unknown(field),
    );
    expect(stateOf(place)).toBe(before);
    await set(place, a, field, [seen], editor);
    expect(await shown(place, a, field)).toEqual([[seen], 0]);
    await set(place, a, field, [], editor);
    expect(await shown(place, a, field)).toEqual([[], 0]);
  });

  it("depend on what the token may see as well", async () => {
    const place = await newPlace();
    const field = await link(place, "task");
    const [seen, secret] = [task("Seen", open), task("Secret", closed)];
    const a = await add(place, "A", { [field]: [secret, seen] });
    const onlyBase = restricted(place.base);
    expect(await shown(place, a, field, onlyBase)).toEqual([[], 2]);
    expect(await set(place, a, field, [seen], onlyBase)).toEqual(
      unknown(field),
    );
    expect(await back(onlyBase, "task", seen)).toBeNull();
    const onlyProject = restricted(open);
    expect(await read(place, a, onlyProject)).toBeNull();
    expect(await back(onlyProject, "task", secret)).toBeNull();
    expect(await back(onlyProject, "task", seen)).toEqual({
      items: [],
      hidden: 1,
      next: null,
    });
  });
});

describe("the trash", () => {
  it("hides a link until the object is restored or deleted for good", async () => {
    const place = await newPlace();
    for (const kind of ["task", "page"] as const) {
      const make = (title: string, project = open) =>
        kind === "task" ? task(title, project) : page(title, project);
      const field = await link(place, kind);
      const single = await link(place, kind, false);
      const [x, y, secret] = [make("X"), make("Y"), make("S", closed)];
      const a = await add(place, "A", {
        [field]: [x, secret, y],
        [single]: [x],
      });
      trash(kind, x);
      trash(kind, secret);
      expect((await read(place, a))!.links).not.toHaveProperty(single);
      for (const who of [manager, editor]) {
        // Neither shown nor counted.
        expect(await shown(place, a, field, who), kind).toEqual([[y], 0]);
        expect(await back(who, kind, x)).toBeNull();
        expect(await set(place, a, field, [y, x], who)).toEqual(unknown(field));
      }
      // An entry whose other link comes back has two of them.
      expect(
        await changeBaseField(manager, place.base, place.table, field, {
          version: 1,
          link: { multiple: false },
        }),
      ).toEqual({ status: "several_links", entryCount: 1 });
      await set(place, a, field, []);
      await set(place, a, single, []);
      trash(kind, x, false);
      trash(kind, secret, false);
      expect(await shown(place, a, field)).toEqual([[x, secret], 0]);
      expect(await shown(place, a, single)).toEqual([[x], 0]);
      expect((await back(editor, kind, x))!.items).toHaveLength(2);

      // In a field for one link a new one takes the place of one in the trash.
      trash(kind, x);
      await set(place, a, single, [y]);
      trash(kind, x, false);
      expect(await shown(place, a, single)).toEqual([[y], 0]);

      const version = (await read(place, a))!.version;
      admin(`DELETE FROM app.${kind} WHERE id = '${x}';`);
      expect(await shown(place, a, field)).toEqual([[secret], 0]);
      expect((await read(place, a))!.version).toBe(version);
      expect(
        sql(
          `SELECT count(*) FROM app.base_entry_link WHERE target_id = '${x}'`,
        ),
      ).toBe("0");
    }
  });

  it("is no matter of archiving a project", async () => {
    const place = await newPlace();
    const field = await link(place, "project");
    const old = project("Old", ws.own);
    admin(`UPDATE app.project SET archived_at = now() WHERE id = '${old}';`);
    const a = await add(place, "A", { [field]: [old] });
    expect((await read(place, a))!.links![field]).toEqual({
      targets: [{ id: old, name: "Old" }],
      hidden: 0,
    });
    expect((await back(manager, "project", old))!.items).toHaveLength(1);
  });
});

describe("the entries that link to an object", () => {
  it("come in pages, with table, base and field", async () => {
    const place = await newPlace();
    for (const kind of KINDS) {
      const { seen: target } = objects(kind);
      const fields = [await link(place, kind), await link(place, kind, false)];
      const entries = [];
      for (const text of ["A", "B", "C"]) {
        entries.push(await add(place, text, { [fields[0]!]: [target] }));
      }
      await set(place, entries[0]!, fields[1]!, [target]);
      const found = [];
      let after = null;
      do {
        const list: NonNullable<Awaited<ReturnType<typeof back>>> =
          (await listLinkingEntries(manager, kind, target, {
            limit: 3,
            after,
          }))!;
        expect(list.hidden).toBe(0);
        found.push(...list.items);
        after = list.next;
      } while (after);
      expect(
        found.map(({ id, name, field }) => `${field.id} ${name} ${id}`).sort(),
        kind,
      ).toEqual(
        [
          `${fields[0]} A ${entries[0]}`,
          `${fields[0]} B ${entries[1]}`,
          `${fields[0]} C ${entries[2]}`,
          `${fields[1]} A ${entries[0]}`,
        ].sort(),
      );
      expect(found[0]).toMatchObject({
        table: { id: place.table, name: "T" },
        base: { id: place.base },
        field: { name: `L ${kind}` },
      });
    }
  });

  it("are a number for whoever does not see the base, and nothing without the object", async () => {
    const [place, other] = [await newPlace(), await newPlace()];
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${other.base}' AND user_id = '${ids.editor}';`,
    );
    for (const kind of KINDS) {
      const { seen, secret } = objects(kind);
      for (const at of [place, other]) {
        const field = await link(at, kind);
        await add(at, "Hidden name", { [field]: [seen, secret] });
      }
      const counts = async (who: Actor, id: string) => {
        const list = await back(who, kind, id);
        return list && [list.items.length, list.hidden];
      };
      expect(await counts(manager, seen)).toEqual([2, 0]);
      expect(await counts(editor, seen)).toEqual([1, 1]);
      expect(await back(member, kind, seen)).toEqual({
        items: [],
        hidden: 2,
        next: null,
      });
      expect(JSON.stringify(await back(editor, kind, seen))).not.toContain(
        other.base,
      );
      expect(await counts(manager, secret)).toEqual([2, 0]);
      for (const n of ["editor", "member", "stranger", "outsider"] as const) {
        expect(await back(actor(n), kind, secret), n).toBeNull();
      }
      for (const n of ["stranger", "outsider"] as const) {
        expect(await back(actor(n), kind, seen), n).toBeNull();
      }
    }
  });
});

describe("the database", () => {
  it("checks the rights in every function and row by itself", async () => {
    const place = await newPlace();
    const field = await link(place, "task");
    const [seen, secret] = [task("Seen", open), task("Secret", closed)];
    const a = await add(place, "A", { [field]: [secret, seen] });
    const before = stateOf(place);
    const hidden = (id: string) =>
      `SELECT 'hidden ' || app.count_hidden_base_links('task', '${id}');`;
    const rows = `SELECT 'rows ' || count(*) FROM app.base_entry_link WHERE field_id = '${field}';`;
    const links = `SELECT 'links ' || count(*) FROM app.base_entry_links('${place.table}', '{${a}}', NULL, 10);`;
    for (const [n, ofSeen, ofSecret, seenRows, seenLinks] of [
      ["manager", 0, 0, 2, 1],
      ["editor", 0, 0, 1, 1],
      ["member", 1, 0, 0, 0],
      ["stranger", 0, 0, 0, 0],
      ["outsider", 0, 0, 0, 0],
    ] as const) {
      expect(
        acting(n, `${hidden(seen)}\n${hidden(secret)}\n${rows}\n${links}`),
        n,
      ).toBe(
        `hidden ${ofSeen}\nhidden ${ofSecret}\nrows ${seenRows}\nlinks ${seenLinks}`,
      );
    }
    const write = (id: string) =>
      `SELECT outcome FROM app.change_base_entries('${place.table}', ${quoted([{ id: a, version: 1, links: { [field]: [id] } }])});`;
    expect(acting("editor", write(secret))).toContain("link_unknown");
    for (const n of ["member", "stranger", "outsider"] as const) {
      expect(acting(n, write(seen)), n).toContain("may not write entries");
    }
    for (const statement of [
      `SELECT * FROM app.base_link_targets('${ws.own}', 'task', '{${secret}}');`,
      `INSERT INTO app.base_entry_link (field_id, base_id, entry_id, target_task_id, position, target_position)
         VALUES ('${field}', '${place.base}', '${a}', '${seen}', 1, 1);`,
    ]) {
      expect(acting("manager", statement), statement).toContain(
        "permission denied",
      );
    }
    // A definition belongs to whoever manages the base, and has no other side.
    const define = (columns: string, values: string) =>
      `INSERT INTO app.base_link (field_id, workspace_id, base_id, table_id, target_kind${columns})
         VALUES ('${place.name}', '${ws.own}', '${place.base}', '${place.table}', 'task'${values});`;
    expect(acting("editor", define("", ""))).toContain("row-level security");
    expect(
      acting("manager", define(", target_field_id", `, '${field}'`)),
    ).toContain("violates check constraint");
    expect(stateOf(place)).toBe(before);
  });

  it("judges many objects like the check of a single one", () => {
    const all = KINDS.flatMap((kind) =>
      Object.entries(objects(kind)).map(([key, id]) => ({
        kind,
        id,
        ws: key === "foreign" ? ws.other : ws.own,
      })),
    );
    const trashed = task("Trashed", open);
    trash("task", trashed);
    all.push({ kind: "task", id: trashed, ws: ws.own });
    for (const n of names) {
      const out = psqlSession(
        "postgres",
        `SELECT set_config('buketz.acting_account', '${ids[n]}', false) \\g /dev/null
SELECT count(*) FROM jsonb_to_recordset(${quoted(all)}) o(kind text, id uuid, ws uuid)
 WHERE app.sees_link_end(o.kind, o.id) IS DISTINCT FROM
       (SELECT x.visible FROM app.base_link_targets(o.ws, o.kind, ARRAY[o.id]) x);`,
      );
      expect(out, n).toBe("0");
    }
  });
});

describe("over the API", () => {
  const send = async (
    method: "GET" | "POST",
    path: string,
    body?: object,
    who: keyof typeof tokens = "manager",
  ) => {
    const response = await fetch(new URL(`/api/v1/${path}`, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${tokens[who].token}`,
        ...(method !== "GET" && {
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  it("adds a field for each kind, links and lists the way back", async () => {
    const place = await newPlace();
    const path = `bases/${place.base}/tables/${place.table}`;
    for (const kind of KINDS) {
      for (const wrong of [
        { kind, tableId: place.table },
        { kind, otherSide: { name: "R" } },
        { kind: "file" },
        { tableId: place.table },
      ]) {
        expect(
          await send("POST", `${path}/fields`, {
            name: "X",
            type: "link",
            link: wrong,
          }),
          JSON.stringify(wrong),
        ).toMatchObject({ status: 400 });
      }
      const made = await send("POST", `${path}/fields`, {
        name: "Bezug",
        type: "link",
        link: { kind },
      });
      expect(made).toMatchObject({
        status: 201,
        body: { link: { kind, multiple: true, target: null } },
      });
      const { seen, secret } = objects(kind);
      const entries: string[] = [];
      for (const text of ["A", "B"]) {
        const entry = await send("POST", `${path}/entries`, {
          values: { [place.name]: text, [made.body.id]: [seen, secret] },
        });
        expect(entry).toMatchObject({
          status: 201,
          body: { links: { [made.body.id]: { hidden: 0 } } },
        });
        entries.push(entry.body.id);
      }
      const list = `${kind}s/${secret}/base-entries`;
      const first = await send("GET", `${list}?limit=1`);
      expect(first).toMatchObject({
        status: 200,
        body: {
          data: [
            {
              table: { id: place.table, name: "T" },
              base: { id: place.base },
              field: { id: made.body.id, name: "Bezug" },
            },
          ],
          hidden: 0,
        },
      });
      const second = await send(
        "GET",
        `${list}?limit=1&fields=id,name&cursor=${first.body.nextCursor}`,
      );
      expect(Object.keys(second.body.data[0]).sort()).toEqual(["id", "name"]);
      expect([first.body.data[0].id, second.body.data[0].id].sort()).toEqual(
        entries.sort(),
      );
      expect(await send("GET", `${list}?cursor=x`)).toMatchObject({
        status: 400,
      });
      for (const who of ["member", "outsider"] as const) {
        expect(await send("GET", list, undefined, who)).toMatchObject({
          status: 404,
        });
      }
      const counted = await send(
        "GET",
        `${kind}s/${seen}/base-entries`,
        undefined,
        "member",
      );
      expect(counted).toEqual({
        status: 200,
        body: { data: [], nextCursor: null, hidden: 2 },
      });
    }
  });
});
