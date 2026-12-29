import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acting,
  admin,
  call,
  enter,
  get,
  ids,
  ok,
  place,
  post,
  refusal,
  role,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Who,
} from "./ort-loeschen-daten";

// The labels of pages through the API, and the page types that older clients still send and read.

const label = {
  red: randomUUID(),
  blue: randomUUID(),
  /** What the page type of the same name became. */
  report: randomUUID(),
  gone: randomUUID(),
  foreign: randomUUID(),
};
const type = {
  /** The one of pages without a label. */
  plain: randomUUID(),
  report: randomUUID(),
  gone: randomUUID(),
};
/** What stands for the type of pages without a label where the workspace has none. */
const PLAIN = { id: "00000000-0000-0000-0000-000000000000", name: "Notiz" };
let project = "";

type Page = {
  id: string;
  title: string;
  version: number;
  revision: number;
  labels: string[];
  type: string | null;
};
type Version = Page & { number: number; reason: string };
type Listing<T = Page> = { data: T[]; nextCursor: string | null };

const pages = () => `/projects/${project}/pages`;
const create = (body: object = {}, who?: Who) =>
  post<Page>(pages(), { title: "Seite", ...body }, who);
const patch = (page: Page, change: object, who?: Who) =>
  call("PATCH", `/pages/${page.id}`, who, { version: page.version, ...change });
const changed = async (page: Page, change: object, who?: Who) =>
  ok<Page>(await patch(page, change, who));
const titles = async (query: string) =>
  (await get<Listing>(`${pages()}?limit=100&${query}`)).data.map(
    ({ title }) => title,
  );
const entries = (id: string) =>
  sql(
    `SELECT COALESCE(string_agg(array_to_string(label_ids, ','), ' ' ORDER BY number), '')
       FROM app.page_version WHERE page_id = '${id}' AND reason = 'change'`,
  );
const sorted = (...labels: string[]) => labels.sort().join(",");
const save = (page: Page, name: string) =>
  post<Version>(`/pages/${page.id}/versions`, { name });
const restore = (page: Page, number: number, revision: number) =>
  call(
    "POST",
    `/pages/${page.id}/versions/${number}/restore`,
    "manager",
    {},
    { "If-Match": `"${revision}"` },
  );

beforeAll(async () => {
  await setUp();
  secure("admin");
  admin(`INSERT INTO app.label (id, workspace_id, name, position, color, active) VALUES
  ('${label.red}', '${ws.own}', 'Rot', 1, 'red', true), ('${label.blue}', '${ws.own}', 'Blau', 2, 'blue', true),
  ('${label.report}', '${ws.own}', 'Bericht', 3, 'gray', true), ('${label.gone}', '${ws.own}', 'Alt', 4, 'gray', false),
  ('${label.foreign}', '${ws.other}', 'Fremd', 1, 'gray', true);
INSERT INTO app.page_type (id, workspace_id, name, position, label_id) VALUES
  ('${type.report}', '${ws.own}', 'Bericht', 2, '${label.report}'), ('${type.gone}', '${ws.own}', 'Alt', 3, '${label.gone}');
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type.plain}', '${ws.own}', 'Notiz', 1);
COMMIT;`);
  project = await place("project", "Etiketten", "member");
  enter("project", project, "plain", "viewer");
});
afterAll(tearDown);

