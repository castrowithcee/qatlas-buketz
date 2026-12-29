import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { taskPath, projectPath } from "@/lib/auth/routes";
import {
  addBaseComment,
  changeBase,
  changeBaseEntry,
  createBaseEntry,
  duplicateBaseEntry,
  getBase,
  getBaseEntry,
  listBaseComments,
  listBaseEntries,
  listEntryFiles,
  readEntryTargetTitles,
  writeBaseEntries,
} from "@/lib/bases";
import { getLinkOverview, listLinks } from "@/lib/links";
import { listNotifications } from "@/lib/notifications";
import { mentionDirective } from "@/lib/notifications/rules";
import {
  acting,
  actor,
  addEntry,
  addField,
  admin,
  change,
  got,
  ids,
  manager,
  newBase,
  newTable,
  readEntry,
  remove,
  restore,
  send,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
  type Table,
} from "./bases-papierkorb-daten";
import { baseUrl, waitFor } from "./stack";

// The descriptions of the entries of a base: their revisions, what they link to, whom they mention, and
// copies of entries. The operations run against the runtime role through psql-db.ts, what the database
// refuses by itself with SQL, the contract over HTTP. The mentions are counted by the worker of the stack.
vi.mock("@/lib/db", async () => import("./psql-db"));

const editor = actor("editor");
const members = {
  editor: "editor",
  reader: "viewer",
  gone: "viewer",
} as const;
/** Everybody for whom nothing of the base exists. */
const nobody = ["plain", "stranger", "outsider"] as const;
const project = randomUUID(); // the manager and the reader see it, the editor does not
const task = randomUUID(); // in it

beforeAll(() => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'Keller');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${project}', '${ws.own}', 'project', '${ids.manager}', ${role("project_manager")}),
  ('${project}', '${ws.own}', 'project', '${ids.reader}', ${role("project_viewer")}),
  ('${project}', '${ws.own}', 'project', '${ids.plain}', ${role("project_viewer")});
INSERT INTO app.task (id, workspace_id, title, status_id, created_by)
  SELECT '${task}', '${ws.own}', 'Regal bauen', id, '${ids.manager}' FROM app.task_status
   WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1;
