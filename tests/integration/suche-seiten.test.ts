import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getSearchChoices } from "@/lib/search";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psqlSession, waitFor } from "./stack";
import {
  accounts,
  addLabel,
  addPage,
  addTask,
  as,
  find,
  places,
  setContent,
  setUp,
  sql,
  tearDown,
  titles,
  tokens,
  ws,
  type Name,
} from "./suche-daten";

vi.mock("@/lib/db", async () => import("./psql-db"));

// Pages in the search. What the worker derives from their content is stored with SQL here, except
// for the last part, which goes through the API and waits for the worker.

const text = (value: string) => ({ type: "text", text: value });
const block = (type: string, content?: object[], attrs?: object) => ({
  type,
  ...(attrs && { attrs }),
  ...(content && { content }),
});
const p = (...content: (string | object)[]) =>
  block(
    "paragraph",
    content.map((part) => (typeof part === "string" ? text(part) : part)),
  );
const h = (id: string, title: string, level = 1) =>
  block("heading", [text(title)], { id, level });

beforeAll(setUp);
afterAll(tearDown);

const only = async (q: string, who: Name = "editor", filter = {}) => {
  const { items } = await find(q, who, filter);
  expect(items, q).toHaveLength(1);
  return items[0]!;
};
const sectionOf = async (q: string) => (await only(q)).section;

describe("the text of a page", () => {
  const secret = "geheimtitel";
  let id = "";

  beforeAll(() => {
    id = addPage({
      title: "Ablauf",
      content: [
        p("Vorspann ", { ...text("Ange"), marks: [{ type: "bold" }] }, "bot"),
        h("kapa", "Rechnung stellen"),
        p("Mahnfrist beachten"),
        block("columns", [
          block("column", [h("kapinnen", "Spaltenkopf", 2), p("Linkswort")]),
          block("column", [p("Rechtswort")]),
        ]),
        p("Nachsatz"),
        h("kapb", "Anhang", 2),
        block("table", [
          block("tableRow", [
            block("tableHeader", [text("Kopfzelle")]),
            block("tableCell", [text("Datenzelle")]),
          ]),
        ]),
        block("details", [
          block("detailsSummary", [text("Klapptitel")]),
          block("detailsContent", [p("Klappinhalt")]),
        ]),
        block("callout", [p("Hinweiswort")], { kind: "note" }),
        block("bulletList", [block("listItem", [p("Listenwort")])]),
        block("codeBlock", [text("zeile\ncodewort")]),
        block("image", undefined, {
          file: randomUUID(),
          alt: "Altwort",
          caption: "Bildzeile",
        }),
        block("bookmark", undefined, {
          href: "https://example.org/x",
          title: "Lesestoff",
        }),
        // What none of these may bring into the index, even if a title is stored with it.
        block("bookmark", undefined, {
          kind: "page",
          target: randomUUID(),
          title: secret,
        }),
        block("bookmark", undefined, {
          href: `/workspaces/${ws.w1}/wissen/${places.t}/seiten/${randomUUID()}`,
          title: secret,
        }),
        block("bookmark", undefined, {
          href: `${new URL(baseUrl).origin}/workspaces/${ws.w1}/projekte/${places.b}`,
          title: secret,
        }),
        ...["file", "base"].map((type) =>
          block(type, undefined, { [type]: randomUUID(), title: secret }),
        ),
        p(
          "vor",
          block("reference", undefined, {
            kind: "task",
            target: randomUUID(),
            title: secret,
          }),
          "nach",
          block("mention", undefined, { account: randomUUID(), name: secret }),
        ),
        block("ausderzukunft", [p(secret)], { title: secret }),
      ],
    });
  });

  it.each([
    ["Vorspann", null],
    ["Angebot", null],
    ["Rechnung", "kapa"],
    ["Mahnfrist", "kapa"],
    ["Spaltenkopf", "kapinnen"],
    ["Linkswort", "kapinnen"],
    ["Rechtswort", "kapa"], // The other column is not below the heading in the first.
    ["Nachsatz", "kapa"],
    ["Kopfzelle", "kapb"],
    ["Datenzelle", "kapb"],
    ["Klapptitel", "kapb"],
    ["Klappinhalt", "kapb"],
    ["Hinweiswort", "kapb"],
    ["Listenwort", "kapb"],
    ["codewort", "kapb"],
    ["Altwort", "kapb"],
    ["Bildzeile", "kapb"],
    ["Lesestoff", "kapb"],
    ["nach", "kapb"],
  ])("is found by %s, with its section", async (word, section) => {
    const hit = await only(`=${word}`);
    expect(hit).toMatchObject({ kind: "page", id, title: "Ablauf" });
    expect(hit.section?.id ?? null).toBe(section);
    const { text: shown, matches } = hit.excerpt!;
    expect(shown.slice(...matches[0]!)).toBe(word);
  });

  it("holds no title of what it points to and nothing of unknown blocks", async () => {
    expect(await titles(secret)).toEqual([]);
    expect(await titles(`contains:${secret.slice(2, 8)}`)).toEqual([]);
  });

  it("shows an excerpt from the section it names, with the text of the heading", async () => {
    expect(await sectionOf("Mahnfrist")).toEqual({
      id: "kapa",
      text: "Rechnung stellen",
    });
    // Neither the text before the heading nor that of the next one.
    expect((await only("Mahnfrist")).excerpt!.text).toBe(
      "Rechnung stellen Mahnfrist beachten",
    );
    expect((await only("Linkswort")).excerpt!.text).toBe(
      "Spaltenkopf Linkswort",
    );
    expect((await only("Nachsatz")).excerpt!.text).toBe("Rechtswort Nachsatz");
    expect((await only("Nachsatz")).section!.text).toBe("Rechnung stellen");
  });

  it("names no section when only the title or nothing matches", async () => {
    expect((await only("Ablauf")).section).toBeNull();
    const [hit] = (await find("", "editor", { page: [id] })).items;
    expect(hit).toMatchObject({ id, section: null, path: [] });
  });

  it("keeps the position when composed characters shorten it", async () => {
    const page = addPage({
      title: "Zerlegt",
      content: [
        p("u\u0308".repeat(300)),
        h("weit", "Bu\u0308ro"),
        p("Fernwort"),
      ],
    });
    expect((await only("Fernwort")).section).toEqual({
      id: "weit",
      text: "Büro",
    });
    sql(`DELETE FROM app.page WHERE id = '${page}';`);
  });
});

