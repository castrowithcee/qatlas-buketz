import { createHmac, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import { buffer } from "node:stream/consumers";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { z } from "zod";
import { baseExportSchema } from "@/lib/import/bases/format";
import {
  admin,
  COMMENTS,
  file,
  HOOK,
  id,
  ids,
  LARGE_ENTRIES,
  MANY,
  place,
  SECRET,
  setUp,
  sql,
  tearDown,
  tokens,
  workflow,
  ws,
  type Who,
} from "./export-bases-daten";
import { baseUrl, compose, filesScanned, waitFor } from "./stack";
import { unpacked } from "./unpacked";

// The export of a base through the API: what is in it for whom, and what happens while it is downloaded. The base is
// made in export-bases-daten.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");
const BOM = "\ufeff";

type Exported = z.output<typeof baseExportSchema>;
type Archive = {
  document: Exported;
  entries: Map<string, Buffer>;
  /** Of everything in the archive, for what must not be there. */
  text: string;
};
/** A file of the base that no entry names, in a folder in a folder. */
let loose = "";
const folder = { outer: "", inner: "" };
/** The manager in person, everybody else has a token. */
let cookie = "";
const headersOf = (who: Who | "session"): Record<string, string> =>
  who === "session"
    ? { Cookie: cookie }
    : { Authorization: `Bearer ${tokens[who].token}` };
const path = (base: string) => `/api/v1/bases/${base}/export/archive`;
const send = (base: string, who: Who | "session", method = "GET") =>
  fetch(new URL(path(base), baseUrl), { method, headers: headersOf(who) });
async function call<T>(
  who: Who,
  method: "GET" | "POST",
  url: string,
  status: number,
  body?: string | Uint8Array<ArrayBuffer>,
  headers: Record<string, string> = {},
): Promise<T> {
  const response = await fetch(new URL(`/api/v1/${url}`, baseUrl), {
    method,
    headers: {
      ...headersOf(who),
      ...(method === "POST" && { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body,
  });
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(status);
  return answer;
}

async function exported(who: Who | "session"): Promise<Archive> {
  const response = await send(place.base, who);
  const content = Buffer.from(await response.arrayBuffer());
  expect(response.status, content.toString("utf8", 0, 500)).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/zip");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-disposition")).toContain(
    "Halle%201-Export.zip",
  );
  const entries = await unpacked(content);
  const document = JSON.parse(entries.get("base.json")!.toString());
  // Nothing in it that the schema does not describe.
  expect(baseExportSchema.parse(document)).toEqual(document);
  // Without the head of the column that counts what is hidden, which reads like the names of what must not be there.
  const text = [...entries]
    .flat()
    .join("\n")
    .replaceAll('"Verborgene Werte"', "");
  return { document, entries, text };
}

beforeAll(async () => {
  await setUp(async (name, at, content) => {
    const made = await call<{ id: string }>(
      "manager",
      "POST",
      `${at}/files?name=${encodeURIComponent(name)}`,
      201,
      content,
    );
    await filesScanned(ws.own);
    return made.id;
  }, EICAR);
  const newFolder = async (name: string, parentId: string | null) =>
    (
      await call<{ id: string }>(
        ...(["manager", "POST", `bases/${place.base}/file-folders`] as const),
        201,
        JSON.stringify({ name, parentId }),
        { "Content-Type": "application/json" },
      )
    ).id;
  folder.outer = await newFolder("Ablage", null);
  folder.inner = await newFolder("Belege", folder.outer);
  loose = (
    await call<{ id: string }>(
      ...(["manager", "POST"] as const),
      `bases/${place.base}/files?name=lose.txt&folder=${folder.inner}`,
      201,
      "Lose",
    )
  ).id;
  await filesScanned(ws.own);
  const secret = compose([
    ...["exec", "-T", "app", "printenv", "BETTER_AUTH_SECRET"],
  ]).trim();
  const session = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  cookie = `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
  admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.manager}');`);
});
afterAll(tearDown);
beforeEach(() => {
  sql(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (${[...Object.values(tokens).map((token) => token.id), ids.manager].map((one) => `'${one}'`).join(",")})`);
});

const tableOf = ({ document }: Archive, table: string) =>
  document.tables.find((one) => one.id === table)!;
const fieldOf = (archive: Archive, field: string) =>
  tableOf(archive, id.devices).fields.find((one) => one.id === field)!;
const drillOf = (archive: Archive) =>
  tableOf(archive, id.devices).entries.find(({ id: one }) => one === id.drill)!;
const viewsOf = (archive: Archive) => tableOf(archive, id.devices).views!;
const DEVICES = "tables/Geräte- alle.csv";

describe("for whoever manages the base", () => {
  let own: Archive;
  beforeAll(async () => {
    own = await exported("session");
  });

  it("has as many of every kind as there are in the base", () => {
    const { document } = own;
    expect(document).toMatchObject({
      format: "qatlas-one-base",
      formatVersion: 1,
      exportedBy: { id: ids.manager, name: "Konto manager" },
      source: `qatlas-one:${place.base}`,
      base: { id: place.base, name: "Geräte/Halle 1", archived: false },
      notIncluded: { trash: { tables: 1, fields: 1, entries: 1, apps: 0 } },
    });
    const count = (table: string, where = "true") =>
      Number(
        sql(
          `SELECT count(*) FROM app.${table} x WHERE x.base_id = '${place.base}' AND ${where}`,
        ),
      );
    const { tables } = document;
    const sum = (of: (table: (typeof tables)[number]) => number) =>
      tables.reduce((total, table) => total + of(table), 0);
    expect(tables).toHaveLength(count("base_table"));
    expect(sum(({ fields }) => fields.length)).toBe(count("base_field"));
    expect(sum(({ entries }) => entries.length)).toBe(count("base_entry"));
    expect(tableOf(own, id.rooms).entries).toHaveLength(MANY + 1);
    expect(sum(({ comments }) => comments!.length)).toBe(count("base_comment"));
    expect(tableOf(own, id.rooms).comments).toHaveLength(COMMENTS);
    expect(sum(({ views }) => views!.length)).toBe(
      count("base_view", `(x.shared OR x.created_by = '${ids.manager}')`),
    );
    expect(document.automations).toHaveLength(2);
    expect(document.workflows).toHaveLength(3);
    expect(document.webhooks).toHaveLength(1);
    expect(document.apps).toHaveLength(2);
    // Every entry once and in the order of the table, over the borders of the pages.
    const order = tableOf(own, id.rooms).entries.map((entry) => entry.id);
    expect(order.join(",")).toBe(
      sql(
        `SELECT string_agg(id::text, ',' ORDER BY position, id) FROM app.base_entry WHERE table_id = '${id.rooms}'`,
      ),
    );
    expect(new Set(order).size).toBe(order.length);
    expect(
      Object.values(document.persons)
        .map((one) => one.id)
        .sort(),
    ).toEqual([ids.manager, ids.colleague].sort());
  });

  it("has the fields with what they are made of", () => {
    expect(fieldOf(own, id.state)).toMatchObject({
      type: "single_select",
      options: [
        { id: id.new, name: "Neu", color: "blue", active: true },
        { id: id.old, name: "Alt|Gebraucht" },
      ],
    });
    expect(fieldOf(own, id.amount)).toMatchObject({
      type: "number",
      defaultValue: 1,
    });
    expect(fieldOf(own, id.room).link).toMatchObject({
      ...{ kind: "entry", multiple: false, table: id.rooms },
    });
    expect(fieldOf(own, id.store).link).toMatchObject({
      table: null,
      outside: { base: { id: place.store, name: `${SECRET}es Lager` } },
    });
    expect(fieldOf(own, id.sizes).lookup).toEqual({
      ...{ link: id.room, aggregation: "sum", field: id.size },
    });
    expect(fieldOf(own, id.total)).toMatchObject({
      ...{ type: "number", sourceType: "formula" },
      format: { kind: "currency", currency: "EUR" },
      formula: `{#${id.price}} * {#${id.amount}}`,
    });
    expect(fieldOf(own, id.live)).toMatchObject({
      ...{ type: "date", sourceType: "formula" },
    });
    expect(fieldOf(own, id.button)).toMatchObject({
      ...{ type: "button", label: "Los" },
    });
  });

  it("has an entry with all that belongs to it", () => {
    const { values, ...drill } = drillOf(own);
    expect(values).toMatchObject({
      ...{ [id.name]: "=HYPERLINK(1)", [id.room]: [id.cellar] },
      ...{ [id.sizes]: 12.5, [id.price]: -1234.5, [id.amount]: 2 },
      ...{ [id.total]: -2469, [id.due]: "2026-03-04", [id.done]: true },
      ...{ [id.state]: id.old, [id.tags]: [id.red, id.blue] },
      ...{ [id.who]: ids.colleague, [id.made]: ids.manager },
      ...{ [id.note]: 'Zeile 1\n"Zeile 2"; 3' },
      [id.live]: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      [id.store]: [{ id: id.shelf, name: `${SECRET}es Regal` }],
      [id.stored]: [`${SECRET}er Wert`],
      [id.tasks]: [
        { id: id.openTask, name: "Prüfen" },
        { id: id.secretTask, name: `${SECRET}e Aufgabe` },
      ],
      [id.told]: `=HYPERLINK(1) mit Prüfen, ${SECRET}e Aufgabe`,
      [id.files]: [file.photo, file.secret],
    });
    expect(values).not.toHaveProperty(id.button);
    expect(drill).toMatchObject({
      description: expect.stringContaining(id.secretTask),
      attachments: {
        files: [file.manual, file.secret, file.blocked],
        ...{ hidden: 0, unavailable: 0 },
      },
      createdBy: ids.manager,
      updatedAt: expect.any(String),
    });
    expect(drill).not.toHaveProperty("hidden");
    // Empty is told as such, and differs from no and 0.
    const saw = tableOf(own, id.devices).entries.find(
      (entry) => entry.id === id.saw,
    )!;
    expect(saw.values).toMatchObject({
      ...{ [id.price]: null, [id.done]: null, [id.amount]: 1, [id.room]: [] },
    });
    expect(tableOf(own, id.devices).comments).toMatchObject([
      {
        ...{ id: id.comment, entry: id.drill, deletedAt: null },
        author: { type: "account", account: { id: ids.manager } },
        body: expect.stringContaining(id.secretTask),
      },
      { id: id.goneComment, body: null, deletedAt: expect.any(String) },
    ]);
  });

  it("has views, rules, webhooks and apps, but no secret", () => {
    const { document, text } = own;
    expect(viewsOf(own)).toMatchObject([
      {
        ...{ id: id.sharedView, shared: true, presentation: "gallery" },
        options: {
          filter: {
            match: "any",
            conditions: [
              { values: [id.secretTask] },
              { values: [id.openTask] },
              { values: [ids.colleague] },
            ],
          },
        },
      },
      { id: id.ownView, shared: false, own: true },
    ]);
    expect(document.automations).toMatchObject([
      { id: id.rule, action: { type: "notify", accountId: ids.colleague } },
      { id: id.secretRule, action: { projectId: place.hidden } },
    ]);
    expect(document.workflows).toMatchObject([
      {
        ...{ id: id.rule, name: "", active: true, draft: null },
        published: { steps: [{ type: "entry.created" }, {}] },
      },
      { id: id.secretRule },
      {
        ...{ id: id.workflow, name: "Ausgabe prüfen", active: false },
        ...{ published: null, draft: workflow(place.hidden) },
        account: { id: ids.manager },
      },
    ]);
    expect(document.webhooks).toEqual([
      expect.objectContaining({ id: id.webhook, origin: new URL(HOOK).origin }),
    ]);
    expect(text).not.toContain("geheim");
    expect(text).not.toContain("verschlüsselt");
    expect(document.apps).toMatchObject([
      {
        ...{ id: id.app, publishedAt: expect.any(String) },
        published: { views: { [id.sharedView]: { tableId: id.devices } } },
        versions: [{ number: 1 }],
      },
      { id: id.draftApp, publishedAt: null, published: null, versions: [] },
    ]);
    const [app] = document.apps!;
    expect(JSON.stringify(app!.published)).toContain("Fassung 1");
    expect(JSON.stringify(app!.versions)).toContain("Fassung 1");
    expect(JSON.stringify(app!.draft)).toContain("Nur ein Entwurf");
  });

  it("has nothing from the trash", () => {
    for (const gone of [
      ...[id.goneEntry, id.goneField, id.goneTable, id.colleagueView],
      ...["Gelöscht", "Zurückgenommen", "@qatlas-one.test"],
    ]) {
      expect(own.text, gone).not.toContain(gone);
    }
  });

  it("has all files of the base and their folders", () => {
    const { folders, files } = own.document;
    const ofBase = files.filter((one) => one.folderId !== undefined);
    expect(ofBase).toHaveLength(
      Number(
        sql(`SELECT count(*) FROM app.file WHERE base_id = '${place.base}'`),
      ),
    );
    expect(ofBase.find((one) => one.id === loose)!.folderId).toBe(folder.inner);
    // Of another base, named by an entry.
    expect(files.find((one) => one.id === file.secret)).not.toHaveProperty(
      "folderId",
    );
    expect(folders).toHaveLength(2);
    expect(folders).toEqual(
      expect.arrayContaining([
        { id: folder.outer, name: "Ablage", parentId: null },
        { id: folder.inner, name: "Belege", parentId: folder.outer },
      ]),
    );
  });

  it("has the contents of the files, and tells which are missing", () => {
    const { document, entries } = own;
    for (const [one, content] of [
      [file.manual, "Anleitung"],
      [file.photo, "Bild"],
      [file.secret, `${SECRET}er Inhalt`],
      [loose, "Lose"],
    ] as const) {
      const { path } = document.files.find((found) => found.id === one)!;
      expect(entries.get(path!)!.toString()).toBe(content);
    }
    expect([...entries.keys()].filter((n) => n.startsWith("files/"))).toEqual(
      document.files.flatMap(({ id: one, path }) =>
        one === file.blocked ? [] : path!,
      ),
    );
    expect(JSON.parse(entries.get("missing.json")!.toString())).toEqual({
      files: [{ id: file.blocked, version: 1, reason: "blocked" }],
    });
  });

  it("has a CSV per table that no spreadsheet takes for formulas", () => {
    const { entries } = own;
    expect([...entries.keys()].filter((n) => n.startsWith("tables/"))).toEqual([
      "tables/Räume.csv",
      DEVICES,
    ]);
    const rooms = entries.get("tables/Räume.csv")!.toString();
    expect(
      rooms.startsWith(`${BOM}"ID (Qatlas One CSV 1)";"Name";"Fläche"`),
    ).toBe(true);
    expect(rooms.trimEnd().split("\r\n")).toHaveLength(MANY + 2);
    const devices = entries.get(DEVICES)!.toString();
    for (const cell of [
      ...[`"'=HYPERLINK(1)"`, `"'-1234,5"`, `"12,5"`, `"ja"`, `"Rot|Blau"`],
      ...[`"Konto colleague"`, `"Alt|Gebraucht"`, `"Keller"`],
      `"Zeile 1\n""Zeile 2""; 3"`,
    ]) {
      expect(devices).toContain(cell);
    }
    expect(devices).not.toMatch(/(^|;)"[=+@-]/m);
  });

  it("is read again by the import of a base, which tells what it leaves out", async () => {
    type Import = { id: string; version: number };
    const made = await call<Import>(
      ...(["manager", "POST", `bases/${place.store}/imports`, 201] as const),
      JSON.stringify({ format: "qatlas-one-base" }),
      { "Content-Type": "application/json" },
    );
    const at = `base-imports/${made.id}`;
    const content = new Uint8Array(own.entries.get("base.json")!);
    await call("manager", "POST", `${at}/content`, 201, content);
    await call("manager", "POST", `${at}/reading`, 200, undefined, {
      "If-Match": `"${made.version}"`,
    });
    await waitFor(
      async () =>
        sql(`SELECT status FROM app.base_import WHERE id = '${made.id}'`),
      (status) => status !== "reading",
      90_000,
      500,
    );
    expect(await call("manager", "GET", at, 200)).toMatchObject({
      ...{ status: "read", tableCount: 2, entryCount: MANY + 3, ignored: [] },
      notImported: expect.arrayContaining([
        ...["apps", "automations", "workflows", "webhooks"],
        ...["tables.comments", "entries.attachments", "base.timeZone"],
        "folders",
      ]),
    });
  });
});