INSERT INTO app.task_project (task_id, workspace_id, project_id) VALUES ('${task}', '${ws.own}', '${project}');`);
});
afterAll(() => {
  tearDown();
  vi.unstubAllEnvs();
});

const newPlace = async (name = "Weine") =>
  newTable(await newBase(name, members), "Flaschen");
async function add(table: Table, name: string, description?: string) {
  const { base, id } = table;
  const values = { [table.name]: name };
  return got(
    await createBaseEntry(editor, base, id, { values, description }),
    "created",
  ).entry;
}
const describeAs = (
  who: Actor,
  { base, id }: Table,
  entry: string,
  text: string,
  revision: number,
) => changeBaseEntry(who, base, id, entry, { description: { text, revision } });
const stored = (entry: string) =>
  sql(
    `SELECT concat_ws(' ', d.revision, d.changed_by, d.text) FROM app.base_entry_description d WHERE d.entry_id = '${entry}'`,
  );
const refOf = ({ base, id }: Table, entryId: string) => ({
  baseId: base,
  tableId: id,
  entryId,
});

describe("the description of an entry", () => {
  it("is kept as it was written and has a revision of its own", async () => {
    const table = await newPlace();
    const text = "# Lage\n\n*  Süd \n";
    const entry = await add(table, "a", text);
    expect(entry).toMatchObject({
      description: text,
      descriptionRevision: 1,
      version: 1,
    });
    const empty = await add(table, "b");
    expect(empty).toMatchObject({ description: "", descriptionRevision: 0 });
    expect(stored(empty.id)).toBe("");

    const { base, id } = table;
    const named = (version: number, name: string) =>
      changeBaseEntry(manager, base, id, entry.id, {
        version,
        values: { [table.name]: name },
      });
    expect(got(await named(1, "a2"), "changed").entry).toMatchObject({
      description: text,
      descriptionRevision: 1,
      version: 2,
    });
    // Neither stands in the way of the other, whatever is known of it.
    expect(
      got(await describeAs(editor, table, entry.id, "Neu", 1), "changed").entry,
    ).toMatchObject({
      name: "a2",
      description: "Neu",
      descriptionRevision: 2,
      version: 3,
    });
    expect(got(await named(2, "a3"), "changed").entry).toMatchObject({
      description: "Neu",
      descriptionRevision: 2,
      version: 4,
    });
    // The same again, whatever it was made from.
    for (const revision of [1, 2]) {
      expect(
        got(
          await describeAs(editor, table, entry.id, "Neu", revision),
          "changed",
        ).entry,
      ).toMatchObject({ descriptionRevision: 2, version: 4 });
    }
    expect(stored(entry.id)).toBe(`2 ${ids.editor} Neu`);
    expect(
      got(await describeAs(editor, table, entry.id, "", 2), "changed").entry,
    ).toMatchObject({ description: "", descriptionRevision: 3 });
    expect(await describeAs(editor, table, entry.id, "Anfang", 0)).toEqual({
      status: "description_conflict",
      current: { description: "", descriptionRevision: 3 },
    });
  });

  it("is never replaced by somebody who did not see it", async () => {
    const table = await newPlace();
    const { base, id, name } = table;
    const entry = await add(table, "a", "eins");
    const both = await Promise.all(
      ["zwei", "drei"].map((text) =>
        describeAs(editor, table, entry.id, text, 1),
      ),
    );
    expect(both.map(({ status }) => status).sort()).toEqual([
      "changed",
      "description_conflict",
    ]);
    const now = await readEntry(table, entry.id);
    const { description, descriptionRevision } = now;
    expect(both).toContainEqual({
      status: "description_conflict",
      current: { description, descriptionRevision },
    });
    // With values nothing at all is written.
    expect(
      await changeBaseEntry(editor, base, id, entry.id, {
        version: now.version,
        values: { [name]: "b" },
        description: { text: "vier", revision: 1 },
      }),
    ).toMatchObject({ status: "description_conflict" });
    expect(await describeAs(editor, table, entry.id, "vier", 3)).toEqual({
      status: "unknown_revision",
    });
    for (const text of ["x".repeat(100_001), "a\0"]) {
      expect(await describeAs(editor, table, entry.id, text, 2)).toEqual({
        status: "invalid_description",
      });
    }
    expect(await readEntry(table, entry.id)).toEqual(now);
    const long = "ü ".repeat(50_000);
    expect(
      got(await describeAs(editor, table, entry.id, long, 2), "changed").entry
        .description,
    ).toBe(long);
  });

  it("is in a list only for who asks for it", async () => {
    const table = await newPlace();
    await add(table, "a", "Text");
    await add(table, "b");
    const list = async (descriptions?: boolean) =>
      got(
        await listBaseEntries(actor("reader"), table.base, table.id, {
          limit: 10,
          after: null,
          descriptions,
        }),
        "ok",
      ).items;
    for (const entry of await list()) {
      expect(entry).not.toHaveProperty("description");
      expect(entry).not.toHaveProperty("descriptionRevision");
    }
    expect(await list(true)).toMatchObject([
      { name: "a", description: "Text", descriptionRevision: 1 },
      { name: "b", description: "", descriptionRevision: 0 },
    ]);
  });

  it("is written with many others, each with its own answer, and told once", async () => {
    const table = await newPlace();
    const { base, id, name } = table;
    const [a, b] = [await add(table, "a", "A"), await add(table, "b", "B")];
    const from = sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    );
    const { results } = got(
      await writeBaseEntries(editor, base, id, [
        {
          id: a.id,
          version: 1,
          values: { [name]: "a2" },
          description: { text: "A2", revision: 1 },
        },
        {
          id: b.id,
          version: 1,
          values: { [name]: "b2" },
          description: { text: "B2", revision: 0 },
        },
        { values: { [name]: "c" }, description: "C" },
        { values: { [name]: "d" }, description: "x".repeat(100_001) },
      ]),
      "written",
    );
    expect(results).toMatchObject([
      { status: "changed", version: 2 },
      {
        status: "description_conflict",
        current: { description: "B", descriptionRevision: 1 },
      },
      { status: "created", version: 1 },
      { status: "invalid_description" },
    ]);
    expect(await readEntry(table, a.id)).toMatchObject({
      name: "a2",
      description: "A2",
      version: 2,
    });
    expect(await readEntry(table, b.id)).toEqual(b);
    const made = (results[2] as { id: string }).id;
    expect(
      sql(
        `SELECT string_agg(concat_ws(' ', object_type, object_id, kind, version), ',' ORDER BY seq)
           FROM app.change WHERE workspace_id = '${ws.own}' AND seq > ${from}`,
      ),
    ).toBe(`base_entry ${a.id} upsert 2,base_entry ${made} upsert 1`);
  });
});

describe("access to a description", () => {
  it("is that to the base, through every operation and function", async () => {
    const table = await newPlace();
    const entry = await add(table, "a", "Geheim");
    const before = stored(entry.id);
    const written = (text: string) =>
      `'${JSON.stringify([{ id: entry.id, revision: 1, text, references: [] }])}'`;
    const functions = [
      `SELECT app.set_entry_descriptions('${table.id}', ${written("X")});`,
      `SELECT app.set_entry_references('${table.id}', ${written("X")});`,
      `SELECT app.hold_entry_references('${table.id}', ARRAY['${task}']::uuid[]);`,
    ];
    const rows = (n: Name) =>
      acting(
        n,
        `SELECT 'sees ' || count(*) FROM app.base_entry_description WHERE entry_id = '${entry.id}';`,
      );
    for (const n of ["reader", ...nobody] as const) {
      const isReader = n === "reader";
      expect(await describeAs(actor(n), table, entry.id, "X", 1), n).toEqual({
        status: isReader ? "forbidden" : "not_found",
      });
      expect(
        await duplicateBaseEntry(actor(n), refOf(table, entry.id)),
        n,
      ).toEqual({ status: isReader ? "forbidden" : "not_found" });
      for (const statement of functions) {
        expect(acting(n, statement), n).toContain("may not write entries");
      }
      const seen = await getBaseEntry(actor(n), table.base, table.id, entry.id);
      expect(seen?.description, n).toBe(isReader ? "Geheim" : undefined);
      expect(rows(n), n).toContain(isReader ? "sees 1" : "sees 0");
      const links = await listLinks(actor(n), "base_entry", entry.id, {
        limit: 10,
        after: null,
      });
      expect(links, n).toEqual(
        isReader ? { items: [], hidden: 0, next: null } : null,
      );
    }
    // Only the functions write, only the worker tells of mentions.
    for (const statement of [
      `UPDATE app.base_entry_description SET text = 'X' WHERE entry_id = '${entry.id}';`,
      `DELETE FROM app.base_entry_reference;`,
      `SELECT * FROM app.base_entry_mention;`,
    ]) {
      expect(acting("manager", statement)).toContain("permission denied");
    }
    expect(
      acting(
        "manager",
        `SELECT app.tell_entry_mentions('${entry.id}', 1, '{}');`,
      ),
    ).toContain("only the worker");
    expect(
      acting(
        "manager",
        `SELECT 'reads ' || count(*) FROM app.uncounted_entry_mentions('${entry.id}');`,
      ),
    ).toContain("reads 0");
    // An entry of another table, and a revision that is not the current one.
    const other = await newPlace("Andere");
    for (const [where, revision] of [
      [other.id, 1],
      [table.id, 2],
    ] as const) {
      expect(
        acting(
          "manager",
          `SELECT app.set_entry_descriptions('${where}', '${JSON.stringify([{ id: entry.id, revision, text: "X" }])}');`,
        ),
      ).toContain("not an entry of the table with this revision");
    }
    expect(await describeAs(editor, other, entry.id, "X", 1)).toEqual({
      status: "no_entry",
    });
    expect(stored(entry.id)).toBe(before);
  });

  it("tells the names in it to who sees the entry, as far as they see those", async () => {
    const table = await newPlace();
    const entry = await add(table, "a");
    const targets = [
      { kind: "task", id: task },
      { kind: "account", id: ids.reader },
      { kind: "account", id: ids.plain },
    ] as const;
    const titles = async (n: Name, id = entry.id) =>
      (await readEntryTargetTitles(actor(n), id, [...targets])).map(
        ({ id }) => id,
      );
    // Who does not see the base cannot be mentioned at its entries.
    expect(await titles("manager")).toEqual([task, ids.reader]);
    expect(await titles("reader")).toEqual([task, ids.reader]);
    expect(await titles("editor")).toEqual([ids.reader]);
    for (const n of nobody) expect(await titles(n), n).toEqual([]);
    for (const id of ["x", randomUUID()]) {
      expect(await titles("manager", id)).toEqual([]);
    }
    await remove.entry(table, entry.id);
    expect(await titles("manager")).toEqual([]);
  });

  it("only reads in an archived base", async () => {
    const table = await newPlace();
    const entry = await add(table, "a", "Bleibt");
    const { version } = (await getBase(manager, table.base))!;
    got(
      await changeBase(manager, table.base, { version, archived: true }),
      "changed",
    );
    expect(await describeAs(manager, table, entry.id, "X", 1)).toEqual({
      status: "archived",
    });
    expect(await duplicateBaseEntry(manager, refOf(table, entry.id))).toEqual({
      status: "archived",
    });
    expect((await readEntry(table, entry.id)).description).toBe("Bleibt");
  });

  it("ends in the trash and is back with the entry", async () => {
    const table = await newPlace();
    const entry = await add(table, "a", `Siehe ${linkTo("task")}`);
    const deleted = await remove.entry(table, entry.id);
    expect(await describeAs(editor, table, entry.id, "X", 1)).toEqual({
      status: "no_entry",
    });
    expect(
      acting(
        "manager",
        `SELECT 'sees ' || count(*) FROM app.base_entry_description WHERE entry_id = '${entry.id}';`,
      ),
    ).toContain("sees 0");
    await restore.entry(table, deleted);
    expect(await readEntry(table, entry.id)).toMatchObject({
      description: entry.description,
      descriptionRevision: 1,
    });

    await remove.entry(table, entry.id);
    admin(`UPDATE app.base_entry_with_trash SET deleted_at = now() - interval '400 days' WHERE id = '${entry.id}';
