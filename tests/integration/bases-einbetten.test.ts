import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  loadChoices,
  loadEmbedded,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/load";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBasePageView,
  changeBaseView,
  createBasePageView,
  createBaseTable,
  createBaseView,
  listBaseFields,
  resolveBasePageView,
  resolveShownBase,
  writeBaseEntries,
  type BasePageView,
} from "@/lib/bases";
import type { PageArchiveManifest } from "@/lib/export/page-format";
import { getPagesShowingBase, listLinks } from "@/lib/links";
import { findLinkTargets } from "@/lib/links/targets";
import { publish } from "@/lib/shares";
import { listChanges } from "@/lib/sync";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  team,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, waitFor } from "./stack";
import { unpacked } from "./unpacked";

// A base that a page shows. The page lies in the teamspace of the team. The base is one that the
// member manages and the friend reads, who does not see the page. Everybody else learns from the page
// that there is a block, and not a word more, on none of the ways a page is read.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const NAME = `Lager${run}`;
const TABLE = `Artikel${run}`;
const ENTRY = `Schraube${run}`;
const NO_ACCESS = "Keine Berechtigung";
const base: string = randomUUID();
let table: string;
let second: string;
let field: string;
let page: Doc;
let view: BasePageView;

const embed = (id = base, shown?: string) =>
  `::base[x]{base="${id}"${shown ? ` view="${shown}"` : ""}}`;
const create = (title: string, content: string, who: Name = "member") =>
  call(
    who,
    "POST",
    `/teamspaces/${team.teamspace}/pages`,
    newPage(title, content),
  );
async function contentOf(id: string, who: Name, format = "markdown") {
  const response = await call(
    who,
    "GET",
    `/pages/${id}/content?format=${format}`,
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return { text, revision: response.headers.get("etag")! };
}
const put = (id: string, who: Name, revision: string, content: string) =>
  call(who, "PUT", `/pages/${id}/content`, content, {
    "Content-Type": "text/markdown",
    "If-Match": revision,
  });
const secrets = () => [NAME, TABLE, ENTRY, base, table, field, view.id];
const leaksIn = (text: string) => secrets().filter((it) => text.includes(it));
/** Markdown and JSON are sent back to change the page, so they keep what a block names. */
const leaksBesideBlock = (text: string) =>
  leaksIn(text).filter((it) => it !== base && it !== view.id);
const followed = async (id: string) =>
  expect(
    await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.job WHERE type = 'page_content' AND key = '${id}' AND status IN ('queued', 'running')`,
        ),
      (count) => count === "0",
      60_000,
      200,
    ),
  ).toBe("0");
const sorted = (by = field, descending = true) => ({
  sort: [{ fieldId: by, descending }],
});
function done<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as Extract<T, { status: S }>;
}
const make = (who: Name, at = page.id, options: object = sorted()) =>
  createBasePageView(actor(who), at, {
    baseId: base,
    tableId: table,
    presentation: "table",
    options,
  });
const shown = (who: Name | Actor, viewId?: string, at = page.id, id = base) =>
  resolveShownBase(typeof who === "string" ? actor(who) : who, at, {
    baseId: id,
    viewId,
  });
const pagesOf = async (who: Name, id = base) => {
  const found = await getPagesShowingBase(actor(who), id);
  return found && { ids: found.entries.map((it) => it.id), ...found };
};

beforeAll(async () => {
  setUp();
  admin(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', '${NAME}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.member}', ${role("project_manager")}),
  ('${base}', '${ws.own}', 'base', '${ids.friend}', ${role("project_viewer")});`);
  const newTable = async (name: string) =>
    done(await createBaseTable(actor("member"), base, { name }), "created")
      .table.id;
  table = await newTable(TABLE);
  second = await newTable("Zweite");
  const fields = await listBaseFields(actor("member"), base, table, {
    limit: 1,
    after: null,
  });
  field = fields!.items[0]!.id;
  done(
    await writeBaseEntries(actor("member"), base, table, [
      { values: { [field]: ENTRY } },
    ]),
    "written",
  );
  page = await ok(create("Mit Base", "Davor"), 201);
  view = done(await make("member"), "created").view;
  const { revision } = await contentOf(page.id, "member");
  await ok(
    put(page.id, "member", revision, `Davor\n\n${embed(base, view.id)}`),
  );
  await followed(page.id);
});
afterAll(tearDown);

