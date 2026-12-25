import { randomBytes, randomInt, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ME } from "@/app/_ui/display-options";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseField,
  convertBaseField,
  createBaseField,
  createBaseFieldOption,
  createBasePageView,
  createBaseTable,
  createOwnBase,
  deleteBaseEntry,
  deleteBaseTable,
  listBaseFields,
  previewBaseConversion,
  restoreBaseTable,
  writeBaseEntries,
} from "@/lib/bases";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import { openPersonal } from "@/lib/personal";
import { deletePlace, restorePlace } from "@/lib/places/trash";
import {
  endPublicShare,
  getPublicSettings,
  publish,
  type PublicShare,
} from "@/lib/shares";
import {
  endPublicBase,
  getPagePublicBases,
  listPublicBaseUses,
  previewPublicBase,
  publishBase,
  type PublicBasePreview,
  type PublicBaseTarget,
} from "@/lib/shares/public-bases";
import {
  acting,
  actor,
  admin,
  ids,
  pageRows,
  role,
  setUp,
  sql,
  tearDown,
  team,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, waitFor } from "./stack";

// Bases on public pages: who may show one, what everybody reads then and how it ends. The operations run
// against the runtime role through psql-db.ts, the entries come from the worker, and what is public is read
// like by anybody, without an account. The member manages the page and the base, the colleague only the page
// and the friend only the base.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const mark = (what: string) => `${what}${run}`;
const NOTE = "Nicht öffentlich";
/** Nothing of this may ever be public. */
const hidden = {
  person: mark("geheimperson"),
  linked: mark("geheimverknuepft"),
  file: mark("geheimdatei"),
  comment: mark("geheimkommentar"),
  description: mark("geheimbeschreibung"),
  fieldNote: mark("geheimfeldtext"),
  hiddenField: mark("geheimfeld"),
  hiddenValue: mark("geheimwert"),
  hiddenOption: mark("geheimoption"),
  view: mark("geheimansicht"),
};
const BASE = mark("Lager");
const TABLE = mark("Geraete");
const base = randomUUID();
let table = "";
let linkedTable = "";
const field = {} as Record<
  | "name"
  | "stock"
  | "status"
  | "secret"
  | "secretStatus"
  | "double"
  | "leak"
  | "person"
  | "link"
  | "lookup"
  | "file"
  | "web"
  | "note"
  | "day"
  | "changed",
  string
>;
const option = {} as Record<"open" | "done" | "secret", string>;
const entry = {} as Record<"drill" | "saw", string>;
const WEB = "https://example.org/bohrer";

const done = <T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) => {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as Extract<T, { status: S }>;
};
const member = actor("member");

/** A page of the teamspace with these blocks, public by a link of its own unless told otherwise. */
type Block = { base?: string; view?: string };
const contentOf = (blocks: Block[]) =>
  JSON.stringify({
    formatVersion: 1,
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Davor" }] },
      ...blocks.map(({ base: id = base, view }) => ({
        type: "base",
        attrs: { base: id, ...(view && { view }) },
      })),
    ],
  });
const setContent = (page: string, blocks: Block[]) =>
  admin(
    `UPDATE app.page_content SET content = '${contentOf(blocks)}' WHERE page_id = '${page}';`,
  );
async function addPage(
  blocks: Block[],
  { place = team.teamspace, share = true } = {},
) {
  const id = randomUUID();
  admin(pageRows(ws.own, [{ id, place, title: "Mit Base" }]));
  admin(
    `INSERT INTO app.page_content (page_id, workspace_id, revision, content) VALUES ('${id}', '${ws.own}', 0, '${contentOf(blocks)}')
 ON CONFLICT (page_id) DO UPDATE SET content = excluded.content;`,
  );
  return { id, share: share ? await open(id) : (null as never) };
}
const open = async (page: string): Promise<PublicShare> =>
  done(await publish(actor("owner"), { kind: "page", id: page }), "published")
    .share;

const visit = (path: string) =>
  fetch(new URL(path, baseUrl), {
    headers: { "X-Forwarded-For": `10.78.${randomInt(256)}.${randomInt(256)}` },
    redirect: "manual",
  });