SELECT app.purge_base_entries('${table.id}', 10);`);
    expect(stored(entry.id)).toBe("");
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry_reference WHERE entry_id = '${entry.id}'`,
      ),
    ).toBe("0");
  });
});

const linkTo = (kind: "task" | "project") =>
  `[Ziel](${new URL(
    kind === "task"
      ? taskPath(ws.own, project, task)
      : projectPath(ws.own, project),
    baseUrl,
  )})`;

describe("the links of a description", () => {
  const all = { limit: 100, after: null };
  const own = (who: Actor, id: string) => listLinks(who, "base_entry", id, all);

  it("are found at both ends, and of a hidden one only the number", async () => {
    const table = await newPlace();
    const { id } = got(
      await createBaseEntry(manager, table.base, table.id, {
        values: { [table.name]: "Riesling" },
        description: `Aus ${linkTo("task")} und ${linkTo("project")}, nicht \`${linkTo("project")}\``,
      }),
      "created",
    ).entry;
    const outgoing = (kind: string, to: string, title: string) => ({
      direction: "outgoing",
      origin: "description",
      kind,
      id: to,
      title,
      shortId: kind === "task" ? expect.any(String) : null,
    });
    for (const who of [manager, actor("reader")]) {
      expect(await own(who, id)).toEqual({
        items: [
          outgoing("project", project, "Keller"),
          outgoing("task", task, "Regal bauen"),
        ],
        hidden: 0,
        next: null,
      });
      const incoming = await listLinks(who, "task", task, all);
      expect(incoming!.items).toContainEqual({
        direction: "incoming",
        origin: "description",
        kind: "base_entry",
        id,
        title: "Riesling",
        shortId: null,
      });
    }
    expect(await own(editor, id)).toEqual({ items: [], hidden: 2, next: null });
    expect(await listLinks(actor("plain"), "task", task, all)).toMatchObject({
      items: [],
      hidden: 1,
    });
    expect(
      (await getLinkOverview(manager, "task", task))!.entries,
    ).toContainEqual(
      expect.objectContaining({
        kind: "base_entry",
        id,
        table: { id: table.id, baseId: table.base },
      }),
    );

    // Whoever does not see the targets keeps what is there, and adds nothing that would tell of it.
    const text = (await readEntry(table, id)).description!;
    got(await describeAs(editor, table, id, `${text} und mehr`, 1), "changed");
    expect((await own(manager, id))!.items).toHaveLength(2);
    const other = await add(table, "b", linkTo("project"));
    expect(await own(editor, other.id)).toMatchObject({ items: [], hidden: 0 });
    expect((await own(manager, other.id))!.items).toEqual([]);

    got(await describeAs(editor, table, id, "Ohne", 2), "changed");
    expect((await own(manager, id))!.items).toEqual([]);
  });
});