describe("a base on a page", () => {
  it("is named to who may see it, and its entries are never in the content", async () => {
    const { text } = await contentOf(page.id, "member");
    expect(text).toMatch(
      new RegExp(
        `^::base\\[${NAME}\\]\\{#\\w+ base="${base}" view="${view.id}"\\}$`,
        "m",
      ),
    );
    const { text: html } = await contentOf(page.id, "member", "html");
    expect(html).toContain(`href="/workspaces/${ws.own}/bases/${base}"`);
    expect(html).toContain(NAME);
    for (const said of [text, html]) expect(said).not.toContain(ENTRY);
  });

  it("tells who does not see it nothing, and nobody else reads the page", async () => {
    for (const who of ["colleague", "admin"] as const) {
      for (const format of ["markdown", "html", "json"]) {
        const { text } = await contentOf(page.id, who, format);
        expect(
          format === "html" ? leaksIn(text) : leaksBesideBlock(text),
          `${who} ${format}`,
        ).toEqual([]);
        expect(text).toContain(format === "json" ? '"base"' : NO_ACCESS);
      }
      expect(await shown(who, view.id)).toBeNull();
      expect(await shown(who, view.id, page.id, randomUUID())).toBeNull();
    }
    for (const who of ["guest", "outsider", "instance"] as const) {
      const response = await call(who, "GET", `/pages/${page.id}/content`);
      expect(response.status, who).toBe(404);
      expect(await shown(who, view.id), who).toBeNull();
    }
  });

  it("stays with its view when an agent edits the page that does not see it", async () => {
    const { text, revision } = await contentOf(page.id, "colleague");
    await ok(
      put(page.id, "colleague", revision, text.replace("Davor", "Vorher")),
    );
    const { text: after } = await contentOf(page.id, "member");
    expect(after).toContain("Vorher");
    expect(after).toContain(`base="${base}" view="${view.id}"`);
  });

  it("is embedded only by who sees it, and refused like one that does not exist", async () => {
    const refusal = async (id: string) => {
      const answer = await create("Neu", embed(id), "colleague");
      expect(answer.status).toBe(400);
      return (await answer.text()).replaceAll(id, "ID");
    };
    expect(await refusal(base)).toEqual(await refusal(randomUUID()));

    const found = async (who: Name, text: string) =>
      (
        await findLinkTargets(
          actor(who),
          { kind: "page", id: page.id },
          { text, kinds: ["base"], browse: true },
        )
      )?.map(({ kind, id, restricted }) => ({ kind, id, restricted }));
    expect(await found("member", NAME)).toEqual([
      { kind: "base", id: base, restricted: true },
    ]);
    expect((await found("member", ""))!.map(({ id }) => id)).toEqual(
      expect.arrayContaining([base, team.base]),
    );
    expect(await found("colleague", NAME)).toEqual([]);
    expect(await found("outsider", "")).toBeUndefined();
  });

  it("names the pages that show it, as far as the reader sees them", async () => {
    expect(await pagesOf("member")).toMatchObject({
      ids: [page.id],
      entries: [{ kind: "page", place: { id: team.teamspace } }],
      hidden: 0,
      more: false,
    });
    expect(await pagesOf("friend")).toMatchObject({ ids: [], hidden: 1 });
    for (const who of ["colleague", "admin", "guest", "outsider"] as const) {
      expect(await pagesOf(who), who).toBeNull();
    }
    // The links of the page stay what they were.
    expect(
      await listLinks(actor("member"), "page", page.id, {
        limit: 10,
        after: null,
      }),
    ).toMatchObject({ items: [], hidden: 0 });
    for (const [who, count] of [
      ["member", 1],
      ["friend", 0],
      ["colleague", 0],
      ["outsider", 0],
    ] as const) {
      expect(
        acting(
          who,
          `SELECT count(*) FROM app.page_base_usage WHERE base_id = '${base}';`,
        ).trim(),
        who,
      ).toBe(String(count));
    }
  });
});