/** What the text of the page shows. */
async function shownOn(path: string, isAll = false): Promise<string> {
  const response = await visit(path);
  const html = await response.text();
  expect(response.status, html).toBe(200);
  const secrets = Object.values(hidden).filter(
    // What only a view that shows all fields shows.
    (it) =>
      !isAll ||
      ![hidden.hiddenField, hidden.hiddenValue, hidden.hiddenOption].includes(
        it,
      ),
  );
  for (const secret of [...secrets, ...idsOfBase()]) {
    expect(html.includes(secret), secret).toBe(false);
  }
  return /<div class="page-content">[\s\S]*?<\/article>/.exec(html)![0];
}
/** Ids of whatever lies in the base leave the server as little as names. */
const idsOfBase = () => [
  base,
  table,
  ...Object.values(field),
  ...Object.values(option),
  ...Object.values(entry),
];
/** Until the worker has followed. */
async function untilShown(
  path: string,
  fits: (html: string) => boolean,
  isAll = false,
) {
  const html = await waitFor(() => shownOn(path, isAll), fits, 30_000, 250);
  expect(fits(html), html).toBe(true);
  return html;
}
const has =
  (...texts: string[]) =>
  (html: string) =>
    texts.every((text) => html.includes(text));

const targetOf = (
  { id, share }: { id: string; share: PublicShare },
  view?: string,
  of: string = base,
): PublicBaseTarget => ({
  pageId: id,
  shareId: share.id,
  baseId: of,
  viewId: view ?? null,
});
const previewOf = async (target: PublicBaseTarget, who: Actor = member) =>
  done(await previewPublicBase(who, target), "ok") as PublicBasePreview;
async function show(target: PublicBaseTarget, who: Actor = member) {
  const { seen } = await previewOf(target, who);
  done(await publishBase(who, target, seen), "published");
}
const grants = (condition: string) =>
  Number(sql(`SELECT count(*) FROM app.public_base WHERE ${condition}`));
/** Of the first block. */
const standOf = async (page: string, who: Actor = member) =>
  (await getPagePublicBases(who, page))?.[0]?.stand;

const newView = async (
  page: string,
  options: object = {},
  presentation: BaseViewPresentation = "table",
) =>
  done(
    await createBasePageView(member, page, {
      baseId: base,
      tableId: table,
      presentation,
      options,
    }),
    "created",
  ).view.id;
/** A public page with a block that shows such a view to everybody. */
async function shownPage(
  options: object = {},
  presentation: BaseViewPresentation = "table",
) {
  const page = await addPage([]);
  const view = await newView(page.id, options, presentation);
  setContent(page.id, [{ view }]);
  await show(targetOf(page, view));
  return { ...page, view, path: page.share.path };
}
const columns = (...names: (keyof typeof field)[]) =>
  names.map((name) => field[name]);

async function newField(
  name: keyof typeof field,
  title: string,
  input: Omit<Parameters<typeof createBaseField>[3], "name">,
) {
  field[name] = done(
    await createBaseField(member, base, table, { name: title, ...input }),
    "created",
  ).field.id;
}
const write = async (entries: Parameters<typeof writeBaseEntries>[3]) => {
  const { results: written } = done(
    await writeBaseEntries(member, base, table, entries),
    "written",
  );
  return written.map((it) => {
    if (it.status !== "created" && it.status !== "changed") {
      throw new Error(JSON.stringify(it));
    }
    return it.id;
  });
};
const versionOf = (of: string, id: string) =>
  Number(sql(`SELECT version FROM app.${of} WHERE id = '${id}'`));
const change = (id: string, values: Record<string, never> | object) =>
  write([
    { id, version: versionOf("base_entry", id), values: values as never },
  ]);
const setStock = (id: string, stock: number) =>
  change(id, { [field.stock]: stock });

