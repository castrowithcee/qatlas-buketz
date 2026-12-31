import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SavedViewRequest } from "@/app/_ui/saved-view";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import type { EntryMove } from "@/app/(app)/workspaces/[id]/bases/entry-actions";
import { callWithValues } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The views of a table, the route that its page asks for more entries, and the action behind the bar.
// Everything belongs to this run and is removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // member, editor of the main base
  "second", // the same
  "reader", // member, viewer of the main base
  "plain", // member without a role in the main base
  "stranger", // account without any workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const OUTSIDE = ["plain", "stranger", "outsider"] as const;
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
/** "other" is a second base that only the editor sees. */
const base = uuids("main", "other");
const table = uuids("main", "other");
const field = uuids("name", "stock", "kind", "who", "otherName");
const option = uuids("red", "white");
const secret = `Geheim ${run}`;
const COUNT = 120;

const sql = (query: string) => psql("postgres", query);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const pageOf = (t: string = table.main, b: string = base.main, w = ws.own) =>
  `/workspaces/${w}/bases/${b}/tabellen/${t}`;
const get = (path: string, who?: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: who ? { Cookie: cookies[who] } : {},
    redirect: "manual",
  });
type Params = [string, string][];
async function html(params: Params = [], who: Name = "editor") {
  const response = await get(`${pageOf()}?${new URLSearchParams(params)}`, who);
  expect(response.status, who).toBe(200);
  return response.text();
}
type Amount = { count: number; amount: number | null };
type Part = Amount & { value: unknown; combined?: number; split?: Amount[] };
type Answer = {
  windows: { values: Record<string, unknown> }[][];
  chart?: Amount & { groups: Part[]; secondGroups: Part[] };
  stand?: { count: number; groups: { value: unknown; count: number }[] | null };
  summary?: {
    all: Record<string, { sum?: number }>;
    groups: { value: unknown }[];
  };
  entry?: { id: string } | null;
  trash?: { version: number } | null;
  offset?: { offset: number; value?: unknown } | null;
  people: { id: string; name: string }[];
};
const ask = (params: Params, who?: Name, page = pageOf()) =>
  get(`${page}/eintraege?${new URLSearchParams(params)}`, who);
async function answer(params: Params, who: Name = "editor"): Promise<Answer> {
  const response = await ask(params, who);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body;
}
const namesIn = ({ windows }: Answer) =>
  windows.map((entries) => entries.map(({ values }) => values[field.name]));
const filterOf = (...conditions: unknown[]): [string, string] => [
  "filter",
  JSON.stringify(["all", ...conditions]),
];

const place = { workspaceId: ws.own, baseId: base.main, tableId: table.main };
const act = (request: SavedViewRequest, who: Name, at = place) =>
  callWithValues("entryViewAction", pageOf(), cookies[who], [at, request]);
const views = () =>
  sql(
    `SELECT string_agg(v::text, ';' ORDER BY id) FROM app.base_view v WHERE base_id IN ('${base.main}', '${base.other}')`,
  );
/** Creates a view and gives its id. */
async function create(
  who: Name,
  name: string,
  params: Params = [],
  presentation: BaseViewPresentation = "list",
): Promise<string> {
  const query = `?${new URLSearchParams(params)}`;
  const done = await act({ intent: "create", name, presentation, query }, who);
  const id = /"viewId":"([0-9a-f-]{36})"/.exec(done)?.[1];
  expect(id, done).toBeDefined();
  return id!;
}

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
  const placed = (b: string, n: Name, key: string) =>
    `('${b}', '${ws.own}', 'base', '${ids[n]}', ${role(key)})`;
  const fieldOf = (id: string, name: string, type: string, at: number) =>
    `('${id}', '${ws.own}', '${base.main}', '${table.main}', '${name}', '${type}', ${at}, ${type === "number" ? "'plain'" : "NULL"})`;
  const optionOf = (id: string, name: string, at: number) =>
    `('${id}', '${ws.own}', '${base.main}', '${table.main}', '${field.kind}', '${name}', 'blue', ${at})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n} ${run}', '${n}-entry-views-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Ansichten 1 ${run}'), ('${ws.other}', 'Ansichten 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...(["editor", "second", "reader", "plain"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.base (id, workspace_id, name) VALUES
  ('${base.main}', '${ws.own}', 'Lager'), ('${base.other}', '${ws.own}', '${secret}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    placed(base.main, "editor", "project_editor"),
    placed(base.main, "second", "project_editor"),
    placed(base.main, "reader", "project_viewer"),
    placed(base.other, "editor", "project_editor"),
  ].join(",")};
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES
  ('${table.main}', '${ws.own}', '${base.main}', 'Weine', 1),
  ('${table.other}', '${ws.own}', '${base.other}', 'Fremde', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ${[
    fieldOf(field.name, "Name", "text", 1),
    fieldOf(field.stock, "Bestand", "number", 2),
    fieldOf(field.kind, "Art", "single_select", 3),
    fieldOf(field.who, "Einkauf", "person", 4),
  ].join(",")},
  ('${field.otherName}', '${ws.own}', '${base.other}', '${table.other}', 'Name', 'text', 1, NULL);
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position) VALUES
  ${[optionOf(option.red, "Rot", 1), optionOf(option.white, "Weiß", 2)].join(",")};
INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position)
  SELECT '${ws.own}', '${base.main}', '${table.main}', jsonb_build_object(
           '${field.name}', 'Wein ' || lpad(n::text, 3, '0') || '.', '${field.stock}', n,
           '${field.kind}', CASE WHEN n % 2 = 0 THEN '${option.red}' ELSE '${option.white}' END)
         || CASE WHEN n = 7 THEN jsonb_build_object('${field.who}', '${ids.second}') ELSE '{}'::jsonb END, n
    FROM generate_series(1, ${COUNT}) n;
INSERT INTO app.base_entry (workspace_id, base_id, table_id, doc, position)
  VALUES ('${ws.own}', '${base.other}', '${table.other}', '{"${field.otherName}": "${secret}"}', 1);`);
});