describe("what a block shows", () => {
  it("is the first table without a view", async () => {
    expect(await shown("member")).toEqual({
      base: {
        id: base,
        workspaceId: ws.own,
        name: NAME,
        symbol: null,
        archived: false,
      },
      table: { id: table, name: TABLE },
      view: expect.objectContaining({
        kind: "default",
        id: null,
        presentation: "table",
        ignored: [],
        options: expect.objectContaining({ sort: [], fields: null }),
      }),
      viewUnavailable: false,
      canEdit: true,
      canChangeView: true,
    });
  });

  it("is the view of the place, by the rights of the reader", async () => {
    expect(await shown("member", view.id)).toMatchObject({
      view: { kind: "page", id: view.id, options: sorted() },
      viewUnavailable: false,
    });
    // Sees the base, but not the page.
    expect(await shown("friend", view.id)).toMatchObject({
      view: { kind: "page" },
      canEdit: false,
      canChangeView: false,
    });
    expect(JSON.stringify(await shown("friend", view.id))).not.toContain(
      page.id,
    );
  });

  it("comes with the entries for who sees the base, and with nothing for all others", async () => {
    const load = (who: Name, query: string | null = null) =>
      loadEmbedded(
        actor(who),
        page.id,
        { baseId: base, viewId: view.id },
        query,
      );
    for (const [who, canEdit] of [
      ["member", true],
      ["friend", false],
    ] as const) {
      const found = await load(who);
      expect(found, who).toMatchObject({
        canEdit,
        canChangeView: canEdit,
        shown: { options: sorted(), missing: [], presentation: "table" },
      });
      expect(JSON.stringify(found!.shown!.first), who).toContain(ENTRY);
      expect((await loadChoices(actor(who), base))!.tables).toMatchObject([
        { id: table, name: TABLE },
        { id: second },
      ]);
    }
    // In place of what the view holds, without a change of it.
    const other = await load(
      "friend",
      `?darstellung=liste&filter=${encodeURIComponent(JSON.stringify(["all", [field, "eq", "x"]]))}`,
    );
    expect(other!.shown).toMatchObject({
      presentation: "list",
      options: { sort: [] },
      first: { stand: { count: 0 } },
    });
    expect((await load("friend"))!.shown!.options).toMatchObject(sorted());

    for (const who of ["colleague", "admin", "guest", "outsider"] as const) {
      expect(await load(who), who).toBeNull();
      expect(await load(who, ""), who).toBeNull();
      expect(await loadChoices(actor(who), base), who).toBeNull();
    }
  });

  it("is a saved view, or the first table where the reader does not see it", async () => {
    const saved = done(
      await createBaseView(actor("member"), base, second, {
        name: "Meine",
        presentation: "list",
        options: {},
      }),
      "created",
    ).view;
    const named = {
      table: { id: second },
      view: { kind: "saved", name: "Meine", presentation: "list" },
      viewUnavailable: false,
    };
    const fallback = {
      table: { id: table },
      view: { kind: "default", id: null, name: null },
      viewUnavailable: true,
    };
    expect(await shown("member", saved.id)).toMatchObject(named);
    // Personal, unknown and no id at all are the same.
    const hidden = await shown("friend", saved.id);
    expect(hidden).toMatchObject(fallback);
    expect(await shown("friend", randomUUID())).toEqual(hidden);
    expect(await shown("friend", "x")).toEqual(hidden);
    done(
      await changeBaseView(actor("member"), base, second, saved.id, {
        version: saved.version,
        shared: true,
      }),
      "changed",
    );
    expect(await shown("friend", saved.id)).toMatchObject(named);
    // A view of another base is none of this one.
    expect(await shown("member", saved.id, page.id, team.base)).toMatchObject({
      table: null,
      viewUnavailable: true,
    });
  });
});

