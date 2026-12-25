import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseApp,
  createBaseApp,
  deleteBaseApp,
  getBaseApp,
  getBaseAppDraft,
  listBaseApps,
  listBaseAppVersions,
  openBaseApp,
  publishBaseApp,
  restoreBaseApp,
  saveBaseAppDraft,
  type BaseApp,
} from "@/lib/apps";
import { EMPTY_APP, type AppDocument } from "@/lib/apps/format";
import {
  changeBase,
  changeBaseView,
  createBaseView,
  getBase,
  getBaseField,
  getBaseTable,
  listBaseTrash,
  previewBaseEntriesDeletion,
  previewBaseFieldDeletion,
  previewBaseTableDeletion,
  type BaseTrashCursor,
} from "@/lib/bases";
import { createBlockId } from "@/lib/pages/format/ids";
import { deletePlace, restorePlace } from "@/lib/places";
import { search } from "@/lib/search";
import { listChanges } from "@/lib/sync";
import {
  acting,
  actor,
  addEntry,
  addField,
  admin,
  got,
  ids,
  manager,
  newBase,
  newTable,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
  type Table,
} from "./bases-papierkorb-daten";
import { psql, waitFor } from "./stack";

// Apps of a base in its trash, in the search and in what a deletion tells before it happens. Whoever does not
// manage the base learns nowhere of one that is not published.
vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(setUp);
afterAll(tearDown);

const NOT_FOUND = { status: "not_found" };
const FORBIDDEN = { status: "forbidden" };
/** Members of the base, then a member of the workspace, a foreign account and one of another workspace. */
const WITHOUT_MANAGING = ["editor", "reader"] as const;
const WITHOUT_ACCESS = ["plain", "stranger", "outsider"] as const;
const all = { limit: 100, after: null };

const cellar = () => newBase("Keller", { editor: "editor", reader: "viewer" });
const create = async (base: string, name: string, document?: AppDocument) =>
  got(await createBaseApp(manager, base, { name, document }), "created").app;
const publish = async (app: BaseApp, version = 1) =>
  got(
    await publishBaseApp(manager, app.baseId, app.id, { version }),
    "published",
  ).app;
const published = async (base: string, name: string, document?: AppDocument) =>
  publish(await create(base, name, document));
/** As it is now. */
const current = async (app: BaseApp) =>
  (await getBaseApp(manager, app.baseId, app.id))!;
const remove = async (app: BaseApp) => {
  const { version } = (await current(app)).management!;
  return got(
    await deleteBaseApp(manager, app.baseId, app.id, version),
    "deleted",
  ).app;
};
const listed = async (base: string, who: Name = "manager") =>
  (await listBaseApps(actor(who), base, all))?.items.map(({ id }) => id);
const trashed = async (base: string, who: Name = "manager") =>
  got(await listBaseTrash(actor(who), base, { ...all, kinds: ["app"] }), "ok")
    .items;
const cursor = async () =>
  got(await listChanges(manager, ws.own, { after: null, limit: 1 }), "ok").seq;
/** What the account hears of the app since then. */
async function heard(who: Name, after: number, app: BaseApp) {
  const page = await listChanges(actor(who), ws.own, { after, limit: 500 });
  return got(page, "ok")
    .items.filter(({ id }) => id === app.id)
    .map(({ kind, type, version }) => [kind, type, version]);
}
async function found(who: Name, text: string, deleted = false) {
  const { items, counts } = await search(actor(who), {
    text,
    filter: { deleted, workspace: [ws.own], kind: ["base_app"] },
    limit: 100,
    after: null,
    counts: true,
  });
  expect(counts!.base_app.count).toBe(items.length);
  return items;
}
const foundIds = async (...asked: Parameters<typeof found>) =>
  (await found(...asked)).map(({ id }) => id);
/** One word that occurs nowhere else. */
const word = (what: string) => `${what}${randomUUID().slice(0, 8)}`;

const frame = (y: number) => ({ id: createBlockId(), x: 0, y, w: 6, h: 2 });
/** A page with the entries of the table and one field, and one with a view. */
const over = (
  table: Table,
  { field = table.name, view }: { field?: string; view?: string } = {},
): AppDocument => ({
  version: 1,
  pages: [
    {
      id: createBlockId(),
      name: "Liste",
      kind: "list",
      tableId: table.id,
      blocks: [{ ...frame(0), type: "field", fieldId: field }],
    },
    ...(view
      ? [
          {
            id: createBlockId(),
            name: "Übersicht",
            kind: "free" as const,
            blocks: [{ ...frame(0), type: "view" as const, viewId: view }],
          },
        ]
      : []),
  ],
});

