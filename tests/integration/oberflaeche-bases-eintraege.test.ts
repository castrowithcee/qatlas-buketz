import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callByName, callWithValues, type Fields } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The page of a table with its entries and the actions behind it, called as its scripts do.
// Everything belongs to this run and is removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // member, editor of the main base
  "reader", // member, viewer of the main base
  "plain", // member without a role in the main base
  "stranger", // account without any workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const uuids = <Key extends string>(...keys: Key[]) =>
  Object.fromEntries(keys.map((key) => [key, randomUUID()])) as Record<
    Key,
    string
  >;
/** "other" is a second base of the editor, whose name the reader does not know. */
const base = uuids("main", "other");
const table = uuids("main", "second", "other");
const field = uuids(
  "name",
  "price",
  "kind",
  "site",
  "secondName",
  "needed",
  "otherName",
);
const entry = uuids("main", "second", "other");
const option = uuids("tool", "old");
const secret = `Geheim ${run}`;

const sql = (query: string) => psql("postgres", query);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const page = (t: string = table.main, b: string = base.main, query = "") =>
  `/workspaces/${ws.own}/bases/${b}/tabellen/${t}${query}`;
const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function html(path: string, who: Name = "editor") {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}
const act = (name: string, sent: Record<string, string>, who: Name) =>
  callByName(name, page(), cookies[who], Object.entries(sent) as Fields);

const place = {
  accountId: ids.editor,
  workspaceId: ws.own,
  baseId: base.main,
  tableId: table.main,
};
/** Changes a value of the main entry unless something else is named. */
const save = (
  fieldId: string,
  value: string[],
  before: string[],
  more: Record<string, string> = {},
  who: Name = "editor",
) =>
  act(
    "saveEntryValueAction",
    {
      ...place,
      entryId: entry.main,
      fieldId,
      value: JSON.stringify({ [fieldId]: value }),
      base: JSON.stringify({ [fieldId]: before }),
      ...more,
    },
    who,
  );
const create = (
  values: Record<string, string[]>,
  more: Record<string, string> = {},
  who: Name = "editor",
) =>
  act(
    "createEntryAction",
    { ...place, values: JSON.stringify(values), ...more },
    who,
  );