afterAll(() => {
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`);
});

describe("the page of a table", () => {
  it("begins with the first entries of what the address asks for", async () => {
    const all = await html();
    expect(all).toContain("Wein 001.");
    expect(all).not.toContain("Wein 120.");
    // Of all of them, not only of those that are there.
    expect(all).toContain(`${COUNT} Einträge`);
    const last = await html([["sortierung", `${field.stock}:ab`]], "reader");
    expect(last).toContain("Wein 120.");
    expect(last).not.toContain("Wein 001.");
    const few = await html([filterOf([field.stock, "lte", 3])]);
    expect(few).toContain("Wein 003.");
    expect(few).not.toContain("Wein 004.");
    expect(few).toContain("Filter Bestand: bis 3 entfernen");
    const none = await html([filterOf([field.stock, "gt", 1000])]);
    expect(none).toContain("Kein Eintrag passt zum Filter");
  });

  it("names whom its entries or its filter name, and nobody else who sees the base", async () => {
    const all = await html();
    expect(all).toContain(`second ${run}`);
    expect(all).not.toContain(`reader ${run}`);
    const by = (n: Name) => html([filterOf([field.who, "eq", ids[n]])]);
    expect(await by("reader")).toContain(
      `Filter Einkauf: reader ${run} entfernen`,
    );
    // Neither sees the base nor stands in an entry.
    const none = await by("plain");
    expect(none).toContain("Wein 001.");
    expect(none).not.toContain(`plain ${run}`);
  });

  it("leaves out what the address names and the table does not have", async () => {
    const odd = await html([
      filterOf([randomUUID(), "eq", "x"], [field.kind, "eq", randomUUID()]),
      ["sortierung", randomUUID()],
      ["gruppe", "quatsch"],
      ["ansicht", randomUUID()],
      ["seiten", "3"],
    ]);
    expect(odd).toContain("Wein 001.");
    expect(odd).toContain("Diese Ansicht ist nicht verfügbar");
  });
});

describe("more entries", () => {
  it("come from any place, filtered and sorted as the address says", async () => {
    const found = await answer(
      [
        ["fenster", "0:2"],
        ["fenster", "118:50"],
        ["fenster", "5000:50"],
        ["stand", "1"],
      ],
      "reader",
    );
    expect(namesIn(found)).toEqual([
      ["Wein 001.", "Wein 002."],
      ["Wein 119.", "Wein 120."],
      [],
    ]);
    expect(found.stand).toMatchObject({ count: COUNT, groups: null });
    const sorted = await answer([
      filterOf([field.kind, "eq", option.red]),
      ["sortierung", `${field.stock}:ab`],
      ["fenster", "1:2"],
      ["stand", "1"],
    ]);
    expect(namesIn(sorted)).toEqual([["Wein 118.", "Wein 116."]]);
    expect(sorted.stand!.count).toBe(COUNT / 2);
    const response = await ask([["stand", "1"]], "editor");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("come by group, with what their values come to on its own", async () => {
    const group: Params = [["gruppe", `${field.kind}:ab`]];
    const stand = await answer([...group, ["stand", "1"]]);
    expect(stand.stand!.groups).toEqual([
      { value: option.white, count: COUNT / 2 },
      { value: option.red, count: COUNT / 2 },
    ]);
    expect(stand.summary).toBeUndefined();
    const found = await answer([
      ...group,
      ["fenster", `59:50:"${option.white}"`],
      ["fenster", `0:1:"${option.red}"`],
      // A group that is not there any more has no entries.
      ["fenster", `0:1:"${randomUUID()}"`],
      ["fenster", "0:1:null"],
    ]);
    expect(namesIn(found)).toEqual([["Wein 119."], ["Wein 002."], [], []]);
    const { summary } = await answer([
      ...group,
      ["summen", `${field.stock}:summe`],
      ["zusammenfassung", "1"],
    ]);
    expect(summary!.all[field.stock]!.sum).toBe((COUNT * (COUNT + 1)) / 2);
    expect(summary!.groups).toHaveLength(2);
  });

  it("name those they mention, and „ich“ is whoever asks", async () => {
    const mine: Params = [
      filterOf([field.who, "eq", "ich"]),
      ["fenster", "0:50"],
    ];
    const found = await answer(mine, "second");
    expect(namesIn(found)).toEqual([["Wein 007."]]);
    expect(found.people).toEqual([
      { id: ids.second, name: `second ${run}`, member: true },
    ]);
    expect(namesIn(await answer(mine, "editor"))).toEqual([[]]);
  });

  it("tell where an entry stands in what the address asks for", async () => {
    const idOf = (name: string) =>
      sql(
        `SELECT id FROM app.base_entry WHERE table_id = '${table.main}' AND doc ->> '${field.name}' = '${name}'`,
      ).trim();
    const find = async (name: string, params: Params = []) =>
      (
        await answer(
          [...params, ["eintrag", idOf(name)], ["stelle", "1"]],
          "reader",
        )
      ).offset;
    const down: Params = [["sortierung", `${field.stock}:ab`]];
    expect(await find("Wein 118.")).toEqual({ offset: 117 });
    expect(await find("Wein 118.", down)).toEqual({ offset: 2 });
    expect(await find("Wein 118.", [["gruppe", field.kind], ...down])).toEqual({
      offset: 1,
      value: option.red,
    });
    expect(await find("Wein 007.", [["gruppe", field.who]])).toEqual({
      offset: 0,
      value: ids.second,
    });
    expect(await find("Wein 008.", [["gruppe", field.who]])).toEqual({
      offset: 6,
      value: null,
    });
    expect(
      await find("Wein 118.", [filterOf([field.stock, "lte", 3])]),
    ).toBeNull();
  });

  it("tell of a deleted entry only who may restore it", async () => {
    const id = randomUUID();
    admin(`INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  VALUES ('${id}', '${ws.own}', '${base.main}', '${table.main}', '{"${field.name}": "Korken"}', 999);
UPDATE app.base_entry_with_trash SET deleted_at = now() WHERE id = '${id}';`);
    for (const [who, trash] of [
      ["editor", { version: expect.any(Number) }],
      ["second", { version: expect.any(Number) }],
      ["reader", null],
    ] as const) {
      const found = await answer([["eintrag", id]], who);
      expect(found, who).toMatchObject({ entry: null, trash });
      expect(JSON.stringify(found)).not.toContain("Korken");
    }
    // Everybody is told the same as of one that never was.
    const never = await answer([["eintrag", randomUUID()]], "reader");
    expect(await answer([["eintrag", id]], "reader")).toEqual(never);
    admin(`DELETE FROM app.base_entry_with_trash WHERE id = '${id}';`);
  });

  it("are refused outside of the bounds", async () => {
    for (const window of [
      "0:0",
      "0:201",
      "-1:50",
      "2147483648:1",
      "x",
      "0:1:{}",
    ]) {
      const response = await ask([["fenster", window]], "editor");
      expect(response.status, window).toBe(400);
    }
    expect((await ask([], "editor")).status).toBe(400);
    const many = Array.from({ length: 41 }, (): [string, string] => [
      "fenster",
      "0:1",
    ]);
    expect((await ask(many, "editor")).status).toBe(400);
    // The last place there can be.
    expect(namesIn(await answer([["fenster", "2147483647:200"]]))).toEqual([
      [],
    ]);
  });

  it("are for nobody who does not see the base", async () => {
    const every: Params = [
      ["fenster", "0:50"],
      ["stand", "1"],
      ["zusammenfassung", "1"],
      ["summen", `${field.stock}:summe`],
    ];
    for (const who of OUTSIDE) {
      const response = await ask(every, who);
      expect(response.status, who).toBe(404);
      expect(await response.text(), who).not.toContain("Wein");
    }
    // Not signed in the proxy answers.
    expect((await ask(every)).status).toBe(307);
    // The same for the block of a page, which gives no access either.
    const block = (id: string, who?: Name, w = ws.own) =>
      get(`/workspaces/${w}/bases/${id}/einbettung?seite=${randomUUID()}`, who);
    const read = await block(base.main, "reader");
    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toContain("no-store");
    expect(await read.json()).toMatchObject({
      canEdit: false,
      canChangeView: false,
      shown: { first: { stand: { count: COUNT } } },
    });
    expect((await block(base.main)).status).toBe(307);
    for (const [who, id, w] of [
      ...OUTSIDE.map((who) => [who, base.main, ws.own] as const),
      ["reader", base.other, ws.own],
      ["editor", base.main, ws.other],
      ["editor", "x", ws.own],
    ] as const) {
      const response = await block(id, who, w);
      expect(response.status, `${who} ${id}`).toBe(404);
      expect(await response.json()).toEqual({ error: "not_found" });
    }
    for (const [who, page] of [
      ["reader", pageOf(table.other, base.other)],
      ["second", pageOf(table.other, base.other)],
      // A table of another base, a base under another workspace, no ids at all.
      ["editor", pageOf(table.other, base.main)],
      ["editor", pageOf(table.main, base.main, ws.other)],
      ["outsider", pageOf(table.main, base.main, ws.other)],
      ["editor", pageOf("x", base.main)],
      ["editor", pageOf("x", "y")],
    ] as const) {
      const response = await ask(every, who, page);
      expect(response.status, `${who} ${page}`).toBe(404);
      expect(await response.text()).not.toMatch(/Wein|Geheim/);
    }
    // Nor does an entry come along that belongs elsewhere.
    const foreign = sql(
      `SELECT id FROM app.base_entry WHERE table_id = '${table.other}'`,
    ).trim();
    expect((await answer([["eintrag", foreign]], "editor")).entry).toBeNull();
    expect((await answer([["eintrag", "x"]], "editor")).entry).toBeNull();
  });
});

describe("the views of a table", () => {
  it("keep what the address shows, for whoever may see them", async () => {
    const personal = await create("reader", `Meine ${run}`, [
      filterOf([field.stock, "lte", 11], [field.kind, "eq", randomUUID()]),
      ["sortierung", field.stock],
      ["summen", `${field.stock}:summe`],
      ["breite", `${field.stock}:120`],
    ]);
    expect(
      JSON.parse(
        sql(`SELECT options FROM app.base_view WHERE id = '${personal}'`),
      ),
    ).toMatchObject({
      filter: {
        match: "all",
        conditions: [{ fieldId: field.stock, comparison: "lte", values: [11] }],
      },
      sort: [{ fieldId: field.stock, descending: false }],
      summaries: { [field.stock]: "sum" },
      widths: { [field.stock]: 120 },
    });
    expect(await html([], "reader")).toContain(`Meine ${run}`);
    expect(await html([], "editor")).not.toContain(`Meine ${run}`);
    // Its address tells others no more than one that does not exist.
    const foreign = await html([["ansicht", personal]], "editor");
    expect(foreign).toContain("Diese Ansicht ist nicht verfügbar");
    expect(foreign).not.toContain(`Meine ${run}`);

    const shared = await create("editor", `Unsere ${run}`);
    expect(await html([], "second")).not.toContain(`Unsere ${run}`);
    expect(
      await act({ intent: "share", viewId: shared, version: 1 }, "editor"),
    ).toContain("ist für die Base geteilt");
    for (const who of ["second", "reader"] as const) {
      const seen = await html([["ansicht", shared]], who);
      expect(seen).toContain(`Unsere ${run}`);
      // Without a presentation in the address that of the view holds.
      expect(seen).toContain('<ul aria-label="Einträge"');
      expect(seen).not.toContain("Diese Ansicht ist nicht verfügbar");
    }
  });

  it("are changed by nobody without the right to it", async () => {
    const own = await create("editor", "Eigene");
    const shared = await create("editor", "Geteilte");
    await act({ intent: "share", viewId: shared, version: 1 }, "editor");
    const readers = await create("reader", "Lesend");
    const before = views();
    const remove = (viewId: string, version = 1) =>
      ({ intent: "remove", viewId, version }) as const;
    const rename = (viewId: string, version = 1) =>
      ({ intent: "rename", viewId, version, name: "Fremd" }) as const;
    for (const who of [...OUTSIDE, "second", "reader"] as const) {
      for (const request of [remove(own), rename(own)]) {
        expect(await act(request, who), who).toContain('"ok":false');
      }
      for (const request of [remove(shared, 2), rename(shared, 2)]) {
        expect(await act(request, who), who).toContain('"ok":false');
      }
    }
    // A reader keeps views, but shares none.
    expect(
      await act({ intent: "share", viewId: readers, version: 1 }, "reader"),
    ).toContain("Dafür fehlt dir die Berechtigung");
    for (const who of OUTSIDE) {
      const answered = await act(
        { intent: "create", name: "Neu", presentation: "table", query: "" },
        who,
      );
      expect(answered, who).toContain('"ok":false');
    }
    // Neither through another table, base or workspace nor as a presentation there is not.
    for (const at of [
      { ...place, workspaceId: ws.other },
      { ...place, baseId: base.other },
      { ...place, tableId: table.other },
      { ...place, tableId: "x" },
    ]) {
      expect(await act(remove(own), "editor", at)).toContain('"ok":false');
      expect(
        await act(
          { intent: "create", name: "Neu", presentation: "table", query: "" },
          "editor",
          at,
        ),
      ).toContain('"ok":false');
    }
    expect(
      await act(
        { intent: "create", name: "Neu", presentation: "calendar", query: "" },
        "editor",
      ),
    ).toContain('"ok":false');
    expect(views()).toBe(before);
    expect(await act(remove(own), "editor")).toContain("Ansicht gelöscht");
  });

  it("show a gallery as it was saved, and no other fields than a table", async () => {
    const image = randomUUID();
    admin(`INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
  VALUES ('${image}', '${ws.own}', '${base.main}', '${table.main}', 'Etikett', 'file', 8);`);
    const gallery = await create(
      "editor",
      "Mit Bild",
      [
        ["bild", image],
        ["karten", "klein"],
        ["felder", field.stock],
      ],
      "gallery",
    );
    expect(
      JSON.parse(
        sql(
          `SELECT options || jsonb_build_object('as', presentation) FROM app.base_view WHERE id = '${gallery}'`,
        ),
      ),
    ).toMatchObject({
      as: "gallery",
      imageField: image,
      cardSize: "small",
      fields: [field.stock],
    });
    const seen = await html([["ansicht", gallery]]);
    expect(seen).toContain("data-card");
    expect(seen).toContain("Wein 001.");
    expect(await html()).not.toContain("data-card");
    admin(`DELETE FROM app.base_field WHERE id = '${image}';`);
    const without = await html([["ansicht", gallery]]);
    expect(without).toContain("data-card");
    expect(without).toContain("das Bildfeld");
  });

  it("show a board with a column for each option, also a deactivated one that is used", async () => {
    const [state, open, old] = [randomUUID(), randomUUID(), randomUUID()];
    const at = `'${ws.own}', '${base.main}', '${table.main}'`;
    admin(`INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
  VALUES ('${state}', ${at}, 'Lage', 'single_select', 2.5);
INSERT INTO app.base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position, active) VALUES
  ('${open}', ${at}, '${state}', 'Hang', 'blue', 1, true), ('${old}', ${at}, '${state}', 'Tal', 'blue', 2, false);`);
    const optionsOf = (id: string) =>
      JSON.parse(sql(`SELECT options FROM app.base_view WHERE id = '${id}'`));
    // Without a group that fits it takes the first field for columns.
    const first = await create(
      "editor",
      "Nach Lage",
      [["gruppe", field.stock]],
      "board",
    );
    expect(optionsOf(first).group).toEqual({ fieldId: state });
    const empty = await html([["ansicht", first]]);
    expect(empty).toContain("Hang");
    expect(empty).toContain("Ohne Lage");
    expect(empty).not.toContain("Tal (deaktiviert)");
    admin(`UPDATE app.base_entry SET doc = doc || '{"${state}": "${old}"}'
 WHERE table_id = '${table.main}' AND doc ->> '${field.name}' = 'Wein 003.';`);
    expect(await html([["ansicht", first]])).toContain("Tal (deaktiviert)");

    const second = await create(
      "editor",
      "Nach Art",
      [["gruppe", field.kind]],
      "board",
    );
    expect(optionsOf(second).group).toEqual({ fieldId: field.kind });
    // A field that is gone is named, and the board has the next one.
    admin(`UPDATE app.base_entry SET doc = doc - '${state}' WHERE table_id = '${table.main}' AND doc ? '${state}';
DELETE FROM app.base_field WHERE id = '${state}';`);
    const without = await html([["ansicht", first]]);
    expect(without).toContain("das Feld für die Spalten");
    expect(without).toContain("Ohne Art");
    expect(without).toContain("Wein 001.");
    // A table without any says what it lacks, and this account may not add one.
    const lacking = await get(
      `${pageOf(table.other, base.other)}?darstellung=kanban`,
      "editor",
    );
    const text = await lacking.text();
    expect(text).toContain("Für ein Kanban fehlt ein Feld");
    expect(text).not.toContain("Zu den Feldern");
  });

  it("stay usable without a field they name, and say so", async () => {
    const gone = randomUUID();
    admin(`INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
  VALUES ('${gone}', '${ws.own}', '${base.main}', '${table.main}', 'Bald weg', 'text', 9);`);
    const view = await create("editor", "Mit Lücke", [
      filterOf([gone, "contains", "x"], [field.stock, "lte", 2]),
      ["sortierung", gone],
      ["summen", `${gone}:anzahl`],
    ]);
    admin(`DELETE FROM app.base_field WHERE id = '${gone}';`);
    const seen = await html([["ansicht", view]]);
    expect(seen).toContain(
      "ein Filter nach einem Feld, das es hier nicht mehr gibt",
    );
    expect(seen).toContain("die Sortierung");
    expect(seen).toContain("Teile der Zusammenfassung");
    // The link of the view asks for the rest of it.
    const [, href] =
      /href="([^"]*ansicht=[^"]*)"[^>]*data-tip="Mit Lücke"/.exec(seen) ??
      /data-tip="Mit Lücke"[^>]*href="([^"]*ansicht=[^"]*)"/.exec(seen) ??
      [];
    const opened = await get(href!.replaceAll("&amp;", "&"), "editor");
    const text = await opened.text();
    expect(text).toContain("Wein 002.");
    expect(text).not.toContain("Wein 003.");
  });
});

describe("a chart", () => {
  const stockBy = (group: string, ...more: Params): Params => [
    ["darstellung", "diagramm"],
    ["gruppe", group],
    ["wert", `${field.stock}:summe`],
    ...more,
  ];
  /** The entries behind a part of it, with how many there are and the chart itself. */
  async function behind(params: Params, who: Name = "reader") {
    const found = await answer(
      [...params, ["zahlen", "1"], ["stand", "1"], ["fenster", "0:200"]],
      who,
    );
    const entries = found.windows[0]!.map(({ values }) => values);
    return {
      chart: found.chart!,
      count: found.stand!.count,
      entries,
      sum: entries.reduce((all, one) => all + Number(one[field.stock]), 0),
    };
  }

  it("has its numbers on the page, and none of the entries", async () => {
    const seen = await html(stockBy(field.kind), "reader");
    expect(seen).toContain("Bestand je Art");
    expect(seen).toContain("Rot: 3.660, 60 Einträge, Einträge zeigen");
    expect(seen).toContain("Weiß: 3.600, 60 Einträge, Einträge zeigen");
    expect(seen).not.toContain("Wein 001.");
    const few = await html([
      ...stockBy(field.kind),
      filterOf([field.stock, "lte", 3]),
    ]);
    expect(few).toContain("Weiß: 4, 2 Einträge");
    const none = await html([
      ...stockBy(field.kind),
      filterOf([field.stock, "gt", 1000]),
    ]);
    expect(none).toContain("Kein Eintrag passt zum Filter");
    // An entry is opened from it like from any other presentation.
    const id = sql(
      `SELECT id FROM app.base_entry WHERE table_id = '${table.main}' AND doc ->> '${field.name}' = 'Wein 001.'`,
    ).trim();
    expect(
      await html([...stockBy(field.kind), ["eintrag", id]], "reader"),
    ).toContain("Wein 001.");
  });

  it("tells as many entries behind each part as it counts there", async () => {
    // The first 50 of 120 names stand on their own.
    for (const params of [
      stockBy(field.kind),
      stockBy(field.name),
      stockBy(field.who),
      stockBy(field.kind, filterOf([field.stock, "gt", 60])),
    ]) {
      const { chart, count } = await behind(params);
      expect(chart.count).toBe(count);
      const { groups } = chart;
      for (const part of [...groups.slice(0, 2), ...groups.slice(-2)]) {
        const key = part.combined ? "rest" : JSON.stringify(part.value);
        const found = await behind([...params, ["teil", key]]);
        const label = `${params.join()} ${key}`;
        expect(found.count, label).toBe(part.count);
        expect(found.entries, label).toHaveLength(part.count);
        expect(found.sum, label).toBe(part.amount);
      }
    }
    const { groups } = (await behind(stockBy(field.name))).chart;
    expect(groups.at(-1)).toMatchObject({ combined: 70, count: 70 });
  });

  it("does so for each part of a second group", async () => {
    const params = stockBy(field.kind, ["zweite-gruppe", field.who]);
    const { chart } = await behind(params);
    expect(chart.secondGroups.map(({ value }) => value)).toEqual([
      ids.second,
      null,
    ]);
    for (const { value, split } of chart.groups) {
      for (const [n, { count }] of split!.entries()) {
        const second = JSON.stringify(chart.secondGroups[n]!.value);
        const found = await behind([
          ...params,
          ["teil", JSON.stringify(value)],
          ["zweiter-teil", second],
        ]);
        expect(found.count).toBe(count);
        expect(found.entries).toHaveLength(count);
      }
    }
    const { count, entries } = await behind([
      ...params,
      ["zweiter-teil", JSON.stringify(ids.second)],
    ]);
    expect([count, entries.length]).toEqual([1, 1]);
  });

  it("goes from entry to entry within a part", async () => {
    const id = sql(
      `SELECT id FROM app.base_entry WHERE table_id = '${table.main}' AND doc ->> '${field.name}' = 'Wein 006.'`,
    ).trim();
    const found = await answer(
      [
        ...stockBy(field.kind),
        ["teil", JSON.stringify(option.red)],
        ["eintrag", id],
        ["stelle", "1"],
      ],
      "reader",
    );
    expect(found.offset).toEqual({ offset: 2 });
  });

  it("is for nobody who does not see the base, and refuses what is no part", async () => {
    const every: Params = [
      ...stockBy(field.kind),
      ["teil", "rest"],
      ["zahlen", "1"],
      ["stand", "1"],
      ["fenster", "0:50"],
    ];
    for (const who of OUTSIDE) {
      const response = await ask(every, who);
      expect(response.status, who).toBe(404);
      expect(await response.text(), who).not.toMatch(/Wein|groups/);
      expect(
        (await get(`${pageOf()}?${new URLSearchParams(every)}`, who)).status,
        who,
      ).toBe(404);
    }
    const foreign = await ask(every, "reader", pageOf(table.other, base.other));
    expect(foreign.status).toBe(404);
    for (const key of ["", "x", "{}", "[]"]) {
      const response = await ask(
        [...stockBy(field.kind), ["teil", key], ["stand", "1"]],
        "reader",
      );
      expect(response.status, key).toBe(400);
    }
    // A value that no entry has leads to none.
    const gone = await behind([
      ...stockBy(field.kind),
      ["teil", JSON.stringify(randomUUID())],
    ]);
    expect([gone.count, gone.entries.length]).toEqual([0, 0]);
  });

  it("is kept in a view, and by the table beside it as well", async () => {
    const optionsOf = (id: string) =>
      JSON.parse(sql(`SELECT options FROM app.base_view WHERE id = '${id}'`));
    // Without a choice by the first field that has few values.
    const first = await create("reader", "Erstes Diagramm", [], "chart");
    expect(optionsOf(first)).toMatchObject({
      group: { fieldId: field.kind },
      chart: { kind: "column", value: { summary: "count" } },
    });
    expect(await html([["ansicht", first]], "reader")).toContain(
      "Anzahl je Art",
    );
    const chosen: Params = [
      ["gruppe", field.kind],
      ["diagramm", "ring"],
      ["wert", `${field.stock}:durchschnitt`],
    ];
    const chart = {
      kind: "ring",
      value: { summary: "average", fieldId: field.stock },
    };
    for (const [presentation, named] of [
      ["chart", "diagramm"],
      ["table", "tabelle"],
    ] as const) {
      const view = await create("editor", "Ring", chosen, presentation);
      expect(optionsOf(view)).toMatchObject({ chart });
      const seen = await html([
        ["darstellung", named],
        ...chosen,
        ["ansicht", view],
      ]);
      expect(seen.includes("Bestand im Durchschnitt je Art")).toBe(
        presentation === "chart",
      );
      expect(seen).not.toContain("Die Anzeige weicht");
    }
  });
});

describe("pasting names of people", () => {
  const find = (names: string[], who: Name = "editor", at: object = {}) =>
    callWithValues("findNamedAction", pageOf(), cookies[who], [
      { ...place, ...at },
      names,
    ]);

  it("tells who sees the base and has one of them, and of nobody else", async () => {
    const found = await find([
      `READER ${run}`,
      `plain ${run}`,
      "reader",
      `stranger ${run}`,
    ]);
    expect(found).toContain(ids.reader);
    for (const n of ["editor", "second", "plain", "stranger"] as const) {
      expect(found, n).not.toContain(ids[n]);
    }
  });

  it("tells nothing of a base that the account does not see", async () => {
    const everybody = names.map((n) => `${n} ${run}`);
    const other = { baseId: base.other, tableId: table.other };
    for (const found of [
      ...(await Promise.all(OUTSIDE.map((n) => find(everybody, n)))),
      await find(everybody, "second", other),
    ]) {
      for (const n of names) expect(found, n).not.toContain(ids[n]);
    }
  });
});

describe("moving an entry on a board", () => {
  const [mine, other] = [randomUUID(), randomUUID()];
  const move = (
    change: EntryMove,
    who: Name = "editor",
    at: object = {},
    entryId: string = mine,
  ) =>
    callWithValues("moveEntryAction", pageOf(), cookies[who], [
      { ...place, entryId, ...at },
      change,
    ]);
  const to = (option: string) => ({ [field.kind]: [option] });
  const now = () =>
    JSON.parse(
      sql(`SELECT json_build_object('kind', doc ->> '${field.kind}', 'version', version, 'behind', (
             SELECT b.id FROM app.base_entry b WHERE b.table_id = e.table_id AND (b.position, b.id) < (e.position, e.id)
              ORDER BY b.position DESC, b.id DESC LIMIT 1))
        FROM app.base_entry e WHERE id = '${mine}'`),
    );
  const all = () =>
    sql(
      `SELECT string_agg(e::text, ';' ORDER BY id) FROM app.base_entry e WHERE base_id IN ('${base.main}', '${base.other}')`,
    );

  beforeAll(() => {
    admin(`INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position) VALUES
  ('${other}', '${ws.own}', '${base.main}', '${table.main}', '{"${field.name}": "Vorn"}', 500),
  ('${mine}', '${ws.own}', '${base.main}', '${table.main}', '{"${field.name}": "Gezogen", "${field.kind}": "${option.red}"}', 501);`);
  });

  it("sets the value and the place in one step, and back", async () => {
    const moved = await move({
      version: 1,
      values: to(option.white),
      after: null,
    });
    expect(moved).toContain('"status":"moved"');
    expect(moved).toContain(`"behind":"${other}"`);
    expect(now()).toEqual({ kind: option.white, version: 2, behind: null });
    await move({ version: 2, values: to(option.red), after: other });
    expect(now()).toEqual({ kind: option.red, version: 3, behind: other });
    // Nothing of it holds when a part does not.
    for (const change of [
      { version: 3, values: to(randomUUID()), after: null },
      { version: 3, values: to(option.white), after: randomUUID() },
      { version: 3, values: { [field.otherName]: ["x"] }, after: null },
    ]) {
      expect(await move(change)).toContain('"status":"refused"');
    }
    expect(now()).toEqual({ kind: option.red, version: 3, behind: other });
  });

  it("lets one of two win who do it at once, and tells the other", async () => {
    const { version } = now();
    const answers = await Promise.all([
      move({ version, values: to(option.white) }, "editor"),
      move({ version, values: { [field.kind]: [] } }, "second"),
    ]);
    const lost = answers.findIndex((one) =>
      one.includes("inzwischen etwas anderes gespeichert"),
    );
    expect(lost, answers.join()).toBeGreaterThanOrEqual(0);
    expect(answers[1 - lost]).toContain('"status":"moved"');
    expect(now()).toMatchObject({
      kind: lost === 1 ? option.white : null,
      version: version + 1,
    });
    // What the first one left alone can still be changed by the other.
    expect(
      await move({ version, values: {}, after: null }, "second"),
    ).toContain('"status":"moved"');
  });

  it("is for nobody without the right, nor through another place", async () => {
    const before = all();
    const change = {
      version: now().version,
      values: to(option.red),
      after: null,
    };
    for (const who of ["reader", ...OUTSIDE] as const) {
      const answer = await move(change, who);
      expect(answer, who).toMatch(
        who === "reader"
          ? /Dafür fehlt dir die Berechtigung/
          : /gibt es hier nicht mehr/,
      );
    }
    const foreign = sql(
      `SELECT id FROM app.base_entry WHERE table_id = '${table.other}'`,
    ).trim();
    for (const answer of [
      await move(change, "editor", { workspaceId: ws.other }),
      await move(change, "editor", { baseId: base.other }),
      await move(change, "editor", { tableId: table.other }),
      await move(change, "editor", { tableId: "x" }),
      await move({ ...change, version: 1 }, "editor", {}, foreign),
      await move({ ...change, after: foreign }),
    ]) {
      expect(answer).toContain('"status":"refused"');
      expect(answer).not.toContain(secret);
    }
    expect(all()).toBe(before);
  });
});