describe("a mention in a description", () => {
  const mention = (n: Name) =>
    mentionDirective({ id: ids[n], name: `Konto ${n}` });
  const jobs = (entry: string, status: string) =>
    sql(
      `SELECT count(*) FROM app.job WHERE type = 'notifications.mentions' AND key = '${entry}' AND status IN (${status})`,
    );
  /** As if nobody had written for a minute. */
  async function settle(entry: string) {
    sql(
      `UPDATE app.base_entry_mention SET created_at = created_at - interval '1 minute' WHERE entry_id = '${entry}'`,
    );
    sql(
      `UPDATE app.job SET run_at = now() WHERE type = 'notifications.mentions' AND key = '${entry}' AND status = 'queued'`,
    );
    const left = await waitFor(
      async () => jobs(entry, "'queued', 'running'"),
      (count) => count === "0",
      60_000,
      100,
    );
    expect(left).toBe("0");
  }
  /** Who was told by whom, in the order of the text. */
  const told = (entry: string) =>
    sql(
      `SELECT string_agg(concat_ws(' ', account_id, actor_id), ',' ORDER BY created_at, id) FROM app.notification
        WHERE base_entry_id = '${entry}' AND event = 'mention' AND base_comment_id IS NULL`,
    ).replace(
      /[0-9a-f-]{36}/g,
      (id) => Object.entries(ids).find(([, own]) => own === id)?.[0] ?? id,
    );

  it("tells who sees the base, once the text rests, and only of new ones", async () => {
    const table = await newPlace();
    const { id } = await add(
      table,
      "a",
      `Für ${mention("reader")}, ${mention("editor")}, ${mention("plain")} und ${mention("outsider")}, \`${mention("manager")}\``,
    );
    expect(jobs(id, "'queued'")).toBe("1");
    expect(told(id)).toBe("");
    await settle(id);
    // Not the writer, and nobody without access or in code.
    expect(told(id)).toBe("reader editor");
    // Without the history it is not told who and when, unlike of a mention in a comment.
    const { items } = await listNotifications(actor("reader"), {
      limit: 100,
      after: null,
    });
    expect(items.find(({ baseEntryId }) => baseEntryId === id)).toMatchObject({
      event: "mention",
      commentId: null,
      actor: null,
      createdAt: null,
    });

    got(
      await describeAs(
        manager,
        table,
        id,
        `${mention("reader")} zuerst, dann ${mention("editor")}`,
        1,
      ),
      "changed",
    );
    await settle(id);
    expect(told(id)).toBe("reader editor");

    // Whoever added it is named, although another one wrote last.
    const twice = `${mention("reader")} und ${mention("manager")}`;
    got(await describeAs(editor, table, id, twice, 2), "changed");
    got(await describeAs(manager, table, id, `${twice}.`, 3), "changed");
    await settle(id);
    expect(told(id).split(",").sort()).toEqual([
      "manager editor",
      "reader editor",
    ]);
  });

  it("tells nobody of one that was taken back, nor of a copy", async () => {
    const table = await newPlace();
    const { id } = await add(table, "a", `Für ${mention("reader")}`);
    got(await describeAs(editor, table, id, "Für niemanden", 1), "changed");
    await settle(id);
    expect(told(id)).toBe("");

    got(await describeAs(editor, table, id, mention("reader"), 2), "changed");
    const { entry: copy } = got(
      await duplicateBaseEntry(editor, refOf(table, id)),
      "created",
    );
    await settle(copy.id);
    expect(told(copy.id)).toBe("");
    // Counted all the same, so the same one again is not new.
    got(
      await describeAs(manager, table, copy.id, `${mention("reader")}!`, 1),
      "changed",
    );
    await settle(copy.id);
    expect(told(copy.id)).toBe("");
  });

  it("waits while the entry or its table is in the trash", async () => {
    const table = await newPlace();
    const { id } = await add(table, "a", `Für ${mention("reader")}`);
    const entry = await remove.entry(table, id);
    await settle(id);
    expect(told(id)).toBe("");
    await restore.entry(table, entry);
    expect(jobs(id, "'queued'")).toBe("1");
    const deleted = await remove.table(table);
    await settle(id);
    expect(told(id)).toBe("");
    await restore.table(table, deleted);
    expect(jobs(id, "'queued'")).toBe("1");
    await settle(id);
    expect(told(id)).toBe("reader editor");
  });
});