describe("a view for one place", () => {
  it("is made only by who may edit the page and sees the base", async () => {
    const count = () =>
      sql(`SELECT count(*) FROM app.base_page_view WHERE base_id = '${base}'`);
    const before = count();
    for (const [who, status] of [
      ["colleague", "unknown_table"],
      ["admin", "forbidden"],
      ["friend", "not_found"],
      ["guest", "not_found"],
      ["outsider", "not_found"],
      ["instance", "not_found"],
    ] as const) {
      expect(await make(who), who).toEqual({ status });
      expect((await make(who, randomUUID())).status, who).toBe("not_found");
    }
    // Behind the operation row level security says the same.
    for (const who of ["colleague", "admin", "friend", "outsider"] as const) {
      expect(
        acting(
          who,
          `INSERT INTO app.base_page_view (workspace_id, base_id, table_id, page_id, presentation, options)
  VALUES ('${ws.own}', '${base}', '${table}', '${page.id}', 'table', '{}');`,
        ),
        who,
      ).toContain("row-level security");
    }
    expect(count()).toBe(before);
    expect(await make("member", page.id, sorted(randomUUID()))).toMatchObject({
      status: "invalid_options",
    });
  });

  it("is read by who sees page and base, and changed by who may edit the page", async () => {
    const get = (who: Name, id = view.id) =>
      call(who, "GET", `/pages/${page.id}/base-views/${id}`);
    const read = await ok(get("member"));
    expect(read).toMatchObject({
      id: view.id,
      ofPage: true,
      resolved: { options: sorted(), ignored: [] },
    });
    expect(Object.keys(read)).not.toContain("pageId");
    for (const who of [
      "colleague",
      "admin",
      "friend",
      "guest",
      "outsider",
    ] as const) {
      expect((await get(who)).status, who).toBe(404);
      expect(await resolveBasePageView(actor(who), page.id, view.id)).toBe(
        null,
      );
      const refused = await changeBasePageView(actor(who), page.id, view.id, {
        version: view.version,
        presentation: "list",
      });
      expect(refused, who).toEqual({
        status: who === "admin" ? "forbidden" : "not_found",
      });
      expect(
        acting(
          who,
          `UPDATE app.base_page_view SET presentation = 'list' WHERE id = '${view.id}' RETURNING 'written';`,
        ),
        who,
      ).not.toContain("written");
    }
  });

  it("changes on its version and tells only who sees the base", async () => {
    const position = async (who: Name) => {
      const list = await listChanges(actor(who), ws.own, {
        after: null,
        limit: 1,
      });
      return done(list, "ok").seq;
    };
    const after = await position("member");
    const patch = (body: object) =>
      call("member", "PATCH", `/pages/${page.id}/base-views/${view.id}`, body);
    const changed = await ok(
      patch({ version: view.version, options: sorted(field, false) }),
    );
    expect(changed).toMatchObject({ id: view.id, version: view.version + 1 });
    expect((await patch({ version: view.version, options: {} })).status).toBe(
      409,
    );
    const told = async (who: Name) =>
      done(
        await listChanges(actor(who), ws.own, { after, limit: 500 }),
        "ok",
      ).items.filter(({ id }) => id === view.id);
    for (const who of ["member", "friend"] as const) {
      expect(await told(who), who).toEqual([
        expect.objectContaining({
          type: "base_page_view",
          baseId: base,
          kind: "upsert",
          version: changed.version,
        }),
      ]);
    }
    for (const who of ["colleague", "admin", "guest"] as const) {
      expect(await told(who), who).toEqual([]);
    }
    view = changed as unknown as BasePageView;
  });

  it("is written completely by an agent", async () => {
    const own = await ok(create("Vom Agenten", "Text"), 201);
    const key = { "Idempotency-Key": randomUUID() };
    const body = {
      baseId: base,
      tableId: second,
      presentation: "list",
      options: {},
    };
    const post = () =>
      ok(call("member", "POST", `/pages/${own.id}/base-views`, body, key), 201);
    const made = await post();
    expect(await post()).toEqual(made);
    const { revision } = await contentOf(own.id, "member");
    await ok(put(own.id, "member", revision, embed(base, made.id)));
    expect((await contentOf(own.id, "member")).text).toContain(
      `view="${made.id}"`,
    );
    expect(await shown("member", made.id, own.id)).toMatchObject({
      table: { id: second },
      view: { kind: "page", presentation: "list" },
    });
  });
});