type Write = {
  id?: string;
  version?: number;
  values: Record<string, string[]>;
};
/** Changes and adds many entries, as pasting does. */
const write = (
  writes: Write[],
  more: Partial<Record<"workspaceId" | "baseId" | "tableId", string>> = {},
  who: Name = "editor",
) => {
  const { workspaceId, baseId, tableId } = { ...place, ...more };
  return callWithValues("writeEntriesAction", page(), cookies[who], [
    { workspaceId, baseId, tableId },
    writes,
  ]);
};
/** Writes the description of the main entry unless something else is named. */
const describeEntry = (
  text: string,
  revision: number,
  more: Partial<Record<"workspaceId" | "baseId" | "tableId", string>> = {},
  who: Name = "editor",
  entryId = entry.main,
) => {
  const { workspaceId, baseId, tableId } = { ...place, ...more };
  return callWithValues("saveEntryDescriptionAction", page(), cookies[who], [
    { workspaceId, baseId, tableId },
    { entryId, text, revision },
  ]);
};
const readDescription = (
  more: Partial<Record<"workspaceId" | "baseId" | "tableId", string>> = {},
  who: Name = "editor",
  entryId = entry.main,
) => {
  const { workspaceId, baseId, tableId } = { ...place, ...more };
  return callWithValues("readEntryDescriptionAction", page(), cookies[who], [
    { workspaceId, baseId, tableId },
    entryId,
  ]);
};
type Target = typeof target;
const target = {
  workspaceId: ws.own,
  baseId: base.main,
  tableId: table.main,
  entryId: entry.main,
};
/** The files and comments of an entry, as its open page asks for them. */
async function partsOf(
  who: Name,
  more: Partial<Target> = {},
): Promise<{
  files: { files: { id: string }[]; hidden: number };
  comments: {
    items: {
      id: string;
      body: string;
      version: number;
      editable: boolean;
      deletable: boolean;
    }[];
  };
} | null> {
  const { workspaceId, baseId, tableId, entryId } = { ...target, ...more };
  const response = await get(
    `/workspaces/${workspaceId}/bases/${baseId}/tabellen/${tableId}/eintraege/${entryId}`,
    who,
  );
  if (response.status === 200) return response.json();
  expect(response.status, who).toBe(404);
  expect(await response.json()).toEqual({ error: "not_found" });
  return null;
}
/** Everything that a person can do to the files and comments of an entry, and its copy. */
const changesOf = (
  who: Name,
  more: Partial<Target>,
  { comment, file }: { comment: string; file: string },
) => {
  const at = { ...target, ...more };
  const ask = (name: string, ...values: unknown[]) =>
    callWithValues(name, page(), cookies[who], values);
  return [
    () =>
      act("addEntryCommentAction", { ...at, body: "Fremd", draft: "d" }, who),
    () =>
      act(
        "changeEntryCommentAction",
        { ...at, commentId: comment, body: "Fremd", base: "Hallo" },
        who,
      ),
    () =>
      act(
        "deleteEntryCommentAction",
        { ...at, commentId: comment, version: "1" },
        who,
      ),
    () => ask("attachEntryFileAction", at, file),
    () => ask("duplicateEntryAction", at),
  ];
};
/** What hangs on the entries of both bases, to show that a refusal changed nothing. */
const attached = () =>
  sql(`SELECT concat_ws('|',
  (SELECT string_agg(c::text, ';' ORDER BY id) FROM app.base_comment c WHERE base_id IN ('${base.main}', '${base.other}')),
  (SELECT string_agg(concat(entry_id, file_id), ';' ORDER BY entry_id, file_id) FROM app.base_entry_file WHERE entry_id IN ('${entry.main}', '${entry.second}', '${entry.other}')))`);
const versionOf = (id: string) =>
  Number(sql(`SELECT version FROM app.base_entry WHERE id = '${id}'`));
const doc = (id: string = entry.main) =>
  JSON.parse(
    sql(`SELECT doc FROM app.base_entry WHERE id = '${id}'`),
  ) as Record<string, unknown>;
/** Every entry of both bases, to show that a refusal changed nothing. */
const everything = () =>
  sql(
    `SELECT string_agg(e::text, ';' ORDER BY id) FROM app.base_entry e WHERE base_id IN ('${base.main}', '${base.other}')`,
  );