describe("the labels of a page", () => {
  it("are none without being named, and come in the order of the catalog", async () => {
    expect(await create()).toMatchObject({ labels: [], type: type.plain });
    const page = await create({
      labels: [label.blue, label.red, label.blue.toUpperCase()],
    });
    expect(page).toMatchObject({
      version: 1,
      labels: [label.red, label.blue],
      type: label.red,
    });
    expect(await get(`/pages/${page.id}`)).toEqual(
      expect.objectContaining({ labels: [label.red, label.blue] }),
    );
    expect(entries(page.id)).toBe(sorted(label.red, label.blue));
  });

  it("are replaced by a change, which is a version as with the title", async () => {
    const page = await create({ labels: [label.red] });
    const both = await changed(page, { labels: [label.blue, label.report] });
    expect(both).toMatchObject({
      version: 2,
      labels: [label.blue, label.report],
    });
    // The same ones in another order are no change.
    expect(
      await changed(both, { labels: [label.report, label.blue] }),
    ).toMatchObject({ version: 2 });
    const none = await changed(both, { title: "Neu", labels: [] });
    expect(none).toMatchObject({ version: 3, title: "Neu", labels: [] });
    // A new title leaves them.
    const again = await changed(none, { labels: [label.red] });
    expect(await changed(again, { title: "Neuer" })).toMatchObject({
      version: 5,
      labels: [label.red],
    });
    expect(entries(page.id).split(" ")).toEqual([
      label.red,
      sorted(label.blue, label.report),
      "",
      label.red,
      label.red,
    ]);
  });

  it("do not overwrite each other when two change them at once", async () => {
    const page = await create();
    const answers = await Promise.all([
      patch(page, { labels: [label.red] }),
      patch(page, { labels: [label.blue] }, "member"),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const won = await ok<Page>(answers.find(({ status }) => status === 200)!);
    expect(await get<Page>(`/pages/${page.id}`)).toMatchObject({
      version: 2,
      labels: won.labels,
    });
  });

  it("have to be active ones of the workspace, unless the page has them already", async () => {
    const page = await create({ labels: [label.red] });
    for (const bad of [label.gone, label.foreign, randomUUID()]) {
      for (const response of [
        await call("POST", pages(), "manager", { title: "X", labels: [bad] }),
        await patch(page, { labels: [label.red, bad] }),
      ]) {
        const error = await refusal(response, 400, "invalid_request");
        expect(error).toMatchObject({ field: "labels" });
      }
    }
    sql(`INSERT INTO app.page_label (page_id, label_id, workspace_id)
         VALUES ('${page.id}', '${label.gone}', '${ws.own}')`);
    expect(
      await changed(page, { labels: [label.gone, label.blue] }),
    ).toMatchObject({ version: 2, labels: [label.blue, label.gone] });
  });

  it("filter a list", async () => {
    const unique = `Filter ${randomUUID()}`;
    const { id: parent } = await create({ title: unique });
    const child = (title: string, labels: string[]) =>
      create({ title, labels, parentId: parent });
    await child("a", [label.red, label.report]);
    await child("b", [label.blue]);
    await child("c", []);
    const of = (query: string) => titles(`parent=${parent}&${query}`);
    expect(await of(`label=${label.red}`)).toEqual(["a"]);
    expect(await of(`label=${label.red},${label.blue}`)).toEqual(["a", "b"]);
    expect(await of("label=none")).toEqual(["c"]);
    expect(await of(`label=none,${label.blue}`)).toEqual(["b", "c"]);
    expect(await of(`label=${label.foreign}`)).toEqual([]);
    expect(await of(`type=${type.report}`)).toEqual(["a"]);
    expect(await of(`type=${label.red}`)).toEqual(["a"]);
    expect(await of(`type=${type.plain}`)).toEqual(["c"]);
    expect(await of(`type=${randomUUID()}`)).toEqual([]);
    expect(await of(`type=${type.report}&label=${label.blue}`)).toEqual([]);
  });

  it("go along with a copy, into the trash and to another place", async () => {
    const page = await create({ labels: [label.red, label.blue] });
    sql(`INSERT INTO app.page_label (page_id, label_id, workspace_id)
         VALUES ('${page.id}', '${label.gone}', '${ws.own}')`);
    const target = await place("project", "Ziel");
    const copied = await post<{ pages: { id: string }[] }>("/pages/copy", {
      pages: [page.id],
      projectId: target,
    });
    // An inactive one is not for a new page.
    expect(await get<Page>(`/pages/${copied.pages[0]!.id}`)).toMatchObject({
      labels: [label.red, label.blue],
    });

    const labels = [label.red, label.blue, label.gone];
    const moved = await ok<Page>(
      await call("PUT", `/pages/${page.id}/place`, "manager", {
        ...{ version: page.version, projectId: target },
      }),
    );
    expect(moved).toMatchObject({ labels });
    await ok(
      await call("DELETE", `/pages/${page.id}`, "manager", undefined, {
        "If-Match": `"${moved.version}"`,
      }),
    );
    const trash = await get<Listing>(`/projects/${target}/trash/pages`);
    expect(trash.data).toMatchObject([
      { id: page.id, labels, type: label.red },
    ]);
  });
});

describe("a page type of an older client", () => {
  it("sets the label it became", async () => {
    const page = await create({ type: type.report });
    expect(page).toMatchObject({ labels: [label.report], type: type.report });
    expect(await create({ type: type.plain })).toMatchObject({
      labels: [],
      type: type.plain,
    });
    // Labels count for more.
    expect(
      await create({ type: type.report, labels: [label.blue] }),
    ).toMatchObject({ labels: [label.blue], type: label.blue });
    expect(await create({ type: label.blue })).toMatchObject({
      labels: [label.blue],
    });
  });

  it("only takes the place of the label that was the type", async () => {
    const page = await create({ labels: [label.red, label.report] });
    // The same one changes nothing.
    expect(await changed(page, { type: label.red })).toMatchObject({
      version: 1,
    });
    const other = await changed(page, { type: label.blue });
    expect(other).toMatchObject({
      version: 2,
      labels: [label.blue, label.report],
    });
    const next = await changed(other, { type: type.plain });
    expect(next).toMatchObject({ labels: [label.report], type: type.report });
    expect(await changed(next, { type: null })).toMatchObject({
      labels: [],
      type: type.plain,
    });
  });

  it("changes nothing for a label the page has, also when it is not the first", async () => {
    const page = await create({ labels: [label.red, label.report] });
    expect(await changed(page, { type: type.report })).toMatchObject({
      version: 1,
      labels: [label.red, label.report],
      type: label.red,
    });
  });

  it("is refused when it is inactive or unknown, but can stay", async () => {
    const page = await create();
    // The constant is unknown where the workspace has a type of its own for that.
    for (const bad of [
      type.gone,
      label.gone,
      label.foreign,
      PLAIN.id,
      randomUUID(),
    ]) {
      for (const response of [
        await call("POST", pages(), "manager", { title: "X", type: bad }),
        await patch(page, { type: bad }),
      ]) {
        const error = await refusal(response, 400, "invalid_request");
        expect(error).toMatchObject({ field: "type" });
      }
    }
    sql(`INSERT INTO app.page_label (page_id, label_id, workspace_id)
         VALUES ('${page.id}', '${label.gone}', '${ws.own}')`);
    expect(
      await changed(page, { title: "Neu", type: type.gone }),
    ).toMatchObject({ version: 2, labels: [label.gone], type: type.gone });
  });

  it("is an entry of a catalog that holds the labels", async () => {
    const catalog = `/workspaces/${ws.own}/catalogs/page-types`;
    type Entry = {
      id: string;
      name: string;
      active: boolean;
      version: number;
    };
    const list = async () =>
      (await get<Listing<Entry>>(`${catalog}?limit=100`)).data;
    expect((await list()).slice(0, 5)).toEqual([
      { id: type.plain, name: "Notiz", active: true },
      { id: label.red, name: "Rot", active: true },
      { id: label.blue, name: "Blau", active: true },
      { id: type.report, name: "Bericht", active: true },
      { id: type.gone, name: "Alt", active: false },
    ]);
    const first = await get<Listing<Entry>>(`${catalog}?limit=2`);
    const second = await get<Listing<Entry>>(
      `${catalog}?limit=2&cursor=${first.nextCursor}`,
    );
    expect([...first.data, ...second.data]).toEqual((await list()).slice(0, 4));
    await refusal(await call("GET", catalog, "outsider"), 404, "not_found");

    const made = await post<Entry>(catalog, { name: "Protokoll" }, "admin");
    expect(made).toEqual({
      id: made.id,
      ...{ name: "Protokoll", active: true, version: 1 },
    });
    expect(
      sql(`SELECT name || ' ' || color FROM app.label WHERE id = '${made.id}'`),
    ).toBe("Protokoll gray");
    const change = async (id: string, body: object) =>
      ok<Entry>(await call("PATCH", `${catalog}/${id}`, "admin", body));
    expect(
      await change(type.report, {
        ...{ version: 1, name: "Berichte", after: made.id },
      }),
    ).toEqual({ id: type.report, name: "Berichte", active: true, version: 2 });
    expect((await list()).at(-1)).toMatchObject({ id: type.report });
    expect(sql(`SELECT name FROM app.label WHERE id = '${label.report}'`)).toBe(
      "Berichte",
    );

    // The one without a label stays without.
    expect(
      await change(type.plain, { version: 1, name: "Zettel" }),
    ).toMatchObject({ id: type.plain, name: "Zettel" });
    expect(await create()).toMatchObject({ labels: [], type: type.plain });
    expect(
      sql(
        `SELECT count(*) FROM app.label WHERE workspace_id = '${ws.own}' AND name = 'Zettel'`,
      ),
    ).toBe("0");
    await refusal(
      await call("PATCH", `${catalog}/${label.foreign}`, "admin", {
        ...{ version: 1, name: "X" },
      }),
      404,
      "not_found",
    );
    await refusal(
      await call("POST", catalog, "manager", { name: "X" }),
      403,
      "forbidden",
    );
  });

  it("is a constant without a label where the workspace has none for that", async () => {
    const other = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${other}', '${ws.other}', 'P');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${other}', '${ws.other}', 'project', '${ids.outsider}', ${role("project_manager")});`);
    const page = await post<Page>(
      `/projects/${other}/pages`,
      { title: "Seite" },
      "outsider",
    );
    const type = PLAIN.id;
    expect(page).toMatchObject({ labels: [], type });
    expect(await changed(page, { type }, "outsider")).toMatchObject({
      version: 1,
    });
    // Older clients choose it from the catalog.
    const catalog = await get<Listing<{ id: string }>>(
      `/workspaces/${ws.other}/catalogs/page-types`,
      "outsider",
    );
    expect(catalog.data).toEqual([
      { ...PLAIN, active: true },
      { id: label.foreign, name: "Fremd", active: true },
    ]);
    const pages = `/projects/${other}/pages`;
    const marked = await post<Page>(
      pages,
      { title: "Fremde", type: label.foreign },
      "outsider",
    );
    expect(
      await post<Page>(pages, { title: "Dritte", type }, "outsider"),
    ).toMatchObject({ labels: [], type });
    const without = await changed(marked, { type }, "outsider");
    expect(without).toMatchObject({ labels: [], type });
    await changed(without, { labels: [label.foreign] }, "outsider");
    const listed = await get<Listing>(`${pages}?type=${type}`, "outsider");
    expect(listed.data.map(({ title }) => title)).toEqual(["Seite", "Dritte"]);
    const found = await get<Listing>(
      `/search?kind=page&pageType=${type}&place=${other}`,
      "outsider",
    );
    expect(found.data.map(({ title }) => title).sort()).toEqual([
      "Dritte",
      "Seite",
    ]);
  });
});

describe("the rights to a page", () => {
  it("are those to change its labels", async () => {
    const page = await create({ labels: [label.red] });
    const change = { labels: [label.blue] };
    await refusal(await patch(page, change, "plain"), 403, "forbidden");
    for (const who of ["outsider", "stranger", "admin"] as const) {
      await refusal(await patch(page, change, who), 404, "not_found");
    }
    const direct = (who: Who) =>
      acting(
        who,
        `DELETE FROM page_label WHERE page_id = '${page.id}';
INSERT INTO page_label (page_id, label_id, workspace_id) VALUES ('${page.id}', '${label.blue}', '${ws.own}');`,
      );
    for (const who of ["plain", "outsider", "admin"] as const) {
      expect(direct(who), who).toContain("row-level security");
      expect(
        acting(
          who,
          `SELECT 'sees ' || count(*) FROM page_label WHERE page_id = '${page.id}';`,
        ),
        who,
      ).toMatch(who === "plain" ? /sees 1/ : /sees 0/);
    }
    expect(
      acting(
        "member",
        `INSERT INTO page_label (page_id, label_id, workspace_id) VALUES ('${page.id}', '${label.foreign}', '${ws.own}');`,
      ),
    ).toContain("foreign key");
    expect(await get<Page>(`/pages/${page.id}`)).toMatchObject({
      labels: [label.red],
    });

    await ok(
      await call("PUT", `/pages/${page.id}/protection`, "manager", {
        protection: "locked",
      }),
    );
    await refusal(await patch(page, change), 409, "page_locked");
    const remove = `DELETE FROM page_label WHERE page_id = '${page.id}';`;
    const add = `INSERT INTO page_label (page_id, label_id, workspace_id) VALUES ('${page.id}', '${label.blue}', '${ws.own}');`;
    for (const statement of [remove, add]) {
      expect(acting("member", statement)).toContain("the page is locked");
    }

    await ok(
      await call("PUT", `/pages/${page.id}/editors`, "manager", {
        accounts: [ids.manager],
      }),
    );
    await refusal(await patch(page, change, "member"), 403, "page_restricted");
    for (const statement of [remove, add]) {
      expect(acting("member", statement)).toContain("the page is restricted");
    }
    expect(await changed(page, change)).toMatchObject({
      labels: [label.blue],
    });
  });

  it("tell whoever was only given the page nothing of its labels", async () => {
    const page = await create({ labels: [label.red], title: "Geteilt" });
    admin(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id)
  VALUES ('${randomUUID()}', '${page.id}', '${project}', '${ws.own}', '${ids.leaver}', ${role("project_editor")});`);
    const url = `/shared-pages/${page.id}`;
    const shared = await get<Page>(url, "leaver");
    expect(shared).not.toHaveProperty("labels");
    expect(shared).not.toHaveProperty("type");
    // A new title from there leaves them.
    const renamed = await ok<Page>(
      await call("PATCH", url, "leaver", {
        ...{ version: shared.version, title: "Anders" },
      }),
    );
    expect(JSON.stringify(renamed)).not.toContain(label.red);
    expect(await get<Page>(`/pages/${page.id}`)).toMatchObject({
      title: "Anders",
      labels: [label.red],
    });
    expect(entries(page.id)).toBe(`${label.red} ${label.red}`);
  });
});