describe("an app in the trash", () => {
  it("is gone for everybody and comes back with draft and versions, published as it was", async () => {
    const base = await cellar();
    const table = await newTable(base, "Weine");
    const [first, app, last] = [
      await published(base, "Erste"),
      await published(base, "Lager", over(table)),
      await published(base, "Letzte"),
    ];
    got(
      await saveBaseAppDraft(manager, base, app.id, {
        version: 1,
        document: EMPTY_APP,
      }),
      "saved",
    );
    const before = {
      app: await current(app),
      draft: await getBaseAppDraft(manager, base, app.id),
      versions: await listBaseAppVersions(manager, base, app.id, all),
      seen: await openBaseApp(actor("reader"), base, app.id),
    };
    const start = await cursor();

    const { version } = before.app.management!;
    for (const stale of [version - 1, version + 1]) {
      expect(await deleteBaseApp(manager, base, app.id, stale)).toEqual({
        status: "version_conflict",
        currentVersion: version,
      });
    }
    const gone = await remove(app);
    expect(gone).toMatchObject({
      kind: "app",
      id: app.id,
      name: "Lager",
      table: null,
      deletedBy: { type: "account", account: { id: ids.manager } },
      version: version + 1,
    });
    expect(await trashed(base)).toEqual([gone]);
    expect(await deleteBaseApp(manager, base, app.id, gone.version)).toEqual(
      NOT_FOUND,
    );
    expect(await getBaseAppDraft(manager, base, app.id)).toEqual(NOT_FOUND);
    for (const who of ["manager", ...WITHOUT_MANAGING] as const) {
      expect(await listed(base, who), who).toEqual([first.id, last.id]);
      expect(await getBaseApp(actor(who), base, app.id), who).toBeNull();
      expect(await openBaseApp(actor(who), base, app.id), who).toBeNull();
      expect(await heard(who, start, app), who).toEqual([
        ["delete", "base_app", null],
      ]);
    }

    const back = await restoreBaseApp(manager, base, app.id, gone.version);
    expect(got(back, "restored").app).toEqual({
      ...before.app,
      management: {
        ...before.app.management!,
        version: gone.version + 1,
        updatedAt: expect.any(String),
      },
    });
    expect({
      draft: await getBaseAppDraft(manager, base, app.id),
      versions: await listBaseAppVersions(manager, base, app.id, all),
      seen: await openBaseApp(actor("reader"), base, app.id),
    }).toEqual({
      draft: before.draft,
      versions: before.versions,
      seen: before.seen,
    });
    for (const who of ["manager", ...WITHOUT_MANAGING] as const) {
      expect(await listed(base, who), who).toEqual([first.id, app.id, last.id]);
      expect(await heard(who, start, app), who).toEqual([
        ["delete", "base_app", null],
        ["upsert", "base_app", null],
      ]);
    }
    expect(await trashed(base)).toEqual([]);
    expect(await restoreBaseApp(manager, base, app.id, gone.version)).toEqual(
      NOT_FOUND,
    );
  });

  it("was never there for others while it was not published", async () => {
    const base = await cellar();
    const name = word("heimlich");
    const app = await create(base, name);
    const start = await cursor();
    const gone = await remove(app);
    for (const who of WITHOUT_MANAGING) {
      expect(await heard(who, start, app), who).toEqual([]);
    }
    expect(await trashed(base, "editor")).toEqual([]);
    expect(
      got(await listBaseTrash(actor("editor"), base, all), "ok"),
    ).toMatchObject({ items: [], next: null });
    expect(await foundIds("editor", name, true)).toEqual([]);
    expect(await foundIds("manager", name, true)).toEqual([app.id]);
    expect(
      await restoreBaseApp(manager, base, app.id, gone.version - 1),
    ).toEqual({ status: "version_conflict", currentVersion: gone.version });
    got(await restoreBaseApp(manager, base, app.id, gone.version), "restored");
    for (const who of WITHOUT_MANAGING) {
      expect(await heard(who, start, app), who).toEqual([]);
    }
    expect(await heard("manager", start, app)).toEqual([
      ["delete", "base_app_draft", null],
      ["upsert", "base_app_draft", 1],
    ]);
  });

  it("stands behind what took its place meanwhile", async () => {
    const base = await cellar();
    const [one, two] = [await create(base, "Eins"), await create(base, "Zwei")];
    const gone = await remove(two);
    // Behind all others, so where the deleted one was.
    const three = await create(base, "Drei");
    got(await restoreBaseApp(manager, base, two.id, gone.version), "restored");
    expect(await listed(base)).toEqual([one.id, three.id, two.id]);
    got(
      await changeBaseApp(manager, base, one.id, {
        version: 1,
        after: three.id,
      }),
      "changed",
    );
    expect(await listed(base)).toEqual([three.id, one.id, two.id]);
  });

  it("stands in the trash of the base beside what else was deleted, page by page", async () => {
    const base = await cellar();
    const removed = [];
    for (const name of ["a", "b", "c"]) {
      removed.push((await remove(await create(base, name))).id);
    }
    const seen: string[] = [];
    let after: BaseTrashCursor | null = null;
    do {
      const page: { items: { id: string }[]; next: BaseTrashCursor | null } =
        got(await listBaseTrash(manager, base, { limit: 1, after }), "ok");
      seen.push(...page.items.map(({ id }) => id));
      after = page.next;
    } while (after);
    expect(seen).toEqual(removed.toReversed());
  });

  it("neither goes nor comes back in an archived base", async () => {
    const base = await cellar();
    const [app, other] = [await create(base, "x"), await create(base, "y")];
    const gone = await remove(other);
    const { version } = (await getBase(manager, base))!;
    got(
      await changeBase(manager, base, { version, archived: true }),
      "changed",
    );
    const archived = { status: "archived" };
    expect(await deleteBaseApp(manager, base, app.id, 1)).toEqual(archived);
    expect(await restoreBaseApp(manager, base, other.id, gone.version)).toEqual(
      archived,
    );
    expect(await trashed(base)).toEqual([gone]);
  });

  it("belongs to whoever manages the base", async () => {
    const base = await cellar();
    const [seen, hidden, other] = [
      await published(base, "x"),
      await create(base, "y"),
      await published(base, "z"),
    ];
    const { version } = await remove(other);
    const attempts = (who: Actor, at = base) =>
      [
        ...[seen, hidden, { id: randomUUID() }].map(({ id }) =>
          deleteBaseApp(who, at, id, 1),
        ),
        ...[other, { id: randomUUID() }].map(({ id }) =>
          restoreBaseApp(who, at, id, version),
        ),
      ] as const;
    for (const who of WITHOUT_MANAGING) {
      for (const attempt of attempts(actor(who))) {
        expect(await attempt, who).toEqual(FORBIDDEN);
      }
    }
    for (const who of WITHOUT_ACCESS) {
      for (const attempt of attempts(actor(who))) {
        expect(await attempt, who).toEqual(NOT_FOUND);
      }
    }
    // Nor is any of them in another base, where the account manages as well.
    for (const attempt of attempts(manager, await cellar())) {
      expect(await attempt).toEqual(NOT_FOUND);
    }
    expect(await listed(base)).toEqual([seen.id, hidden.id]);

    // The database itself keeps it to that.
    const apps = `('${seen.id}', '${hidden.id}', '${other.id}')`;
    const count = `SELECT set_config('buketz.base_trash', 'on', true) \\g /dev/null
SELECT count(*) FROM app.base_app WHERE base_id = '${base}' AND deleted_at IS NOT NULL;
WITH w AS (UPDATE app.base_app SET deleted_at = NULL WHERE id = '${other.id}' RETURNING 1) SELECT count(*) FROM w;
WITH w AS (UPDATE app.base_app SET deleted_at = now() WHERE id = '${seen.id}' RETURNING 1) SELECT count(*) FROM w;
WITH w AS (DELETE FROM app.base_app WHERE base_id = '${base}' RETURNING 1) SELECT count(*) FROM w;
SELECT count(*) FROM app.search_trash_entry WHERE object_id IN ${apps};
SELECT count(*) FROM app.search_entry WHERE object_id IN ${apps};`;
    for (const who of WITHOUT_MANAGING) {
      expect(acting(who, count), who).toBe("0\n0\n0\n0\n0\n1");
    }
    for (const who of WITHOUT_ACCESS) {
      expect(acting(who, count), who).toBe("0\n0\n0\n0\n0\n0");
    }
    expect(acting("manager", "SELECT app.purge_base_apps(10);")).toContain(
      "only the worker deletes for good",
    );
    expect(await listed(base)).toEqual([seen.id, hidden.id]);
  });
});