beforeAll(async () => {
  setUp();
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';
UPDATE app.auth_user SET name = '${hidden.person}' WHERE id = '${ids.member}';
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', '${BASE}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.member}', ${role("project_manager")}),
  ('${base}', '${ws.own}', 'base', '${ids.colleague}', ${role("project_editor")}),
  ('${base}', '${ws.own}', 'base', '${ids.friend}', ${role("project_manager")}),
  ('${team.teamspace}', '${ws.own}', 'teamspace', '${ids.friend}', ${role("project_viewer")});
UPDATE app.place_member SET role_id = ${role("project_manager")}
 WHERE place_id = '${team.teamspace}' AND user_id IN ('${ids.member}', '${ids.colleague}');`);
  const newTable = async (name: string) =>
    done(await createBaseTable(member, base, { name }), "created").table.id;
  table = await newTable(TABLE);
  linkedTable = await newTable("Lieferanten");
  const first = async (of: string) =>
    (await listBaseFields(member, base, of, { limit: 1, after: null }))!
      .items[0]!.id;
  field.name = await first(table);
  await newField("stock", "Bestand", {
    type: "number",
    description: hidden.fieldNote,
  });
  await newField("status", "Zustand", { type: "single_select" });
  await newField("secret", hidden.hiddenField, { type: "text" });
  await newField("secretStatus", "Interner Zustand", { type: "single_select" });
  await newField("double", "Doppelt", {
    type: "formula",
    formula: "{Bestand} * 2",
  });
  await newField("leak", "Abgeleitet", {
    type: "formula",
    formula: `{${hidden.hiddenField}}`,
  });
  await newField("person", "Zuständig", { type: "person" });
  await newField("link", "Lieferant", {
    type: "link",
    link: { kind: "entry", tableId: linkedTable, multiple: true },
  });
  await newField("lookup", "Name des Lieferanten", {
    type: "lookup",
    lookup: {
      linkFieldId: field.link,
      aggregation: "list",
      fieldId: await first(linkedTable),
    },
  });
  await newField("file", "Beleg", { type: "file" });
  await newField("web", "Webseite", { type: "url" });
  await newField("note", "Notiz", { type: "long_text" });
  await newField("day", "Kauf", { type: "date" });
  await newField("changed", "Zuletzt geändert", { type: "updated_at" });
  const newOption = async (of: string, name: string, color: "green" | "red") =>
    done(
      await createBaseFieldOption(member, base, table, of, { name, color }),
      "created",
    ).option.id;
  option.open = await newOption(field.status, "Offen", "green");
  option.done = await newOption(field.status, "Fertig", "red");
  option.secret = await newOption(
    field.secretStatus,
    hidden.hiddenOption,
    "red",
  );
  const linked = done(
    await writeBaseEntries(member, base, linkedTable, [
      { values: { [await first(linkedTable)]: hidden.linked } },
    ]),
    "written",
  ).results[0]!;
  if (linked.status !== "created") throw new Error(linked.status);
  const common = {
    [field.secret]: hidden.hiddenValue,
    [field.secretStatus]: option.secret,
    [field.person]: ids.member,
    [field.link]: [linked.id],
  };
  [entry.drill = "", entry.saw = ""] = await write([
    {
      values: {
        ...common,
        [field.name]: "Bohrer <b>fett</b>",
        [field.stock]: 1234,
        [field.status]: option.open,
        [field.web]: WEB,
        [field.note]: "Zeile eins\nZeile <!-- zwei",
        [field.day]: "2026-03-14",
      },
      description: hidden.description,
    },
    {
      values: {
        ...common,
        [field.name]: "Säge",
        [field.stock]: 5,
        [field.status]: option.done,
        [field.web]: `${new URL(baseUrl).origin}/workspaces/${ws.own}/bases/${team.base}`,
      },
    },
  ]);
  admin(`UPDATE app.file SET name = '${hidden.file}' WHERE id = '${team.file}';
INSERT INTO app.base_entry_file (entry_id, field_id, base_id, workspace_id, file_id, position)
  VALUES ('${entry.drill}', '${field.file}', '${base}', '${ws.own}', '${team.file}', 1);
INSERT INTO app.base_comment (entry_id, base_id, workspace_id, created_by, body)
  VALUES ('${entry.drill}', '${base}', '${ws.own}', '${ids.member}', '${hidden.comment}');`);
}, 120_000);
afterAll(tearDown);

describe("a base on a public page", () => {
  it("is hidden until somebody shows exactly this block by this link", async () => {
    const page = await addPage([{}]);
    const other = await addPage([{}]);
    expect(await shownOn(page.share.path)).toContain(NOTE);
    expect(await standOf(page.id)).toBe("private");

    const target = targetOf(page);
    const preview = await previewOf(target);
    expect(preview).toMatchObject({
      page: "Mit Base",
      link: { id: page.share.id, kind: "page", title: "Mit Base" },
      base: BASE,
      table: TABLE,
      view: null,
      presentation: "table",
      entries: 2,
      isRenewal: false,
      group: null,
      hiddenGroup: null,
      used: [],
    });
    // Of all fields, because the default view shows all.
    expect(preview.fields.map(({ name }) => name)).toEqual([
      "Name",
      "Bestand",
      "Zustand",
      hidden.hiddenField,
      "Interner Zustand",
      "Doppelt",
      "Abgeleitet",
      "Webseite",
      "Notiz",
      "Kauf",
    ]);
    expect(preview.excluded).toEqual([
      { name: "Zuständig", type: "person" },
      { name: "Lieferant", type: "link" },
      { name: "Name des Lieferanten", type: "lookup" },
      { name: "Beleg", type: "file" },
      { name: "Zuletzt geändert", type: "updated_at" },
    ]);
    // The preview shows nothing to anybody.
    expect(await shownOn(page.share.path)).not.toContain(BASE);
    expect(await publishBase(member, target, "anders")).toEqual({
      status: "changed",
    });
    expect(grants(`page_id = '${page.id}'`)).toBe(0);

    // The other page shows the same base, but nobody has agreed to that.
    const { id, share, view, path } = await shownPage({
      fields: columns("stock"),
    });
    expect(await untilShown(path, has("Säge"))).toContain(BASE);
    expect(await shownOn(other.share.path)).toContain(NOTE);
    // Another link to the same page shows only the page.
    const second = done(
      await publish(actor("owner"), { kind: "teamspace", id: team.teamspace }),
      "published",
    ).share;
    try {
      expect(await shownOn(`${second.path}/${id}`)).toContain(NOTE);
      // A block that names another view, or none, is another one.
      setContent(id, [{ view }, {}, { view: await newView(id) }]);
      const html = await shownOn(path);
      expect(html.match(new RegExp(NOTE, "g"))).toHaveLength(2);
      expect(html.match(new RegExp(BASE, "g"))).toHaveLength(1);
    } finally {
      await endPublicShare(actor("owner"), second.id, second.version);
    }
    await endPublicShare(actor("owner"), share.id, share.version);
    expect(grants(`page_id = '${id}'`)).toBe(0);
    expect((await visit(path)).status).toBe(404);
  });

  it("shows the fields of its view as texts, and nothing of the others", async () => {
    const { path } = await shownPage({
      fields: columns(
        "stock",
        "status",
        "double",
        "leak",
        "person",
        "link",
        "lookup",
        "file",
        "web",
        "note",
        "day",
        "changed",
      ),
    });
    const html = await untilShown(path, has("Säge"));
    expect(html).toContain(`${BASE} · ${TABLE}`);
    const heads = [...html.matchAll(/<th scope="col">([^<]*)<\/th>/g)];
    expect(heads.map(([, name]) => name)).toEqual([
      "Name",
      "Bestand",
      "Zustand",
      "Doppelt",
      "Webseite",
      "Notiz",
      "Kauf",
    ]);
    expect(html).toContain("<td>Bohrer &#x3C;b>fett&#x3C;/b></td>");
    expect(html).toContain("<td>1.234</td>");
    expect(html).toContain("<td>2.468</td>");
    expect(html).toContain('<span data-option="green">Offen</span>');
    expect(html).toContain("<td>14.03.2026</td>");
    expect(html).toContain(
      `<a href="${WEB}" rel="noopener noreferrer">${WEB}</a>`,
    );
    // The address of the other entry leads into this instance.
    expect(html.match(new RegExp(NOTE, "g"))).toHaveLength(1);
    expect(html).not.toContain(team.base);
    expect(html).not.toContain("<!--");
  });

  it("keeps what the filter, the order and the groups use hidden, and names it before", async () => {
    const options = {
      fields: columns("stock"),
      filter: {
        conditions: [
          {
            fieldId: field.secret,
            comparison: "eq",
            values: [hidden.hiddenValue],
          },
          { fieldId: field.stock, comparison: "lt", values: [10] },
        ],
      },
      sort: [{ fieldId: field.person, descending: false }],
      group: { fieldId: field.secretStatus },
    };
    const page = await addPage([]);
    const view = await newView(page.id, options);
    setContent(page.id, [{ view }]);
    const target = targetOf(page, view);
    expect(await previewOf(target)).toMatchObject({
      entries: 1,
      used: [
        { name: hidden.hiddenField, type: "text", for: ["filter"] },
        { name: "Zuständig", type: "person", for: ["sort"] },
      ],
      hiddenGroup: { name: "Interner Zustand", type: "single_select" },
      group: null,
    });
    await show(target);
    const html = await untilShown(page.share.path, has("Säge"));
    expect(html).not.toContain("Bohrer");
    expect(html).not.toContain('data-part="group"');

    // What is different for everybody who reads it is refused.
    const own = await newView(page.id, {
      filter: {
        conditions: [{ fieldId: field.person, comparison: "eq", values: [ME] }],
      },
    });
    setContent(page.id, [{ view }, { view: own }]);
    expect(await previewPublicBase(member, targetOf(page, own))).toEqual({
      status: "own_filter",
    });
  });

  it("is a list, cards or a board like its view, with groups that are public", async () => {
    const list = await shownPage({ fields: columns("stock") }, "list");
    const board = await shownPage(
      {
        fields: columns("stock", "person"),
        group: { fieldId: field.status, descending: false },
      },
      "board",
    );
    expect(await untilShown(list.path, has("Säge"))).toContain(
      '<ul data-block="entries">',
    );
    const html = await untilShown(board.path, has("Säge"));
    expect(
      [...html.matchAll(/data-part="group">([^<]*)</g)].map(([, name]) => name),
    ).toEqual(["Offen", "Fertig"]);
    expect(html).toContain('<ul data-block="cards">');
    expect(html).not.toContain("Zuständig");
    // Columns by a person do not appear, and neither does whom they are for.
    const people = await shownPage(
      { fields: columns("stock"), group: { fieldId: field.person } },
      "board",
    );
    expect(await untilShown(people.path, has("Säge"))).not.toContain(
      'data-part="group"',
    );
  });
});

describe("what changes later", () => {
  it("follows the entries, and those that go are gone", async () => {
    const { path } = await shownPage({
      fields: columns("stock"),
      filter: {
        conditions: [{ fieldId: field.stock, comparison: "lt", values: [100] }],
      },
    });
    const [id = ""] = await write([
      { values: { [field.name]: "Zange", [field.stock]: 7 } },
    ]);
    await untilShown(path, has("Säge", "Zange", "<td>7</td>"));
    await setStock(id, 8);
    await untilShown(path, has("<td>8</td>"));
    // Out of the filter.
    await setStock(id, 800);
    await untilShown(path, (html) => !html.includes("Zange"));
    await setStock(id, 9);
    await untilShown(path, has("Zange"));
    done(
      await deleteBaseEntry(
        member,
        base,
        table,
        id,
        versionOf("base_entry", id),
      ),
      "deleted",
    );
    await untilShown(path, (html) => !html.includes("Zange"));
  });

  it("adds no field and no entry to what was confirmed", async () => {
    const { id, view, path } = await shownPage();
    await untilShown(path, has("Säge"), true);
    // A new field of a view that shows all, and another choice in the view.
    const added = mark("spaeteresfeld");
    const later = done(
      await createBaseField(member, base, table, { name: added, type: "text" }),
      "created",
    ).field.id;
    await change(entry.saw, { [later]: mark("spaeterertext") });
    await setStock(entry.saw, 6);
    const html = await untilShown(path, has("<td>6</td>"), true);
    expect(html).not.toContain(added);
    expect(html).not.toContain(mark("spaeterertext"));
    expect(await standOf(id)).toBe("differs");

    const target = targetOf({ id, share: { id: shareOf(id) } as never }, view);
    const preview = await previewOf(target);
    expect(preview.isRenewal).toBe(true);
    expect(preview.fields.map(({ name }) => name)).toContain(added);
    await show(target);
    await untilShown(path, has(added, mark("spaeterertext")), true);
    expect(await standOf(id)).toBe("public");
    expect(grants(`page_id = '${id}'`)).toBe(1);
    // What was seen before it went counts no more.
    admin(`DELETE FROM app.base_field_with_trash WHERE id = '${later}';`);
    expect(await publishBase(member, target, preview.seen)).toEqual({
      status: "changed",
    });
  });

  it("takes a converted field and a changed formula away until they are confirmed", async () => {
    await newField("day", "Wandel", { type: "text" });
    const made = field.day;
    const formula = done(
      await createBaseField(member, base, table, {
        name: "Rechnung",
        type: "formula",
        formula: "{Bestand} + 1",
      }),
      "created",
    ).field;
    await change(entry.saw, { [made]: "77" });
    await setStock(entry.saw, 5);
    const page = await shownPage({
      fields: [field.stock, made, formula.id],
    });
    await untilShown(page.path, has("<td>77</td>", "<td>6</td>"));

    done(
      await changeBaseField(member, base, table, formula.id, {
        version: formula.version,
        formula: `{${hidden.hiddenField}}`,
      }),
      "changed",
    );
    await untilShown(page.path, (html) => !html.includes("Rechnung"));
    expect(await standOf(page.id)).toBe("differs");

    const { state } = done(
      await previewBaseConversion(member, base, table, made, "number"),
      "ok",
    ).preview;
    done(
      await convertBaseField(member, base, table, made, {
        type: "number",
        state,
      }),
      "started",
    );
    await untilShown(page.path, (html) => !html.includes("Wandel"));
    // The new text reads a field that the view hides, so the formula stays away.
    const target = targetOf({ id: page.id, share: page.share }, page.view);
    expect((await previewOf(target)).excluded).toEqual([
      { name: "Rechnung", type: "formula", reads: hidden.hiddenField },
    ]);
    await show(target);
    const html = await untilShown(page.path, has("Wandel", "<td>77</td>"));
    expect(html).not.toContain("Rechnung");
  });

  it("shows nothing once a part of the filter means something else", async () => {
    const only = done(
      await createBaseField(member, base, table, {
        name: "Freigabe",
        type: "text",
      }),
      "created",
    ).field.id;
    await change(entry.saw, { [only]: "1" });
    const page = await shownPage({
      fields: columns("stock"),
      filter: {
        conditions: [{ fieldId: only, comparison: "contains", values: ["1"] }],
      },
    });
    expect(await untilShown(page.path, has("Säge"))).not.toContain("Bohrer");
    const { state } = done(
      await previewBaseConversion(member, base, table, only, "number"),
      "ok",
    ).preview;
    done(
      await convertBaseField(member, base, table, only, {
        type: "number",
        state,
      }),
      "started",
    );
    // Without the condition there would be more entries than were confirmed.
    await untilShown(page.path, (html) => !html.includes("Säge"));
    expect(await shownOn(page.path)).toContain(NOTE);
    expect(await standOf(page.id)).toBe("withheld");
  });
});

const shareOf = (page: string) =>
  sql(`SELECT id FROM app.public_share WHERE page_id = '${page}'`);

describe("the end", () => {
  let page: Awaited<ReturnType<typeof shownPage>>;
  beforeEach(async () => {
    page = await shownPage({ fields: columns("stock") });
    await untilShown(page.path, has("Säge"));
  });
  const expectHidden = async (isOver = true) => {
    const html = await shownOn(page.path);
    expect(html).toContain(NOTE);
    expect(html).not.toContain("Säge");
    if (isOver) expect(grants(`page_id = '${page.id}'`)).toBe(0);
  };

  it("comes at once from who manages the page or the base", async () => {
    for (const who of ["colleague", "friend"] as const) {
      const [found] = (await getPagePublicBases(actor(who), page.id))!;
      expect(found).toMatchObject({
        stand: "public",
        canPublish: false,
        link: who === "colleague" ? { id: page.share.id } : null,
      });
      expect(await endPublicBase(actor(who), found!.grantId!)).toEqual({
        status: "ended",
      });
      await expectHidden();
      await show(targetOf(page, page.view));
      await untilShown(page.path, has("Säge"));
    }
    // The table of the block lies in the content that everybody sees, and still nothing comes of it.
    const [use] = await listPublicBaseUses(actor("friend"), base);
    expect(use).toMatchObject({ page: { title: "Mit Base" }, table: TABLE });
  });

  it("comes with its block, and a block that comes back is hidden", async () => {
    setContent(page.id, []);
    expect(grants(`page_id = '${page.id}'`)).toBe(0);
    setContent(page.id, [{ view: page.view }]);
    await expectHidden();
  });

  it("comes with the link, and rests with the switch of the workspace", async () => {
    const allow = (is: boolean) =>
      admin(
        `UPDATE app.workspace_setting SET public_shares = ${is} WHERE workspace_id = '${ws.own}';`,
      );
    allow(false);
    try {
      expect((await visit(page.path)).status).toBe(404);
      expect(
        await previewPublicBase(member, targetOf(page, page.view)),
      ).toEqual({ status: "switched_off" });
      expect(ask(page)).toBe("0");
    } finally {
      allow(true);
    }
    expect(ask(page)).toBe("1");
    await endPublicShare(actor("owner"), page.share.id, page.share.version);
    expect(grants(`page_id = '${page.id}'`)).toBe(0);
    page.share = await open(page.id);
    page.path = page.share.path;
    await expectHidden();
  });

  it("comes with the table and with the base, and does not go back", async () => {
    const version = () => versionOf("base_table_with_trash", table);
    done(await deleteBaseTable(member, base, table, version()), "deleted");
    await expectHidden();
    done(await restoreBaseTable(member, base, table, version()), "restored");
    await expectHidden();

    await show(targetOf(page, page.view));
    await untilShown(page.path, has("Säge"));
    const baseVersion = () => versionOf("base", base);
    done(await deletePlace("base", member, base, baseVersion()), "deleted");
    await expectHidden();
    done(await restorePlace("base", member, base, baseVersion()), "restored");
    await expectHidden();
  });

  it("comes when the page leaves its place or its link", async () => {
    // Below another public page, which it leaves.
    const top = await addPage([]);
    const below = await addPage([{ view: page.view }], { share: false });
    admin(
      `UPDATE app.page SET parent_id = '${top.id}' WHERE id = '${below.id}';`,
    );
    const target = targetOf({ id: below.id, share: top.share }, page.view);
    await show(target);
    await untilShown(`${top.share.path}/${below.id}`, has("Säge"));
    admin(`UPDATE app.page SET parent_id = NULL WHERE id = '${below.id}';`);
    expect(grants(`page_id = '${below.id}'`)).toBe(0);
    admin(
      `UPDATE app.page SET parent_id = '${top.id}' WHERE id = '${below.id}';`,
    );
    expect(await shownOn(`${top.share.path}/${below.id}`)).toContain(NOTE);

    admin(
      `UPDATE app.page SET deleted_at = now() WHERE id = '${page.id}';
UPDATE app.page SET deleted_at = NULL WHERE id = '${page.id}';`,
    );
    expect(grants(`page_id = '${page.id}'`)).toBe(0);
  });

  it.each([
    [
      "the right at the base",
      `UPDATE app.place_member SET role_id = ${role("project_editor")} WHERE place_id = '${base}' AND user_id = '${ids.member}';`,
      `UPDATE app.place_member SET role_id = ${role("project_manager")} WHERE place_id = '${base}' AND user_id = '${ids.member}';`,
    ],
    [
      "the right at the page",
      `UPDATE app.place_member SET role_id = ${role("project_editor")} WHERE place_id = '${team.teamspace}' AND user_id = '${ids.member}';`,
      `UPDATE app.place_member SET role_id = ${role("project_manager")} WHERE place_id = '${team.teamspace}' AND user_id = '${ids.member}';`,
    ],
    [
      "an open account",
      `UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.member}';`,
      `UPDATE app.auth_user SET locked_at = NULL WHERE id = '${ids.member}';`,
    ],
    [
      "the account",
      `UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id = '${ids.member}';`,
      `UPDATE app.auth_user SET deleted_at = NULL, locked_at = NULL WHERE id = '${ids.member}';`,
    ],
  ])("comes when the publisher loses %s", async (what, lose, regain) => {
    admin(lose);
    try {
      // At once, before the worker ends it.
      await expectHidden(false);
      // The worker looks once a minute, so only one of them waits for it.
      if (what !== "the account") return;
      await waitFor(
        async () => grants(`page_id = '${page.id}'`),
        (count) => count === 0,
        90_000,
        500,
      );
    } finally {
      admin(regain);
    }
    await expectHidden();
  });
});