describe("a version of a page", () => {
  it("holds the labels, compares them and brings them back", async () => {
    const page = await create({
      ...{ content: "Text", labels: [label.red, label.blue] },
    });
    const old = await save(page, "a");
    expect(old).toMatchObject({ labels: [label.red, label.blue] });
    await changed(page, { labels: [label.report] });
    const now = await save(page, "b");
    const compared = await get<{ from: Page; to: Page }>(
      `/pages/${page.id}/versions/compare?from=${old.number}&to=${now.number}`,
    );
    expect(compared).toMatchObject({
      from: { labels: [label.red, label.blue], type: label.red },
      to: { labels: [label.report], type: type.report },
    });
    expect(
      await ok(await restore(page, old.number, page.revision)),
    ).toMatchObject({ version: 3, labels: [label.red, label.blue] });
  });

  it("from before there were labels has that of its type", async () => {
    const page = await create({ content: "Text", labels: [label.report] });
    const [typed, plain, gone] = [
      await save(page, "a"),
      await save(page, "b"),
      await save(page, "c"),
    ];
    for (const [version, was] of [
      [typed, type.report],
      [plain, type.plain],
      [gone, type.gone],
    ] as const) {
      sql(
        `UPDATE app.page_version SET label_ids = NULL, type_id = '${was}'
          WHERE page_id = '${page.id}' AND number = ${version.number}`,
      );
    }
    const { data } = await get<Listing<Version>>(
      `/pages/${page.id}/versions?fields=number,labels,type`,
    );
    expect(data).toEqual([
      { number: typed.number, labels: [label.report], type: type.report },
      { number: plain.number, labels: [], type: type.plain },
      { number: gone.number, labels: [label.gone], type: type.gone },
    ]);
    const back = async (number: number) =>
      (await ok<Page>(await restore(page, number, page.revision))).labels;
    expect(await back(plain.number)).toEqual([]);
    expect(await back(typed.number)).toEqual([label.report]);
    // Nobody can choose that one any more.
    expect(await back(gone.number)).toEqual([label.report]);
  });
});