describe("for good", () => {
  const stored = (table: string, column: string, ...apps: BaseApp[]) =>
    sql(
      `SELECT count(*) FROM app.${table} WHERE ${column} IN (${apps.map(({ id }) => `'${id}'`).join(",")})`,
    );
  const left = (...apps: BaseApp[]) =>
    [
      stored("base_app", "id", ...apps),
      stored("base_app_draft", "id", ...apps),
      stored("base_app_version", "app_id", ...apps),
      stored("search_trash_entry", "object_id", ...apps),
      stored("search_entry", "object_id", ...apps),
    ].join(" ");

  it("the worker deletes it once its time is over", async () => {
    const base = await cellar();
    const [app, kept] = [
      await published(base, word("weg")),
      await published(base, "Bleibt"),
    ];
    const { version } = await remove(app);
    const later = await remove(kept);
    expect(left(app)).toBe("1 1 1 1 0");
    admin(
      `UPDATE app.base_app SET deleted_at = now() - interval '9999 days' WHERE id = '${app.id}';`,
    );
    // Nobody brings it back any more, whether the worker has been there or not.
    expect((await trashed(base)).map(({ id }) => id)).toEqual([kept.id]);
    expect(await restoreBaseApp(manager, base, app.id, version + 1)).toEqual(
      NOT_FOUND,
    );
    psql("buketz_app", "INSERT INTO job (type) VALUES ('bases.purge')");
    await waitFor(
      async () => left(app),
      (state) => state === "0 0 0 0 0",
      60_000,
      200,
    );
    expect(left(app)).toBe("0 0 0 0 0");
    got(
      await restoreBaseApp(manager, base, kept.id, later.version),
      "restored",
    );
  });

  it("goes with its base, and comes back with it", async () => {
    const base = await cellar();
    const name = word("mitgenommen");
    const [app, hidden, gone] = [
      await published(base, name),
      await create(base, `${name} Entwurf`),
      await published(base, `${name} vorher gelöscht`),
    ];
    const removed = await remove(gone);
    const state = async () => ({
      manager: await listBaseApps(manager, base, all),
      reader: await listBaseApps(actor("reader"), base, all),
      draft: await getBaseAppDraft(manager, base, hidden.id),
      trash: await trashed(base),
      found: await foundIds("manager", name),
      inTrash: await foundIds("manager", name, true),
    });
    const before = await state();
    expect(before.found).toHaveLength(2);
    expect(before.inTrash).toEqual([gone.id]);
    const { version } = (await getBase(manager, base))!;
    const place = got(
      await deletePlace("base", manager, base, version),
      "deleted",
    ).place;
    for (const who of ["manager", ...WITHOUT_MANAGING] as const) {
      expect(await listBaseApps(actor(who), base, all), who).toBeNull();
      expect(await openBaseApp(actor(who), base, app.id), who).toBeNull();
      expect(await foundIds(who, name), who).toEqual([]);
      expect(await foundIds(who, name, true), who).toEqual([]);
    }
    expect(
      await restoreBaseApp(manager, base, gone.id, removed.version),
    ).toEqual(NOT_FOUND);
    got(await restorePlace("base", manager, base, place.version), "restored");
    expect(await state()).toEqual(before);

    const again = (await getBase(manager, base))!.version;
    got(await deletePlace("base", manager, base, again), "deleted");
    sql(
      `UPDATE app.trashed_place SET deleted_at = now() - interval '9999 days' WHERE place_id = '${base}'`,
    );
    psql("buketz_app", "INSERT INTO job (type) VALUES ('places.purge')");
    await waitFor(
      async () => left(app, hidden, gone),
      (now) => now === "0 0 0 0 0",
      60_000,
      200,
    );
    expect(left(app, hidden, gone)).toBe("0 0 0 0 0");
  });
});