describe("for others", () => {
  it("is only what a reader sees, the rest a number like in the app", async () => {
    const read = await exported("reader");
    const { document, text, entries } = read;
    for (const hidden of [
      ...[id.secretTask, id.shelf, place.store, place.hidden, file.secret],
      ...[file.blocked, id.ownView, id.colleagueView, id.rule, id.webhook],
      ...[id.draftApp, "Nur ein Entwurf", "Noch nichts", "geheim"],
      ...[`${SECRET}e`, `[${SECRET}`, `${SECRET}.txt`, "@qatlas-one.test"],
    ]) {
      expect(text, hidden).not.toContain(hidden);
    }
    expect(document).toMatchObject({
      ...{ automations: null, workflows: null, webhooks: null },
      notIncluded: { trash: null },
      apps: [{ id: id.app, draft: null, versions: null }],
    });
    expect(tableOf(read, id.rooms).entries).toHaveLength(MANY + 1);
    expect(document.folders).toHaveLength(2);
    const { path } = document.files.find((one) => one.id === loose)!;
    expect(entries.get(path!)!.toString()).toBe("Lose");

    expect(fieldOf(read, id.store).link).toEqual({
      ...{ kind: "entry", multiple: true, table: null, otherSide: null },
    });
    expect(fieldOf(read, id.stored).lookup).toEqual({
      ...{ link: id.store, aggregation: null, field: null },
    });
    const drill = drillOf(read);
    expect(drill).not.toHaveProperty("createdAt");
    expect(drill.values).toMatchObject({
      [id.tasks]: [{ id: id.openTask, name: "Prüfen" }],
      [id.files]: [file.photo],
      [id.total]: -2469,
    });
    // Not empty, but nothing that could be told.
    expect(drill.values).not.toHaveProperty(id.store);
    expect(drill.values).not.toHaveProperty(id.stored);
    expect(drill.values).not.toHaveProperty(id.told);
    expect(drill).toMatchObject({
      hidden: {
        ...{ [id.store]: 1, [id.stored]: 1, [id.tasks]: 1, [id.files]: 1 },
      },
      formulas: { [id.told]: { status: "unavailable" } },
      attachments: { files: [file.manual], hidden: 2, unavailable: 0 },
      description: expect.stringMatching(
        /:ref\[Prüfen\].*:ref\[hidden\]\{task="hidden"\}/,
      ),
    });
    type Hidden = Record<string, Record<string, { hidden: number }>>;
    const shown = await call<Hidden>(
      ...(["reader", "GET"] as const),
      `bases/${place.base}/tables/${id.devices}/entries/${id.drill}`,
      200,
    );
    expect(drill.hidden).toEqual({
      [id.store]: shown.links![id.store]!.hidden,
      [id.stored]: shown.lookups![id.stored]!.hidden,
      [id.tasks]: shown.links![id.tasks]!.hidden,
      [id.files]: shown.files![id.files]!.hidden,
    });

    expect(tableOf(read, id.devices).comments![0]!.body).toBe(
      'Siehe :ref[hidden]{task="hidden"}, +1',
    );
    expect(viewsOf(read)).toMatchObject([
      {
        ...{ id: id.sharedView, own: false },
        options: {
          filter: {
            conditions: [
              { fieldId: id.tasks, values: ["hidden"] },
              { fieldId: id.tasks, values: [id.openTask] },
              { fieldId: id.who, values: [ids.colleague] },
            ],
          },
        },
      },
    ]);
    const [, row] = entries.get(DEVICES)!.toString().split(`"${id.drill}"`);
    expect(row).toMatch(/^;"'=HYPERLINK\(1\)";"Keller";"12,5";"";"";"Prüfen";/);
    expect(row!.split(`"${id.saw}"`)[0]).toMatch(/;"4"\r\n$/);
  });

  it("has the personal views of whoever exports, and of nobody else", async () => {
    const views = viewsOf(await exported("colleague"));
    expect(views.map((view) => view.id)).toEqual([
      ...[id.sharedView, id.colleagueView],
    ]);
  });

  it("follows the token", async () => {
    const readOnly = await exported("readOnly");
    // Webhooks need the right to automate.
    expect(readOnly.document.webhooks).toBeNull();
    expect(readOnly.document.automations).toHaveLength(2);
    expect(drillOf(readOnly)).not.toHaveProperty("hidden");

    const { document, text } = await exported("narrow");
    for (const outside of [
      ...[id.secretTask, id.openTask, id.shelf, place.store, place.hidden],
      ...[file.secret, `${SECRET}e`],
    ]) {
      expect(text, outside).not.toContain(outside);
    }
    expect(document.automations).toMatchObject([
      { id: id.rule },
      { id: id.secretRule, action: { projectId: null } },
    ]);
    expect(document.workflows).toMatchObject([
      { id: id.rule },
      { id: id.secretRule },
      { id: id.workflow, draft: workflow(null) },
    ]);
    expect((await send(place.base, "project")).status).toBe(404);
  });

  it("does not exist for whoever does not see the base", async () => {
    for (const who of ["plain", "outsider", "stranger", "loser"] as const) {
      const refused = await send(place.base, who);
      expect(refused.status, who).toBe(404);
      const known = await fetch(
        new URL(`/api/v1/bases/${place.base}`, baseUrl),
        { headers: headersOf(who) },
      );
      expect(await refused.json()).toEqual(await known.json());
    }
    expect((await send(randomUUID(), "manager")).status).toBe(404);
    expect((await send(place.foreign, "manager")).status).toBe(404);
    const nobody = await fetch(new URL(path(place.base), baseUrl));
    expect(nobody.status).toBe(401);
  });
});