it("gives a page the label of the type that an older version of the app writes", async () => {
  const id = randomUUID();
  const labels = () =>
    sql(
      `SELECT COALESCE(string_agg(l.name, ',' ORDER BY l.position), '-') FROM app.page_label x
         JOIN app.label l ON l.id = x.label_id WHERE x.page_id = '${id}'`,
    );
  const write = (statements: string) =>
    expect(acting("member", statements)).not.toContain("ERROR");
  const entry = (number: number, of: string) =>
    `INSERT INTO page_version (page_id, workspace_id, number, title, type_id, created_by)
  VALUES ('${id}', '${ws.own}', ${number}, 'Alt', '${of}', '${ids.member}');`;
  write(`INSERT INTO page (id, workspace_id, place_id, position, title, type_id, created_by)
  VALUES ('${id}', '${ws.own}', '${project}', 99, 'Alt', '${type.gone}', '${ids.member}');
${entry(1, type.gone)}`);
  expect(labels()).toBe("Alt");
  sql(`INSERT INTO app.page_label (page_id, label_id, workspace_id)
       VALUES ('${id}', '${label.red}', '${ws.own}')`);
  const retype = (to: string, number: number) =>
    write(`${entry(number, to)}
UPDATE page SET title = 'Alt', type_id = '${to}', version = version + 1 WHERE id = '${id}';`);
  retype(type.report, 2);
  expect(labels()).toMatch(/^Rot,Bericht/);
  retype(type.report, 3);
  retype(type.plain, 4);
  expect(labels()).toBe("Rot");

  // It adds a type as well.
  const added = randomUUID();
  admin(
    `INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${added}', '${ws.own}', ' rot ', 9);`,
  );
  expect(sql(`SELECT label_id FROM app.page_type WHERE id = '${added}'`)).toBe(
    label.red,
  );
});