describe("a page with a base that is copied or moved", () => {
  it("shows the same view, and a change in the copy leaves the original", async () => {
    const { text } = await contentOf(page.id, "member");
    const copy = await ok(create("Kopie", text), 201);
    expect((await contentOf(copy.id, "member")).text).toContain(
      `view="${view.id}"`,
    );
    expect(await shown("member", view.id, copy.id)).toMatchObject({
      view: { id: view.id },
      canChangeView: true,
    });
    const response = await call(
      "member",
      "PATCH",
      `/pages/${copy.id}/base-views/${view.id}`,
      { version: view.version, presentation: "list" },
    );
    const made = await ok(Promise.resolve(response), 201);
    expect(made).toMatchObject({ ofPage: true, presentation: "list" });
    expect(made.id).not.toBe(view.id);
    expect(await shown("member", view.id)).toMatchObject({
      view: { version: view.version, presentation: "table" },
    });
  });

  it("keeps block and view, and the view outlives its page", async () => {
    const own = await ok(create("Zieht um", "Text"), 201);
    const mine = done(await make("member", own.id), "created").view;
    const { revision } = await contentOf(own.id, "member");
    await ok(put(own.id, "member", revision, embed(base, mine.id)));
    const { version } = await ok(call("member", "GET", `/pages/${own.id}`));
    await ok(
      call("member", "PUT", `/pages/${own.id}/place`, {
        version,
        projectId: team.project,
      }),
    );
    await followed(own.id);
    expect((await contentOf(own.id, "member")).text).toContain(mine.id);
    expect(
      done(
        await changeBasePageView(actor("member"), own.id, mine.id, {
          version: mine.version,
          presentation: "list",
        }),
        "changed",
      ).view.id,
    ).toBe(mine.id);
    expect((await pagesOf("member"))!.ids).toContain(own.id);

    sql(`DELETE FROM app.page WHERE id = '${own.id}'`);
    expect(await shown("member", mine.id)).toMatchObject({
      view: { id: mine.id, presentation: "list" },
    });
    expect((await pagesOf("member"))!.ids).not.toContain(own.id);
    // It belongs to no page any more.
    expect(
      await changeBasePageView(actor("member"), page.id, mine.id, {
        version: mine.version + 1,
        presentation: "table",
      }),
    ).toMatchObject({ status: "created" });
  });
});