describe("rights, path and filters", () => {
  const ids = {} as Record<
    "top" | "middle" | "leaf" | "beside" | "b" | "t" | "x",
    string
  >;
  beforeAll(() => {
    const content = [p("Fundwort")];
    ids.top = addPage({ title: "Oben", content });
    ids.middle = addPage({ title: "Mitte", below: ids.top, content });
    ids.leaf = addPage({ title: "Unten", below: ids.middle, content });
    ids.beside = addPage({ title: "Daneben", content });
    ids.b = addPage({ title: "Verborgen", in: "b", content });
    ids.t = addPage({ title: "Wissen", in: "t", content });
    ids.x = addPage({ title: "Fremd", in: "x", by: "outsider", content });
  });
  const inA = ["Daneben", "Mitte", "Oben", "Unten"];

  it.each<[Name | keyof typeof tokens, string[]]>([
    ["editor", [...inA, "Verborgen", "Wissen"]],
    ["viewer", [...inA, "Wissen"]],
    ["admin", inA],
    ["none", []],
    ["stranger", []],
    ["outsider", ["Fremd"]],
    ["onlyA", inA],
    ["onlyW2", []],
  ])("%s finds what lies in its places", async (who, expected) => {
    expect(await titles("Fundwort", who)).toEqual(expected);
    expect(await titles("contains:undwor", who)).toEqual(expected);
    expect((await find("Fundwort", who)).counts!.page).toEqual({
      count: expected.length,
      more: false,
    });
  });

  it("the path is read with the hit", async () => {
    const path = async () =>
      (await find("Fundwort", "viewer", { titleOnly: false })).items
        .find((hit) => hit.id === ids.leaf)!
        .path!.map(({ title }) => title);
    expect(await path()).toEqual(["Oben", "Mitte"]);
    // No entry of a page below is made again.
    const [before, after] = sql(`BEGIN;
SELECT xmin || ' ' || ctid FROM app.search_entry WHERE object_id = '${ids.leaf}';
UPDATE app.page SET title = 'Anders' WHERE id = '${ids.top}';
SELECT xmin || ' ' || ctid FROM app.search_entry WHERE object_id = '${ids.leaf}';
COMMIT;`).split("\n");
    expect(after).toBe(before);
    expect(await path()).toEqual(["Anders", "Mitte"]);
    sql(`UPDATE app.page SET title = 'Oben' WHERE id = '${ids.top}';`);
  });

  it("filters by a page with everything below it", async () => {
    const below = (page: string[], who: Name = "viewer", q = "Fundwort") =>
      titles(q, who, { page });
    expect(await below([ids.top])).toEqual(["Mitte", "Oben", "Unten"]);
    expect(await below([ids.middle, ids.beside])).toEqual([
      "Daneben",
      "Mitte",
      "Unten",
    ]);
    expect(await below([ids.leaf], "viewer", "")).toEqual(["Unten"]);
    // Below another page it counts there at once.
    sql(
      `UPDATE app.page SET parent_id = '${ids.beside}' WHERE id = '${ids.leaf}';`,
    );
    expect(await below([ids.top])).toEqual(["Mitte", "Oben"]);
    expect(await below([ids.beside])).toEqual(["Daneben", "Unten"]);
    sql(
      `UPDATE app.page SET parent_id = '${ids.middle}' WHERE id = '${ids.leaf}';`,
    );
  });

  const label = (page: string, id: string) =>
    sql(`INSERT INTO app.page_label (page_id, label_id, workspace_id)
  SELECT id, '${id}', workspace_id FROM app.page WHERE id = '${page}';`);
  const unlabel = (page: string) =>
    sql(`DELETE FROM app.page_label WHERE page_id = '${page}';`);
  /** A page type as it was before labels, the one without a label for null. */
  const addType = (name: string, of: string | null) => {
    const id = randomUUID();
    sql(`BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO app.page_type (id, workspace_id, name, position, label_id)
  VALUES ('${id}', '${ws.w1}', '${name}', 1, ${of ? `'${of}'` : "NULL"});
COMMIT;`);
    return id;
  };

  it("filters tasks and pages by label and by the type it once was", async () => {
    const red = addLabel("Rot");
    const foreign = addLabel("Fremd", "other");
    const plain = addType("Ohne", null);
    const former = addType("Rot", red);
    const task = addTask({ title: "Aufgabe", description: "Fundwort" });
    sql(
      `INSERT INTO app.task_label (task_id, label_id, workspace_id) VALUES ('${task}', '${red}', '${ws.w1}');`,
    );
    label(ids.top, red);
    label(ids.t, red);
    label(ids.b, red);
    label(ids.x, foreign);
    const of = (filter: object) => titles("Fundwort", "viewer", filter);

    expect(await of({ label: [red] })).toEqual(["Aufgabe", "Oben", "Wissen"]);
    // The hidden page does not count.
    expect(
      (await find("Fundwort", "viewer", { label: [red] })).counts!.page,
    ).toEqual({ count: 2, more: false });
    expect(await of({ pageType: [former] })).toEqual(["Oben", "Wissen"]);
    expect(await of({ pageType: [red] })).toEqual(["Oben", "Wissen"]);
    expect(await of({ pageType: [plain] })).toEqual([
      "Daneben",
      "Mitte",
      "Unten",
    ]);
    // A label is no status.
    expect(await of({ status: [red] })).toEqual([]);
    const hit = await only("Fundwort", "viewer", {
      page: [ids.top],
      label: [red],
    });
    expect(hit.labels).toEqual([{ id: red, name: "Rot" }]);
    expect(hit.pageType).toEqual({ id: former, name: "Rot" });
    expect(
      await only("Fundwort", "viewer", { page: [ids.leaf] }),
    ).toMatchObject({ labels: [], pageType: { id: plain, name: "Ohne" } });

    // Names are read with the hit, and another label counts at once.
    sql(`UPDATE app.label SET name = 'Signal' WHERE id = '${red}';`);
    unlabel(ids.top);
    label(ids.beside, red);
    expect(await of({ label: [red] })).toEqual([
      "Aufgabe",
      "Daneben",
      "Wissen",
    ]);
    expect(
      (await only("Fundwort", "viewer", { page: [ids.beside] })).labels,
    ).toEqual([{ id: red, name: "Signal" }]);

    const { labels } = await getSearchChoices(as("viewer"));
    expect(labels).toContainEqual({
      id: red,
      name: "Signal",
      active: true,
      workspaceId: ws.w1,
    });
    expect(labels.some(({ id }) => id === foreign)).toBe(false);

    // A hidden page, one in the trash and a label of others are like ones that do not exist.
    const unknown = randomUUID();
    const gone = addPage({ title: "Weg", content: [p("Fundwort")] });
    sql(`UPDATE app.page SET deleted_at = now() WHERE id = '${gone}';`);
    for (const page of [ids.b, ids.x, gone, "nonsense"]) {
      expect(await find("Fundwort", "viewer", { page: [page] }), page).toEqual(
        await find("Fundwort", "viewer", { page: [unknown] }),
      );
    }
    for (const name of ["label", "pageType"]) {
      const found = await find("Fundwort", "viewer", { [name]: [foreign] });
      expect(found, name).toEqual(
        await find("Fundwort", "viewer", { [name]: [unknown] }),
      );
      expect(found.items, name).toEqual([]);
    }
  });

  it("a page that is only shared tells no label and matches no filter for one", async () => {
    const blue = addLabel("Blau");
    const plain = addType("Schlicht", null);
    const shared = addPage({
      title: "Geteilt",
      in: "b",
      content: [p("Teilwort")],
      labels: [blue],
    });
    const bare = addPage({
      title: "Geteilt ohne",
      in: "b",
      content: [p("Teilwort")],
    });
    for (const page of [shared, bare]) {
      sql(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id)
  SELECT '${randomUUID()}', '${page}', '${places.b}', '${ws.w1}', '${accounts.viewer}', id
    FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer';`);
    }
    const found = (await find("Teilwort", "viewer")).items;
    expect(found.map(({ title }) => title).sort()).toEqual([
      "Geteilt",
      "Geteilt ohne",
    ]);
    for (const hit of found) {
      expect(hit).toMatchObject({ labels: null, pageType: null, place: null });
    }
    for (const filter of [
      { label: [blue] },
      { label: [blue], shared: true },
      { pageType: [blue] },
      { pageType: [plain] },
    ]) {
      const result = await find("Teilwort", "viewer", filter);
      expect(result.items, JSON.stringify(filter)).toEqual([]);
      expect(result.counts!.page.count).toBe(0);
    }
    expect(await titles("Teilwort", "editor", { label: [blue] })).toEqual([
      "Geteilt",
    ]);
  });

  it("the trash takes a page out at once, also above and below others", async () => {
    sql(`UPDATE app.page SET deleted_at = now() WHERE id = '${ids.middle}';`);
    expect(await titles("Fundwort", "admin", { kind: ["page"] })).toEqual([
      "Daneben",
      "Oben",
      "Unten",
    ]);
    const leaf = await only("Fundwort", "admin", { page: [ids.leaf] });
    expect(leaf.path).toEqual([]);
    expect(await titles("Fundwort", "admin", { page: [ids.top] })).toEqual([
      "Oben",
    ]);
    sql(`UPDATE app.page SET deleted_at = NULL WHERE id = '${ids.middle}';`);
    expect(await titles("Fundwort", "admin", { page: [ids.top] })).toEqual([
      "Mitte",
      "Oben",
      "Unten",
    ]);
  });

  it("the database shows sections only with their entries", () => {
    const count = (who: Name) =>
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT set_config('buketz.acting_account', '${accounts[who]}', true) \\g /dev/null
SELECT count(*) FROM app.search_section WHERE object_id IN ('${ids.top}', '${ids.b}', '${ids.x}');
COMMIT;`,
      );
    expect(count("editor")).toBe("2");
    expect(count("viewer")).toBe("1");
    expect(count("stranger")).toBe("0");
    expect(count("outsider")).toBe("1");
    expect(
      psqlSession("buketz_app", "DELETE FROM app.search_section;"),
    ).toContain("permission denied");
  });
});

describe("person and time", () => {
  it("are those of the last change of title or content, only with the history", async () => {
    addPage({
      title: "Zeitseite",
      changedAt: "2026-05-01T08:00:00Z",
      content: [p("Zeitwort")],
      contentBy: "viewer",
      contentAt: "2026-05-03T09:30:00.123Z",
    });
    addPage({
      title: "Titelseite",
      byToken: "onlyA",
      changedAt: "2026-05-04T08:00:00Z",
      content: [p("Zeitwort")],
      contentBy: "viewer",
      contentAt: "2026-05-03T09:30:00Z",
    });
    const hits = async (who: Name) =>
      Object.fromEntries(
        (await find("Zeitwort", who)).items.map((hit) => [hit.title, hit]),
      );
    const editor = await hits("editor");
    expect(editor.Zeitseite).toMatchObject({
      updatedOn: "2026-05-03",
      updatedAt: "2026-05-03T09:30:00.123Z",
      person: { type: "account", account: { id: accounts.viewer } },
    });
    expect(editor.Titelseite).toMatchObject({
      updatedAt: "2026-05-04T08:00:00.000Z",
      person: { type: "agent", tokenName: "nur a" },
    });
    const viewer = await hits("viewer");
    for (const title of ["Zeitseite", "Titelseite"]) {
      expect(viewer[title]).toMatchObject({ updatedAt: null, person: null });
    }
    expect(viewer.Zeitseite!.updatedOn).toBe("2026-05-03");
    const by = (who: Name) =>
      titles("Zeitwort", who, { person: [accounts.viewer] });
    expect(await by("editor")).toEqual(["Zeitseite"]);
    expect(await by("viewer")).toEqual([]);

    sql(
      `UPDATE app.agent SET name = 'umbenannt' WHERE id = (SELECT agent_id FROM app.api_token WHERE id = '${tokens.onlyA}');`,
    );
    expect((await hits("editor")).Titelseite!.person).toMatchObject({
      tokenName: "umbenannt",
    });
    sql(
      `UPDATE app.agent SET name = 'nur a' WHERE id = (SELECT agent_id FROM app.api_token WHERE id = '${tokens.onlyA}');`,
    );
  });
});

describe("the entries", () => {
  it("follow new content and are what a rebuild makes", async () => {
    const id = addPage({
      title: "Folge",
      content: [h("alt", "Kopf"), p("Folgewort")],
    });
    expect((await sectionOf("Folgewort"))!.id).toBe("alt");
    // The same text in other blocks.
    sql(setContent(id, [p("Kopf"), p("Folgewort")]));
    expect(await sectionOf("Folgewort")).toBeNull();
    sql(setContent(id, [p("Neuwort")]));
    expect(await titles("=Folgewort")).toEqual([]);
    expect(await titles("=Neuwort")).toEqual(["Folge"]);

    const state = () =>
      sql(`SELECT md5(string_agg(e::text || coalesce(s::text, ''), ';' ORDER BY e.object_id)), count(*)
  FROM app.search_entry e LEFT JOIN app.search_section s USING (kind, object_id)
 WHERE e.kind = 'page' AND e.workspace_id = '${ws.w1}';`);
    const before = state();
    expect(before).not.toMatch(/\|0$/);
    sql("SELECT app.search_index('page', NULL);");
    expect(state()).toBe(before);
    sql(`DELETE FROM app.page WHERE id = '${id}';`);
    expect(await titles("=Neuwort")).toEqual([]);
  });
});

describe("over the API", () => {
  const run = randomBytes(4).toString("hex");
  const token = {
    editor: createApiTokenValue(),
    viewer: createApiTokenValue(),
  };
  type Who = keyof typeof token;
  const names = Object.keys(token) as Who[];
  const call = async <T = { id: string; version: number }>(
    method: string,
    path: string,
    body?: object,
    who: Who = "editor",
  ): Promise<T> => {
    const response = await fetch(new URL(`/api/v1/${path}`, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${token[who].token}`,
        ...(method !== "GET" && {
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        }),
      },
      body: body && JSON.stringify(body),
    });
    const answer = await response.json();
    expect(response.status, JSON.stringify(answer)).toBeLessThan(300);
    return answer;
  };
  type Hit = {
    id: string;
    title: string;
    section: { id: string; text: string } | null;
    path: { id: string; title: string }[];
  };
  const hits = async (q: string, who: Who = "editor", more = "") =>
    (
      await call<{ data: Hit[] }>(
        "GET",
        `search?q=${encodeURIComponent(q)}${more}`,
        undefined,
        who,
      )
    ).data;
  const found = async (q: string, who?: Who, more?: string) =>
    (await hits(q, who, more)).map(({ title }) => title).sort();
  /** The worker follows the content of a page ten seconds after its last change. */
  const followed = async (q: string) => {
    const data = await waitFor(
      () => hits(q),
      (list) => list.length > 0,
      60_000,
      500,
    );
    expect(data, q).toHaveLength(1);
    return data[0]!;
  };
  const create = (
    title: string,
    content: string,
    parentId?: string,
    labels?: string[],
  ) =>
    call("POST", `projects/${places.a}/pages`, {
      title,
      content,
      parentId,
      labels,
    });
  const trash = async (page: { id: string; version: number }) => {
    const response = await fetch(new URL(`/api/v1/pages/${page.id}`, baseUrl), {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token.editor.token}`,
        "Idempotency-Key": randomUUID(),
        "If-Match": `"${page.version}"`,
      },
    });
    expect(response.status, await response.text()).toBe(200);
  };

  beforeAll(() => {
    sql(`INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${accounts[n]}', 'seiten ${n} ${run}', '${token[n].hash}', '${token[n].displayPrefix}')`).join(",")};`);
  });
  afterAll(() => {
    sql(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE name LIKE 'seiten % ${run}');
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.w1}');`);
  });

  it("finds the written text in its section and follows title, place and trash at once", async () => {
    const hidden = addTask({ title: "Kronjuwelen", in: ["b"] });
    const parent = await create("Mappe", "");
    const page = await create(
      "Reiseplan",
      `Einleitung\n\n## Kosten\n\n| Posten | Betrag |\n| --- | --- |\n| Fahrkarte | 40 |\n\n::::columns\n\n:::column\nSpaltenfund\n:::\n\n:::column\nx\n:::\n\n::::\n\nSiehe :ref[Kronjuwelen]{task="${hidden}"}\n`,
      parent.id,
    );
    // The title needs no worker.
    expect(await found("Reiseplan", "viewer")).toEqual(["Reiseplan"]);
    const hit = await followed("Fahrkarte");
    expect(hit).toMatchObject({
      id: page.id,
      section: { text: "Kosten" },
      path: [{ id: parent.id, title: "Mappe" }],
    });
    const { content } = await call<{
      content: { type: string; attrs?: { id: string } }[];
    }>("GET", `pages/${page.id}/content?format=json`);
    expect(hit.section!.id).toBe(
      content.find((node) => node.type === "heading")!.attrs!.id,
    );
    expect((await hits("Spaltenfund"))[0]!.section).toEqual(hit.section);
    // The page does not tell the title of the task, which only shows as itself.
    expect(await found("Kronjuwelen", "viewer")).toEqual([]);
    expect(await found("Kronjuwelen")).toEqual(["Kronjuwelen"]);

    const renamed = await call("PATCH", `pages/${page.id}`, {
      version: page.version,
      title: "Fahrplan",
    });
    expect(await found("Reiseplan")).toEqual([]);
    expect(await found("Fahrkarte", "viewer")).toEqual(["Fahrplan"]);

    // Only who sees the new place finds it there.
    await call("PUT", `pages/${page.id}/place`, {
      version: renamed.version,
      projectId: places.b,
    });
    expect(await found("Fahrkarte", "viewer")).toEqual([]);
    expect((await hits("Fahrkarte"))[0]).toMatchObject({ path: [] });
    expect(await found("Fahrkarte", "editor", `&place=${places.b}`)).toEqual([
      "Fahrplan",
    ]);

    await trash(renamed);
    expect(await found("Fahrkarte")).toEqual([]);
    expect(await found("Fahrplan")).toEqual([]);
    await call("POST", `pages/${page.id}/restore`, {
      version: renamed.version,
      projectId: places.a,
    });
    expect(await found("Fahrkarte", "viewer")).toEqual(["Fahrplan"]);
  });

  it("filters by label and follows another label at once", async () => {
    const green = addLabel("Grün");
    const page = await create("Etikettseite", "", undefined, [green]);
    const query = `&label=${green}`;
    expect(await found("", "viewer", query)).toEqual(["Etikettseite"]);
    expect(
      (await hits("Etikettseite", "viewer", "&fields=id,title,labels"))[0],
    ).toMatchObject({ labels: [{ id: green, name: "Grün" }] });
    await call("PATCH", `pages/${page.id}`, {
      version: page.version,
      labels: [],
    });
    expect(await found("", "viewer", query)).toEqual([]);
  });

  it("finds what was written right before the page went into the trash and came back", async () => {
    const page = await create("Kurz weg", "Spurwort");
    await trash(page);
    // The job meets the page in the trash.
    const jobs = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.job WHERE type = 'page_content' AND key = '${page.id}' AND status <> 'done';`,
        ),
      (count) => count === "0",
      60_000,
      1000,
    );
    expect(jobs).toBe("0");
    await call("POST", `pages/${page.id}/restore`, { version: page.version });
    expect((await followed("Spurwort")).id).toBe(page.id);
  });
});