beforeAll(() => {
  const key = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", key).update(token).digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const tableOf = (id: string, inBase: string, name: string, at: number) =>
    `('${id}', '${ws.own}', '${inBase}', '${name}', ${at})`;
  const fieldOf = (
    id: string,
    [inBase, inTable]: [string, string],
    name: string,
    type: string,
    at: number,
    more = "NULL, NULL, false",
  ) =>
    `('${id}', '${ws.own}', '${inBase}', '${inTable}', '${name}', '${type}', ${at}, ${more})`;
  const main: [string, string] = [base.main, table.main];
  const second: [string, string] = [base.main, table.second];
  const other: [string, string] = [base.other, table.other];
  const entryOf = (id: string, [inBase, inTable]: string[], doc: object) =>
    `('${id}', '${ws.own}', '${inBase}', '${inTable}', '${JSON.stringify(doc)}', 1)`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-entries-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Einträge 1 ${run}'), ('${ws.other}', 'Einträge 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "editor", "member"),
    member(ws.own, "reader", "member"),
    member(ws.own, "plain", "member"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.base (id, workspace_id, name) VALUES
  ('${base.main}', '${ws.own}', 'Lager'), ('${base.other}', '${ws.own}', '${secret}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base.main}', '${ws.own}', 'base', '${ids.editor}', ${role("project_editor")}),
  ('${base.main}', '${ws.own}', 'base', '${ids.reader}', ${role("project_viewer")}),
  ('${base.other}', '${ws.own}', 'base', '${ids.editor}', ${role("project_editor")});
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES
  ${[
    tableOf(table.main, base.main, "Geräte", 1),
    tableOf(table.second, base.main, "Räume", 2),
    tableOf(table.other, base.other, "Fremde", 1),
  ].join(",")};
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format, currency, required) VALUES
  ${[
    fieldOf(field.name, main, "Name", "text", 1),
    fieldOf(
      field.price,
      main,
      "Preis",
      "number",
      2,
      "'currency', 'EUR', false",
    ),
    fieldOf(field.kind, main, "Art", "single_select", 3),
    fieldOf(field.site, main, "Seite", "url", 4),
    fieldOf(field.secondName, second, "Name", "text", 1),
    fieldOf(field.needed, second, "Etage", "number", 2, "'plain', NULL, true"),
    fieldOf(field.otherName, other, "Name", "text", 1),
  ].join(",")};
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position, active) VALUES
  ('${option.tool}', '${ws.own}', '${base.main}', '${table.main}', '${field.kind}', 'Werkzeug', 'blue', 1, true),
  ('${option.old}', '${ws.own}', '${base.main}', '${table.main}', '${field.kind}', 'Altes', 'gray', 2, false);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ${[
    entryOf(entry.main, main, {
      [field.name]: `Bohrer ${run}`,
      [field.price]: 12.5,
      [field.kind]: option.old,
    }),
    entryOf(entry.second, second, { [field.secondName]: "Halle" }),
    entryOf(entry.other, other, { [field.otherName]: secret }),
  ].join(",")};`);
});

afterAll(() => {
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`);
});