describe("a copy of an entry", () => {
  it("stands behind it with everything but comments and what others cannot share", async () => {
    const table = await newPlace();
    const cellar = await newTable(table.base, "Fächer");
    const { base, id, name } = table;
    const day = await addField(table, { name: "Tag", type: "date" });
    const picture = await addField(table, { name: "Bild", type: "file" });
    const link = (label: string, multiple: boolean) =>
      addField(table, {
        name: label,
        type: "link",
        link: {
          kind: "entry",
          tableId: cellar.id,
          multiple: true,
          otherSide: { name: `${label} von`, multiple },
        },
      });
    const shared = await link("Fächer", true);
    const alone = await link("Nur hier", false);
    const [one, two] = [
      await addEntry(cellar, { [cellar.name]: "1" }),
      await addEntry(cellar, { [cellar.name]: "2" }),
    ];
    const [file, hidden] = [randomUUID(), randomUUID()];
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, base_id, project_id, name) VALUES
  ('${file}', '${ws.own}', '${base}', NULL, 'E.txt'), ('${hidden}', '${ws.own}', NULL, '${project}', 'H.txt');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  SELECT id, workspace_id, 1, name, 'text/plain', 0, repeat('0', 64), concat_ws('/', left(id::text, 2), substr(id::text, 3, 2), replace(id::text, '-', ''))
    FROM app.file WHERE id IN ('${file}', '${hidden}');
COMMIT;`);
    const original = await add(table, "a", `Text ${linkTo("task")}`);
    const last = await add(table, "z");
    const written = got(
      await change(table, original.id, {
        [day.id]: "2027-01-02",
        [shared.id]: [two, one],
        [alone.id]: [one],
        [picture.id]: [file],
      }),
      "changed",
    ).entry;
    admin(`INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, file_id, position) VALUES
  ('${ws.own}', '${base}', '${original.id}', '${file}', 1), ('${ws.own}', '${base}', '${original.id}', '${hidden}', 2);`);
    got(
      await addBaseComment(editor, refOf(table, original.id), "K"),
      "created",
    );

    const { entry } = got(
      await duplicateBaseEntry(editor, refOf(table, original.id)),
      "created",
    );
    expect(entry).toMatchObject({
      name: "a",
      version: 1,
      description: original.description,
      descriptionRevision: 1,
      values: {
        [name]: "a",
        [day.id]: "2027-01-02",
        [shared.id]: [two, one],
        [picture.id]: [file],
      },
    });
    expect(entry.values).not.toHaveProperty(alone.id);
    // The original keeps what it has.
    expect(await readEntry(table, original.id)).toEqual(written);
    expect(
      sql(
        `SELECT string_agg(id::text, ',' ORDER BY position, id) FROM app.base_entry WHERE table_id = '${id}'`,
      ),
    ).toBe([original.id, entry.id, last.id].join());
    const ref = refOf(table, entry.id);
    expect(
      await listEntryFiles(manager, ref, { limit: 10, after: null }),
    ).toMatchObject({ items: [{ id: file }], hidden: 0 });
    expect(
      await listBaseComments(manager, ref, {
        limit: 10,
        after: null,
        descending: false,
      }),
    ).toMatchObject({ items: [] });
  });

  it("needs no value that became required and keeps an option that is out of use", async () => {
    const table = await newPlace();
    const { base, id, name } = table;
    const entry = await add(table, "a");
    const { id: kind } = await addField(table, {
      name: "Art",
      type: "single_select",
      required: true,
    });
    const option = randomUUID();
    admin(`INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position)
  VALUES ('${option}', '${ws.own}', '${base}', '${id}', '${kind}', 'Rot', 'red', 1);`);
    const empty = await duplicateBaseEntry(editor, refOf(table, entry.id));
    expect(got(empty, "created").entry.values).toEqual({ [name]: "a" });
    got(await change(table, entry.id, { [kind]: option }), "changed");
    admin(
      `UPDATE app.base_field_option SET active = false WHERE id = '${option}';`,
    );
    const red = await duplicateBaseEntry(editor, refOf(table, entry.id));
    expect(got(red, "created").entry.values[kind]).toBe(option);
  });
});

describe("over the API", () => {
  type Body = {
    id: string;
    version: number;
    description: string;
    descriptionRevision: number;
    error: { code: string; field: string; current: object };
    data: Record<string, unknown>[];
    results: { status: number; error?: { code: string; current: object } }[];
  };
  const call = async (
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: object,
    who: Name = "editor",
  ) => {
    const response = await send(method, path, who, body);
    return { status: response.status, body: (await response.json()) as Body };
  };

  it("has the contract of the description of a task", async () => {
    const table = await newPlace();
    const path = `/bases/${table.base}/tables/${table.id}/entries`;
    const made = await call("POST", path, {
      values: { [table.name]: "a" },
      description: `Text ${linkTo("task")}`,
    });
    expect(made).toMatchObject({
      status: 201,
      body: { descriptionRevision: 1, version: 1 },
    });
    const own = `${path}/${made.body.id}`;
    expect((await call("GET", own)).body).toEqual(made.body);
    const changed = await call("PATCH", own, {
      description: "Neu",
      descriptionRevision: 1,
    });
    expect(changed).toMatchObject({
      status: 200,
      body: { description: "Neu", descriptionRevision: 2, version: 2 },
    });
    const current = { description: "Neu", descriptionRevision: 2 };
    expect(
      await call("PATCH", own, { description: "Alt", descriptionRevision: 1 }),
    ).toMatchObject({
      status: 409,
      body: {
        error: { code: "block_conflict", field: "description", current },
      },
    });
    for (const [body, field] of [
      [{ description: "X", version: 2 }, "descriptionRevision"],
      [{ description: "X", descriptionRevision: 9 }, "descriptionRevision"],
      [
        { descriptionRevision: 2, version: 2, values: {} },
        "descriptionRevision",
      ],
      [{ description: "X", descriptionRevision: 2, values: {} }, "version"],
      [
        { description: "x".repeat(100_001), descriptionRevision: 2 },
        "description",
      ],
    ] as const) {
      expect(await call("PATCH", own, body), field).toMatchObject({
        status: 400,
        body: { error: { code: "invalid_request", field } },
      });
    }

    const [listed] = (await call("GET", path)).body.data;
    expect(listed).not.toHaveProperty("description");
    expect(
      (await call("GET", `${path}?fields=id,description,descriptionRevision`))
        .body.data,
    ).toEqual([{ id: made.body.id, name: "a", ...current }]);

    const { results } = (
      await call("POST", `${path}/batch`, {
        entries: [
          { id: made.body.id, description: "Alt", descriptionRevision: 1 },
          { description: "B" },
        ],
      })
    ).body;
    expect(results).toMatchObject([
      { status: 409, error: { code: "block_conflict", current } },
      { status: 201 },
    ]);
  });

  it("copies an entry and lists what its description links to", async () => {
    const table = await newPlace();
    const path = `/bases/${table.base}/tables/${table.id}/entries`;
    const { id } = (
      await call("POST", path, { description: linkTo("task") }, "manager")
    ).body;
    const copy = await call(
      "POST",
      `${path}/${id}/duplicate`,
      undefined,
      "manager",
    );
    expect(copy).toMatchObject({
      status: 201,
      body: { descriptionRevision: 1, version: 1 },
    });
    const links = `${path}/${copy.body.id}/links`;
    expect((await call("GET", links, undefined, "manager")).body).toEqual({
      data: [
        {
          direction: "outgoing",
          origin: "description",
          kind: "task",
          id: task,
          title: "Regal bauen",
          shortId: expect.any(String),
        },
      ],
      nextCursor: null,
      hidden: 0,
    });
    expect((await call("GET", links)).body).toMatchObject({
      data: [],
      hidden: 1,
    });
    const elsewhere = await newPlace("Andere");
    expect(
      (
        await call(
          "GET",
          links
            .replace(table.id, elsewhere.id)
            .replace(table.base, elsewhere.base),
          undefined,
          "manager",
        )
      ).status,
    ).toBe(404);
    for (const [who, status] of [
      ["reader", 403],
      ["plain", 404],
      ["stranger", 404],
      ["outsider", 404],
    ] as const) {
      expect(
        (await call("POST", `${path}/${id}/duplicate`, undefined, who)).status,
        who,
      ).toBe(status);
      expect((await call("GET", links, undefined, who)).status, who).toBe(
        who === "reader" ? 200 : 404,
      );
    }
  });
});