/** A download that has begun and waits: the rest is only read when asked for. */
async function begin(who: Who) {
  const response = await new Promise<http.IncomingMessage>(
    (resolve, reject) => {
      http
        .get(new URL(path(place.large), baseUrl), {
          headers: { ...headersOf(who), "Accept-Encoding": "identity" },
        })
        .on("response", resolve)
        .on("error", reject);
    },
  );
  // Kept for whoever reads on. Without a listener the error would end the process.
  response.on("error", () => {});
  return {
    status: response.statusCode,
    leave: () => response.destroy(),
    rest: () => buffer(response).catch(() => null),
    isComplete: () => response.complete,
  };
}
/** HEAD opens and closes an export of its own. */
const free = (who: Who) =>
  waitFor(
    async () => (await send(place.large, who, "HEAD")).status,
    (status) => status === 200,
    20_000,
    1_000,
  );

describe("while it is downloaded", () => {
  it("stays the state of its beginning, in the document and in the CSV", async () => {
    const download = await begin("manager");
    expect(download.status).toBe(200);
    const added = randomUUID();
    admin(`UPDATE app.base_entry_with_trash SET doc = jsonb_build_object('${id.largeName}', 'Umbenannt') WHERE id = '${id.last}';
INSERT INTO app.base_entry_with_trash (id, workspace_id, base_id, table_id, doc, position)
  VALUES ('${added}', '${ws.own}', '${place.large}', '${id.large}', '{}', ${LARGE_ENTRIES + 1});`);
    const refused = await send(place.base, "readOnly");
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatchObject({
      limit: { name: "concurrent_exports", value: 1 },
    });
    const entries = await unpacked((await download.rest())!);
    admin(`DELETE FROM app.base_entry_with_trash WHERE id = '${added}';
UPDATE app.base_entry_with_trash SET doc = jsonb_build_object('${id.largeName}', 'Der letzte') WHERE id = '${id.last}';`);
    const { tables } = JSON.parse(entries.get("base.json")!.toString());
    expect(tables[0].entries).toHaveLength(LARGE_ENTRIES);
    expect(tables[0].entries.at(-1)).toMatchObject({
      id: id.last,
      values: { [id.largeName]: "Der letzte" },
    });
    const csv = entries.get("tables/Groß.csv")!.toString();
    expect(csv.trimEnd().split("\r\n")).toHaveLength(LARGE_ENTRIES + 1);
    expect(csv).toContain(`"${id.last}";"Der letzte"`);
    expect(csv).not.toContain(added);
  });

  it("gives its place back when the reader goes away", async () => {
    expect(await free("manager")).toBe(200);
    const download = await begin("manager");
    expect(download.status).toBe(200);
    download.leave();
    expect(await free("manager")).toBe(200);
  });

  it.each([
    [
      ...(["loser", "the base"] as const),
      () =>
        `DELETE FROM app.place_member WHERE place_id = '${place.large}' AND user_id = '${ids.loser}'`,
    ],
    [
      ...(["revoked", "the token"] as const),
      () =>
        `UPDATE app.api_token SET revoked_at = now() WHERE id = '${tokens.revoked.id}'`,
    ],
    [
      ...(["mover", "a place that entries may link to"] as const),
      () =>
        `DELETE FROM app.place_member WHERE place_id = '${place.open}' AND user_id = '${ids.mover}'`,
    ],
    [
      ...(["demoted", "the right to manage it"] as const),
      () =>
        `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor')
          WHERE place_id = '${place.large}' AND user_id = '${ids.demoted}'`,
    ],
  ])("breaks off when %s loses %s", async (who, _what, change) => {
    const download = await begin(who);
    expect(download.status).toBe(200);
    admin(`${change()};`);
    await download.rest();
    expect(download.isComplete()).toBe(false);
    expect(await free("manager")).toBe(200);
  });
});