describe("the search", () => {
  it("finds an app by name and description, for others once it is published", async () => {
    const base = await cellar();
    const [name, about, later] = [word("lager"), word("keller"), word("neu")];
    const app = await create(base, name);
    for (const who of WITHOUT_MANAGING) {
      expect(await foundIds(who, name), who).toEqual([]);
      // Neither does a similar word tell of it, nor the list of everything.
      expect(await foundIds(who, `${name.slice(0, -1)}`), who).toEqual([]);
      expect(await foundIds(who, ""), who).not.toContain(app.id);
    }
    const [hit] = await found("manager", name);
    expect(hit).toMatchObject({
      id: app.id,
      kind: "base_app",
      title: name,
      titleMatches: [[0, name.length]],
      parent: null,
      place: { id: base, kind: "base" },
      person: { type: "account", account: { id: ids.manager } },
    });
    await publish(app);
    got(
      await changeBaseApp(manager, base, app.id, {
        version: 1,
        name: later,
        description: `Für den ${about}`,
      }),
      "changed",
    );
    for (const who of ["manager", ...WITHOUT_MANAGING] as const) {
      expect(await foundIds(who, name), who).toEqual([]);
      expect(await foundIds(who, later), who).toEqual([app.id]);
      expect(await foundIds(who, about), who).toEqual([app.id]);
    }
    for (const who of WITHOUT_ACCESS) {
      expect(await foundIds(who, later), who).toEqual([]);
    }
    const gone = await remove(app);
    for (const who of ["manager", ...WITHOUT_MANAGING] as const) {
      expect(await foundIds(who, later), who).toEqual([]);
      expect(await foundIds(who, later, true), who).toEqual(
        who === "manager" ? [app.id] : [],
      );
    }
    expect((await found("manager", later, true))[0]!.deletion).toMatchObject({
      version: gone.version,
      below: 0,
      places: [{ id: base }],
    });
  });

  it("tells nobody of a change that only managers see", async () => {
    const base = await cellar();
    const name = word("still");
    const app = await published(base, name);
    admin(
      `UPDATE app.base_app_version SET shown_since = '2026-01-02T03:04:05Z' WHERE app_id = '${app.id}';`,
    );
    const before = await found("editor", name);
    expect(before).toMatchObject([{ updatedOn: "2026-01-02" }]);
    const document: AppDocument = {
      version: 1,
      pages: [
        {
          id: createBlockId(),
          name: word("umbau"),
          kind: "free",
          visibleTo: [],
          blocks: [],
        },
      ],
    };
    const { draft } = got(
      await saveBaseAppDraft(manager, base, app.id, { version: 1, document }),
      "saved",
    );
    expect(await found("editor", name)).toEqual(before);
    await publish(app, draft.version);
    expect(await found("editor", name)).toEqual(before);
    expect(await foundIds("manager", document.pages[0]!.name)).toEqual([]);
  });
});