/** Whether the function of the database gives anything to somebody without an account. */
const ask = (
  { id, share, view }: { id: string; share: PublicShare; view: string },
  link = share.path.slice("/s/".length),
) =>
  sql(
    `SET ROLE buketz_app; SELECT count(*) FROM app.read_public_base('${link}', '${id}', '${base}', '${view}')`,
  )
    .split("\n")
    .at(-1);

describe("who may show a base", () => {
  it("is a person who manages the page and the base", async () => {
    const page = await shownPage({ fields: columns("stock") });
    const target = targetOf(page, page.view);
    const { seen } = await previewOf(target);
    const token = sql(
      `SELECT id FROM app.api_token WHERE user_id = '${ids.member}'`,
    );
    const others: [Actor, string][] = [
      // Manages the page and edits the base, manages the base and reads the page, reads both.
      [actor("colleague"), "forbidden"],
      [actor("friend"), "forbidden"],
      [actor("admin"), "forbidden"],
      [actor("guest"), "not_found"],
      [actor("outsider"), "not_found"],
      [actor("instance"), "not_found"],
      [{ accountId: ids.member, tokenId: token }, "forbidden"],
    ];
    const [grant] = (await getPagePublicBases(member, page.id))!;
    for (const [who, status] of others) {
      const label = JSON.stringify(who);
      expect(await previewPublicBase(who, target), label).toEqual({ status });
      expect(await publishBase(who, target, seen), label).toEqual({ status });
    }
    for (const who of ["admin", "guest", "outsider", "instance"] as const) {
      expect(await endPublicBase(actor(who), grant!.grantId!), who).toEqual({
        status: "not_found",
      });
      expect((await getPagePublicBases(actor(who), page.id)) ?? []).toEqual([]);
      expect(await listPublicBaseUses(actor(who), base)).toEqual([]);
    }
    const asToken = others.at(-1)![0];
    expect(await endPublicBase(asToken, grant!.grantId!)).toEqual({
      status: "not_found",
    });
    expect(await getPagePublicBases(asToken, page.id)).toBeNull();
    expect(await listPublicBaseUses(asToken, base)).toEqual([]);
    expect(await standOf(page.id)).toBe("public");
    // The owner of the workspace manages all of its places.
    expect((await previewPublicBase(actor("owner"), target)).status).toBe("ok");
    const settings = done(
      await getPublicSettings(actor("owner"), ws.own),
      "ok",
    );
    expect(
      settings.shares.find(({ id }) => id === page.share.id),
    ).toMatchObject({ bases: 1 });
  });

  it("is refused by the database as well", async () => {
    const page = await shownPage({ fields: columns("stock") });
    const call = (
      n: Name,
      of: string = base,
      at = page.id,
      share = page.share.id,
    ) =>
      acting(
        n,
        `SELECT app.publish_base('${share}', '${at}', '${of}', '${table}', '${page.view}', '{}', 'x', 1);`,
      );
    expect(call("member")).toBe("t");
    for (const n of ["colleague", "friend", "admin", "outsider"] as const) {
      expect(call(n), n).toBe("f");
    }
    expect(call("member", team.base)).toBe("f");
    expect(call("member", base, team.page)).toBe("f");
    expect(call("member", base, page.id, randomUUID())).toBe("f");
    expect(
      acting(
        "member",
        `SELECT set_config('buketz.acting_token', '${sql(`SELECT id FROM app.api_token WHERE user_id = '${ids.member}'`)}', true) \\g /dev/null
SELECT app.publish_base('${page.share.id}', '${page.id}', '${base}', '${table}', '${page.view}', '{}', 'x', 1);`,
      ),
    ).toContain("only a person publishes a base");
    // Neither the filter nor the entries, not even for who manages both, and no way around the function.
    for (const statement of [
      "SELECT definition FROM app.public_base;",
      "SELECT content FROM app.public_base;",
      "SELECT * FROM app.public_base_change;",
      "UPDATE app.public_base SET print = 'x';",
      "INSERT INTO app.public_base (print) VALUES ('x');",
    ]) {
      expect(acting("member", statement), statement).toContain(
        "permission denied",
      );
    }
    for (const statement of [
      "SELECT * FROM app.take_public_base();",
      "SELECT app.end_invalid_public_bases();",
      `SELECT app.keep_public_base('${randomUUID()}', '${randomUUID()}', NULL, NULL);`,
    ]) {
      expect(acting("member", statement), statement).toContain(
        "only the worker",
      );
    }
    expect(
      sql("SET ROLE buketz_app; SELECT count(*) FROM app.public_base"),
    ).toMatch(/0$/);
  });

  it("never shows one of a personal area", async () => {
    await openPersonal(member, ws.own);
    const own = done(
      await createOwnBase(member, ws.own, { name: "Privat" }),
      "created",
    ).base.id;
    done(await createBaseTable(member, own, { name: "T" }), "created");
    const page = await addPage([{ base: own }]);
    expect(
      await previewPublicBase(member, targetOf(page, undefined, own)),
    ).toEqual({ status: "personal_area" });
    const of = sql(`SELECT id FROM app.base_table WHERE base_id = '${own}'`);
    expect(
      acting(
        "member",
        `SELECT app.publish_base('${page.share.id}', '${page.id}', '${own}', '${of}', NULL, '{}', 'x', NULL);`,
      ),
    ).toContain("nothing in a personal area is published");
    expect(await getPagePublicBases(member, page.id)).toMatchObject([
      { stand: "private", canPublish: false },
    ]);
  });

  it("gives nothing for another link, page, base or view", async () => {
    const page = await shownPage({ fields: columns("stock") });
    await untilShown(page.path, has("Säge"));
    const other = await shownPage({ fields: columns("stock") });
    const link = page.share.path.slice("/s/".length);
    expect(ask(page)).toBe("1");
    for (const [one, of] of [
      ["", page],
      [link.toUpperCase(), page],
      [page.share.id, page],
      [other.share.path.slice("/s/".length), page],
      [link, other],
      [link, { ...page, view: other.view }],
      [link, { ...page, view: randomUUID() }],
    ] as const) {
      expect(ask(of, one), one).toBe("0");
    }
  });
});