it("filters thousands of pages without delay", async () => {
  const many = await place("project", "Viele", "member");
  const label = randomUUID();
  admin(`INSERT INTO app.label (id, workspace_id, name, position, color)
  VALUES ('${label}', '${ws.own}', 'Selten', 90, 'gray');
BEGIN;
INSERT INTO app.page (id, workspace_id, place_id, position, title)
  SELECT gen_random_uuid(), '${ws.own}', '${many}', n, 'Seltenes ' || n FROM generate_series(1, 5000) n;
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, '' FROM app.page WHERE place_id = '${many}';
INSERT INTO app.page_label (page_id, label_id, workspace_id)
  SELECT id, '${label}', workspace_id FROM app.page WHERE place_id = '${many}' AND position % 1000 = 0;
COMMIT;`);
  for (const path of [
    `/projects/${many}/pages?limit=100&label=${label}`,
    `/search?limit=100&kind=page&label=${label}`,
  ]) {
    const start = performance.now();
    const { data } = await get<Listing>(path);
    expect(performance.now() - start, path).toBeLessThan(3000);
    expect(data.map(({ title }) => title).sort(), path).toEqual(
      [1000, 2000, 3000, 4000, 5000].map((n) => `Seltenes ${n}`),
    );
  }
}, 120_000);