describe("before a deletion", () => {
  it("those who manage the base learn how many apps name what goes", async () => {
    const base = await cellar();
    const [wines, orders] = [
      await newTable(base, "Weine"),
      await newTable(base, "Bestellungen"),
    ];
    const { id: stock } = await addField(wines, {
      name: "Bestand",
      type: "number",
    });
    const { id: year } = await addField(wines, {
      name: "Jahrgang",
      type: "number",
    });
    const entry = await addEntry(wines, { [wines.name]: "Riesling" });
    const made = got(
      await createBaseView(manager, base, wines.id, {
        name: "Knapp",
        presentation: "table",
        options: {
          fields: [stock],
          filter: {
            conditions: [{ fieldId: year, comparison: "gt", values: [2000] }],
          },
        },
      }),
      "created",
    ).view;
    const view = got(
      await changeBaseView(manager, base, wines.id, made.id, {
        version: made.version,
        shared: true,
      }),
      "changed",
    ).view;
    const count = async () => {
      const table = (id: string) => previewBaseTableDeletion(manager, base, id);
      const field = (id: string) =>
        previewBaseFieldDeletion(manager, base, wines.id, id);
      const answers = [
        await table(wines.id),
        await table(orders.id),
        await field(stock),
        await field(year),
      ];
      return answers.map((answer) => got(answer, "ok").appCount);
    };
    expect(await count()).toEqual([0, 0, 0, 0]);
    const app = await create(base, "Entwurf", over(wines, { field: stock }));
    // Names the field in the view alone, and later on only in what is published.
    const other = await published(base, "Ansicht", {
      version: 1,
      pages: over(wines, { view: view.id }).pages.slice(1),
    });
    expect(await count()).toEqual([2, 0, 2, 1]);
    got(
      await saveBaseAppDraft(manager, base, other.id, {
        version: 1,
        document: EMPTY_APP,
      }),
      "saved",
    );
    expect(await count()).toEqual([2, 0, 2, 1]);
    await publish(other, 2);
    expect(await count()).toEqual([1, 0, 1, 0]);
    // A former version and what is in the trash itself do not count.
    await remove(app);
    expect(await count()).toEqual([0, 0, 0, 0]);

    await published(base, "Offen", over(wines));
    expect(
      await previewBaseEntriesDeletion(actor("editor"), base, wines.id, [
        entry,
      ]),
    ).toMatchObject({ status: "ok", entryCount: 1, appCount: 0 });
    for (const who of WITHOUT_MANAGING) {
      expect(
        await previewBaseTableDeletion(actor(who), base, wines.id),
        who,
      ).toEqual(FORBIDDEN);
    }
    expect((await getBaseTable(manager, base, wines.id))!.id).toBe(wines.id);
    expect((await getBaseField(manager, base, wines.id, stock))!.id).toBe(
      stock,
    );
  });
});