describe("a page with a base that leaves the workspace", () => {
  it("names the base to who sees it, and none of its entries", async () => {
    const archiveOf = async (who: Name) => {
      const response = await call(
        who,
        "GET",
        `/pages/${page.id}/export/archive`,
      );
      expect(response.status).toBe(200);
      const entries = await unpacked(Buffer.from(await response.arrayBuffer()));
      return {
        html: entries.get("pages/page-1/page.html")!.toString(),
        manifest: JSON.parse(
          entries.get("manifest.json")!.toString(),
        ) as PageArchiveManifest,
        everything: [...entries.values()].map(String).join("\n"),
      };
    };
    const own = await archiveOf("member");
    expect(own.html).toContain(NAME);
    expect(leaksIn(own.everything)).toEqual([NAME]);
    expect(own.manifest.outside).toEqual([
      { id: "outside-1", kind: "base", title: NAME },
    ]);
    const other = await archiveOf("colleague");
    expect(leaksIn(other.everything)).toEqual([]);
    expect(other.html).toContain(NO_ACCESS);
    expect(other.manifest).toMatchObject({ outside: [], hiddenReferences: 1 });
  });

  it("hides it on a public page, for who is signed in as well", async () => {
    const result = await publish(actor("owner"), { kind: "page", id: page.id });
    if (result.status !== "published") throw new Error(result.status);
    await followed(page.id);
    for (const who of [undefined, "member"] as const) {
      const response = await fetch(new URL(result.share.path, baseUrl), {
        headers: {
          "X-Forwarded-For": "10.78.3.5",
          ...(who && { Authorization: `Bearer ${tokens[who].token}` }),
        },
      });
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(html).toContain("Nicht öffentlich");
      expect(leaksIn(html)).toEqual([]);
    }
  });

  it("shows it on a shared page only to who sees the base itself", async () => {
    admin(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id) VALUES
  ('${randomUUID()}', '${page.id}', '${team.teamspace}', '${ws.own}', '${ids.guest}', ${role("project_editor")}),
  ('${randomUUID()}', '${page.id}', '${team.teamspace}', '${ws.own}', '${ids.friend}', ${role("project_viewer")});`);
    const at = `/shared-pages/${page.id}/content`;
    const read = async (who: Name, format: string) => {
      const response = await call(who, "GET", `${at}?format=${format}`);
      expect(response.status).toBe(200);
      return {
        text: await response.text(),
        revision: response.headers.get("etag")!,
      };
    };
    expect((await read("friend", "html")).text).toContain(NAME);
    expect(leaksIn((await read("guest", "html")).text)).toEqual([]);
    const { text, revision } = await read("guest", "markdown");
    expect(leaksIn(text)).toEqual([]);
    expect(await shown("guest", view.id)).toBeNull();
    // What was hidden comes back as it was, the view included.
    await ok(
      call("guest", "PUT", at, text.replace("Vorher", "Vom Gast"), {
        "Content-Type": "text/markdown",
        "If-Match": revision,
      }),
    );
    const { text: after } = await contentOf(page.id, "member");
    expect(after).toContain("Vom Gast");
    expect(after).toContain(`base="${base}" view="${view.id}"`);
  });
});

describe("a base that goes away", () => {
  it("is hidden in the trash, comes back with its views and is told as deleted for good", async () => {
    const html = async () => (await contentOf(page.id, "member", "html")).text;
    sql(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${base}', '${ws.own}', 'base')`,
    );
    expect(await html()).toContain(NO_ACCESS);
    expect(leaksIn(await html())).toEqual([]);
    expect(await shown("member", view.id)).toBeNull();
    expect(await pagesOf("member")).toBeNull();
    expect(await make("member")).toEqual({ status: "unknown_table" });
    sql(`DELETE FROM app.trashed_place WHERE place_id = '${base}'`);
    expect(await html()).toContain(NAME);
    expect(await shown("member", view.id)).toMatchObject({
      view: { id: view.id },
    });

    // Its table alone.
    const setTrash = (at: string) =>
      admin(
        `UPDATE app.base_table_with_trash SET deleted_at = ${at} WHERE id = '${table}';`,
      );
    setTrash("now()");
    expect(await shown("member", view.id)).toMatchObject({
      table: { id: second },
      view: { kind: "default" },
      viewUnavailable: true,
    });
    setTrash("NULL");
    expect(await shown("member", view.id)).toMatchObject({
      view: { id: view.id },
    });

    sql(`DELETE FROM app.base WHERE id = '${base}'`);
    expect(await html()).toContain("Gelöscht");
    expect(leaksIn(await html())).toEqual([]);
    expect(
      sql(`SELECT count(*) FROM app.base_page_view WHERE base_id = '${base}'`),
    ).toBe("0");
  });
});