describe("the entries of a table", () => {
  it("are shown with their formats, to a reader without anything to change them", async () => {
    for (const who of ["editor", "reader"] as const) {
      const seen = await html(page(), who);
      for (const text of [`Bohrer ${run}`, "12,50\u00a0€", "Altes"]) {
        expect(seen, who).toContain(text);
      }
      expect(seen.includes('data-tip="Preis ändern"'), who).toBe(
        who === "editor",
      );
    }
  });

  it("change value by value, based on the value that was seen", async () => {
    const saved = await save(field.price, ["7"], ["12.5"]);
    expect(saved).toContain('"status":"saved"');
    // Another value of the same entry, seen before that.
    expect(await save(field.kind, [option.tool], [option.old])).toContain(
      '"status":"saved"',
    );
    expect(await save(field.site, ["https://a.example"], [])).toContain(
      '"status":"saved"',
    );
    expect(doc()).toEqual({
      [field.name]: `Bohrer ${run}`,
      [field.price]: 7,
      [field.kind]: option.tool,
      [field.site]: "https://a.example",
    });
    // The same value, seen before.
    const conflict = await save(field.price, ["9"], ["12.5"]);
    expect(conflict).toContain("wurde inzwischen geändert");
    expect(conflict).toContain(`"current":{"${field.price}":["7"]}`);
    expect(await save(field.site, [], ["https://a.example"])).toContain(
      '"status":"saved"',
    );
    for (const [id, value, message] of [
      [field.kind, [option.old], "Diese Option gibt es nicht mehr"],
      [field.site, ["javascript:alert(1)"], "Eine Adresse beginnt mit"],
      [field.price, ["viel"], "Das ist keine Zahl"],
    ] as const) {
      const before = { [field.kind]: [option.tool], [field.price]: ["7"] };
      expect(await save(id, [...value], before[id] ?? [])).toContain(message);
    }
    expect(doc()).toMatchObject({
      [field.price]: 7,
      [field.kind]: option.tool,
    });
    expect(doc()).not.toHaveProperty(field.site);
  });

  it("are created behind the others, with what the fields demand", async () => {
    const created = await create({ [field.name]: ["Neu"] });
    expect(created).toContain('"status":"created"');
    expect(
      sql(
        `SELECT string_agg(doc ->> '${field.name}', ',' ORDER BY position, id) FROM app.base_entry WHERE table_id = '${table.main}'`,
      ),
    ).toBe(`Bohrer ${run},Neu`);
    const second = { tableId: table.second };
    const refused = await create({ [field.secondName]: ["Keller"] }, second);
    expect(refused).toContain("„Etage“: Dieses Feld ist Pflicht");
    expect(refused).toContain(`"fieldId":"${field.needed}"`);
    expect(
      await create(
        { [field.secondName]: ["Keller"], [field.needed]: ["0"] },
        second,
      ),
    ).toContain('"status":"created"');
    expect(
      sql(
        `SELECT doc ->> '${field.needed}' FROM app.base_entry WHERE table_id = '${table.second}' AND doc ->> '${field.secondName}' = 'Keller'`,
      ),
    ).toBe("0");
  });

  it("change and are added together, each value that can be", async () => {
    const many = [randomUUID(), randomUUID()] as const;
    admin(`INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ${many.map((id, n) => `('${id}', '${ws.own}', '${base.main}', '${table.main}', '{"${field.name}": "Viele ${n}", "${field.price}": ${n}}', ${50 + n})`).join(",")};`);
    const written = await write([
      {
        id: many[0],
        version: 1,
        values: {
          [field.name]: ["Erste"],
          [field.price]: ["viel"],
          [field.kind]: [option.old],
        },
      },
      { id: many[1], version: 1, values: { [field.price]: [] } },
      { id: randomUUID(), version: 1, values: { [field.price]: ["1"] } },
      {
        values: {
          [field.name]: ["Dazu"],
          [field.price]: ["3.5"],
          [field.site]: ["ftp://a"],
        },
      },
    ]);
    expect(written).toContain('"status":"written"');
    for (const reason of [
      "Das ist keine Zahl.",
      "Diese Option gibt es nicht mehr",
      "Diesen Eintrag gibt es hier nicht mehr.",
      "Eine Adresse beginnt mit",
    ]) {
      expect(written).toContain(reason);
    }
    // The valid values of the first one are not lost with the others.
    expect(doc(many[0])).toEqual({ [field.name]: "Erste", [field.price]: 0 });
    expect(doc(many[1])).toEqual({ [field.name]: "Viele 1" });
    const added = sql(
      `SELECT id FROM app.base_entry WHERE table_id = '${table.main}' AND doc ->> '${field.name}' = 'Dazu'`,
    );
    expect(doc(added)).toEqual({ [field.name]: "Dazu", [field.price]: 3.5 });

    // Seen before somebody changed the same value, another value is no conflict.
    const late = await write([
      { id: many[0], version: 1, values: { [field.name]: ["Zu spät"] } },
      { id: many[1], version: 1, values: { [field.name]: ["Zweite"] } },
    ]);
    expect(late).toContain("inzwischen etwas anderes gespeichert");
    expect(doc(many[0])[field.name]).toBe("Erste");
    expect(doc(many[1])[field.name]).toBe("Zweite");

    // A new entry without what is demanded is not added.
    const second = { tableId: table.second };
    const lacking = await write(
      [{ values: { [field.secondName]: ["Ohne Etage"] } }],
      second,
    );
    expect(lacking).toContain("„Etage“ ist Pflicht");
    const before = everything();
    const tooMany = Array.from({ length: 1001 }, () => ({
      values: { [field.name]: ["Zu viel"] },
    }));
    expect(await write(tooMany)).toContain("höchstens 1.000 Einträge");
    expect(everything()).toBe(before);
    admin(
      `DELETE FROM app.base_entry WHERE id IN ('${many.join("','")}', '${added}');`,
    );
  });

  it("have a description, based on the revision that was seen", async () => {
    expect(await describeEntry("Nur **eins**", 0)).toContain(
      '"status":"saved"',
    );
    const conflict = await describeEntry("Anders", 0);
    expect(conflict).toContain('"status":"refused"');
    expect(conflict).toContain("inzwischen geändert");
    expect(conflict).toContain("Nur **eins**");
    expect(await describeEntry("x".repeat(100_001), 1)).toContain(
      '"status":"refused"',
    );
    expect(await describeEntry("Nur **zwei**", 1)).toContain(
      '"status":"saved"',
    );
    for (const who of ["editor", "reader"] as const) {
      expect(await readDescription({}, who), who).toContain("zwei");
      const seen = await html(
        page(table.main, base.main, `?eintrag=${entry.main}`),
        who,
      );
      expect(seen, who).toContain("<strong>zwei</strong>");
      expect(seen, who).toContain('data-open-as="whole"');
    }
    const unknown = await html(
      page(table.main, base.main, `?eintrag=${entry.other}`),
      // The navigation of the editor names the other base.
      "reader",
    );
    expect(unknown).toContain("Diesen Eintrag gibt es hier nicht");
    expect(unknown).not.toContain(secret);
  });

  it("have comments and files, each with what the reader may do", async () => {
    const files = [randomUUID(), randomUUID()] as const;
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, base_id, name) VALUES
  ('${files[0]}', '${ws.own}', '${base.main}', 'sichtbar-${run}'), ('${files[1]}', '${ws.own}', '${base.other}', '${secret}');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state)
  SELECT id, workspace_id, 1, name, 'text/plain', 0, repeat('0', 64), substr(k, 1, 2) || '/' || substr(k, 3, 2) || '/' || k, 'unscanned'
    FROM (SELECT f.*, md5(f.id::text) AS k FROM app.file f WHERE f.id IN ('${files.join("','")}')) f;
COMMIT;`);
    for (const file of files) {
      expect(
        await callWithValues("attachEntryFileAction", page(), cookies.editor, [
          target,
          file,
        ]),
      ).toContain('"status":"done"');
    }
    const written = { ...target, body: "Hallo", draft: `d-${run}` };
    for (let n = 0; n < 2; n++) {
      // Sent again after an answer that got lost.
      expect(await act("addEntryCommentAction", written, "editor")).toContain(
        '"status":"saved"',
      );
    }
    const mine = (await partsOf("editor"))!;
    expect(mine.files.files.map(({ id }) => id)).toEqual([...files]);
    expect(mine.comments.items).toMatchObject([
      { body: "Hallo", editable: true, deletable: true },
    ]);
    const seen = (await partsOf("reader"))!;
    expect(seen.files.files.map(({ id }) => id)).toEqual([files[0]]);
    expect(seen.files.hidden).toBe(1);
    expect(seen.comments.items).toMatchObject([
      { body: "Hallo", editable: false, deletable: false },
    ]);
    expect(JSON.stringify(seen)).not.toContain(secret);
    expect(
      await act(
        "detachEntryFileAction",
        { ...target, attachmentId: files[1] },
        "editor",
      ),
    ).toContain('"status":"done"');
    expect((await partsOf("reader"))!.files.hidden).toBe(0);

    const copied = await callWithValues(
      "duplicateEntryAction",
      page(),
      cookies.editor,
      [target],
    );
    expect(copied).toContain('"status":"created"');
    const copy = sql(
      `SELECT id FROM app.base_entry WHERE table_id = '${table.main}' AND id <> '${entry.main}' AND doc = (SELECT doc FROM app.base_entry WHERE id = '${entry.main}')`,
    );
    expect(await partsOf("editor", { entryId: copy })).toMatchObject({
      files: { files: [{ id: files[0] }] },
      comments: { items: [] },
    });
    admin(`DELETE FROM app.base_entry WHERE id = '${copy}';`);
  });

  it("begin with the first ones, whatever the address says", async () => {
    admin(`INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position)
  SELECT '${ws.own}', '${base.main}', '${table.second}', jsonb_build_object('${field.secondName}', 'Raum ' || n || '.'), 10 + n
    FROM generate_series(1, 60) n;`);
    for (const query of ["", "?seiten=2", "?seiten=x"]) {
      const seen = await html(page(table.second, base.main, query));
      expect(seen).toContain("Raum 10.");
      expect(seen).not.toContain("Raum 60.");
      // Two of them were there before.
      expect(seen).toContain("62 Einträge");
    }
  });
});

describe("access to entries", () => {
  const REFUSED =
    /Dafür fehlt dir die Berechtigung|gibt es hier nicht mehr|lässt sich hier nicht ändern/;

  it("writes nothing for anybody without the right to edit", async () => {
    const before = everything();
    for (const who of ["reader", "plain", "stranger", "outsider"] as const) {
      const name = [`Bohrer ${run}`];
      for (const answer of [
        await save(field.name, ["Fremd"], name, {}, who),
        // Nor does the answer tell whether the value was guessed.
        await save(field.name, name, ["Geraten"], {}, who),
        await create({ [field.name]: ["Fremd"] }, {}, who),
        await describeEntry("Fremd", 2, {}, who),
        await write(
          [
            {
              id: entry.main,
              version: versionOf(entry.main),
              values: { [field.name]: ["Fremd"] },
            },
            { values: { [field.name]: ["Fremd"] } },
          ],
          {},
          who,
        ),
      ]) {
        expect(answer, who).not.toContain('"status":"written"');
        expect(answer, who).toMatch(REFUSED);
        if (who !== "reader") expect(answer, who).not.toContain("Preis");
      }
    }
    expect(everything()).toBe(before);
  });

  it("takes no id from another table, base or workspace", async () => {
    const before = everything();
    const { price, name } = field;
    const other = { baseId: base.other, tableId: table.other };
    for (const answer of [
      // An entry of another table and base.
      await save(name, ["Fremd"], [], { entryId: entry.second }),
      await save(name, ["Fremd"], [], { entryId: entry.other }),
      await save(name, ["Fremd"], [], { entryId: randomUUID() }),
      // A field of another table and base.
      await save(field.needed, ["1"], []),
      await save(field.otherName, ["Fremd"], [secret]),
      await save("x", ["Fremd"], []),
      // A table of another base, a base under another workspace.
      await save(price, ["1"], ["7"], { tableId: table.other }),
      await save(price, ["1"], ["7"], { ...other }),
      await save(price, ["1"], ["7"], { workspaceId: ws.other }),
      await create({ [name]: ["Fremd"] }, { tableId: table.other }),
      await create({ [name]: ["Fremd"] }, { workspaceId: ws.other }),
      await create({ [name]: ["Neu"], [field.otherName]: ["Fremd"] }),
      ...(await Promise.all(
        [
          { tableId: table.other },
          { baseId: base.other },
          { workspaceId: ws.other },
          { tableId: "x" },
        ].map((at) =>
          write(
            [{ id: entry.main, version: 1, values: { [name]: ["Fremd"] } }],
            at,
          ),
        ),
      )),
      // Entries and a field of other tables and bases, alone in what is written.
      await write([
        { id: entry.second, version: 1, values: { [name]: ["Fremd"] } },
        { id: entry.other, version: 1, values: { [name]: ["Fremd"] } },
        { values: { [field.otherName]: ["Fremd"] } },
      ]),
    ]) {
      expect(answer).toMatch(REFUSED);
      expect(answer).not.toContain(secret);
    }
    expect(everything()).toBe(before);
  });

  it("gives and takes a description only where the entry is, and to who sees it", async () => {
    const descriptions = () =>
      sql(
        `SELECT string_agg(d::text, ';' ORDER BY entry_id) FROM app.base_entry_description d WHERE entry_id IN ('${entry.main}', '${entry.second}', '${entry.other}')`,
      );
    const before = descriptions();
    for (const who of ["plain", "stranger", "outsider"] as const) {
      const seen = await readDescription({}, who);
      expect(seen, who).not.toContain("zwei");
      expect(seen, who).not.toContain('"revision"');
    }
    for (const [more, id] of [
      [{}, entry.second],
      [{}, entry.other],
      [{}, randomUUID()],
      [{ tableId: table.other }, entry.main],
      [{ workspaceId: ws.other }, entry.main],
      [{ baseId: base.other, tableId: table.other }, entry.main],
    ] as const) {
      expect(await describeEntry("Fremd", 0, more, "editor", id)).toMatch(
        REFUSED,
      );
      expect(await readDescription(more, "editor", id)).not.toContain(
        '"revision"',
      );
    }
    expect(descriptions()).toBe(before);
  });

  it("gives and takes comments, files and a copy only where the entry is, and to who may", async () => {
    const [comment] = (await partsOf("editor"))!.comments.items;
    const file = sql(
      `SELECT file_id FROM app.base_entry_file WHERE entry_id = '${entry.main}'`,
    );
    const held = { comment: comment!.id, file };
    const before = [attached(), everything()];
    for (const who of ["reader", "plain", "stranger", "outsider"] as const) {
      for (const change of changesOf(who, {}, held)) {
        const answer = await change();
        expect(answer, who).toMatch(REFUSED);
        expect(answer, who).not.toContain("Hallo");
      }
      await act(
        "detachEntryFileAction",
        { ...target, attachmentId: file },
        who,
      );
      if (who !== "reader") expect(await partsOf(who), who).toBeNull();
    }
    for (const more of [
      { entryId: entry.second },
      { entryId: entry.other },
      { entryId: randomUUID() },
      { entryId: "x" },
      { tableId: table.other },
      { workspaceId: ws.other },
      { baseId: base.other, tableId: table.other },
    ]) {
      expect(await partsOf("editor", more)).toBeNull();
      for (const change of changesOf("editor", more, held)) {
        const answer = await change();
        expect(answer, JSON.stringify(more)).toMatch(REFUSED);
        expect(answer).not.toContain(secret);
      }
      const older = await callWithValues(
        "olderEntryCommentsAction",
        page(),
        cookies.editor,
        [{ ...target, ...more }, comment!.id],
      );
      expect(older).not.toContain('"items"');
    }
    expect([attached(), everything()]).toEqual(before);
  });

  it("shows the page to nobody without a role, and none of an archived base to change", async () => {
    for (const who of ["plain", "stranger", "outsider"] as const) {
      const response = await get(page(), who);
      expect(response.status, who).toBe(404);
      expect(await response.text()).not.toContain(`Bohrer ${run}`);
    }
    const foreign = await get(page(table.other, base.other), "reader");
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).not.toContain(secret);
    expect((await get(page(table.other), "editor")).status).toBe(404);

    admin(`UPDATE app.base SET archived_at = now() WHERE id = '${base.main}';`);
    const seen = await html(page());
    expect(seen).toContain(`Bohrer ${run}`);
    expect(seen).not.toContain('data-tip="Preis ändern"');
    const before = everything();
    expect(await save(field.price, ["1"], ["7"])).toContain(
      "Die Base ist archiviert",
    );
    expect(await create({ [field.name]: ["Neu"] })).toContain(
      "Die Base ist archiviert",
    );
    expect(
      await write([
        {
          id: entry.main,
          version: versionOf(entry.main),
          values: { [field.name]: ["Neu"] },
        },
        { values: { [field.name]: ["Neu"] } },
      ]),
    ).toContain("Die Base ist archiviert");
    const { comments } = (await partsOf("editor"))!;
    expect(comments.items).toMatchObject([
      { body: "Hallo", editable: false, deletable: false },
    ]);
    const hanging = attached();
    const file = sql(
      `SELECT file_id FROM app.base_entry_file WHERE entry_id = '${entry.main}'`,
    );
    const held = { comment: comments.items[0]!.id, file };
    for (const change of changesOf("editor", {}, held)) {
      expect(await change()).toContain("Die Base ist archiviert");
    }
    expect(attached()).toBe(hanging);
    expect(everything()).toBe(before);
  });
});
