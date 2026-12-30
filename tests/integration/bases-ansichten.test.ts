import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBase,
  changeBaseView,
  createBase,
  createBaseField,
  createBaseFieldOption,
  createBaseTable,
  createBaseView,
  duplicateBaseTable,
  getBase,
  getBaseView,
  listBaseEntries,
  listBaseFields,
  listBaseViews,
  removeBaseView,
  resolveBaseView,
  writeBaseEntries,
  type BaseView,
} from "@/lib/bases";
import { filterFor } from "@/lib/bases/view-options";
import type { BaseFieldType } from "@/lib/fields/value";
import { listChanges } from "@/lib/sync";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Saved views of the tables of a base. The operations run against the runtime role through
// psql-db.ts, the rules of the database also with SQL, the contract over HTTP.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "editor",
  "second", // edits the base too
  "reader",
  "leaving", // edits the base, the account is deleted
  "former", // named by an entry, lost the base
  "plain", // member of the workspace without a role in the base
  "stranger", // of no workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const tokens = { editor: createApiTokenValue(), plain: createApiTokenValue() };
const actor = (n: Name): Actor => ({ accountId: ids[n] });
const WITHOUT_ACCESS = ["plain", "stranger", "outsider"] as const;
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const acting = (n: Name, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statement}
COMMIT;`,
  );
function done<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(JSON.stringify(result));
  return result as Extract<T, { status: S }>;
}

type Place = { base: string; table: string; name: string };
const placeMember = (base: string, n: Name, key: string) =>
  `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids[n]}', ${role(key)});`;

/** A base of the manager with one table. name is its first field. */
async function newPlace(): Promise<Place> {
  const base = done(
    await createBase(actor("manager"), ws.own, { name: `B ${randomUUID()}` }),
    "created",
  ).base.id;
  admin(
    [
      placeMember(base, "editor", "project_editor"),
      placeMember(base, "second", "project_editor"),
      placeMember(base, "reader", "project_viewer"),
    ].join("\n"),
  );
  const table = done(
    await createBaseTable(actor("manager"), base, { name: "T" }),
    "created",
  ).table.id;
  const fields = await listBaseFields(actor("manager"), base, table, {
    limit: 1,
    after: null,
  });
  return { base, table, name: fields!.items[0]!.id };
}
const addField = async ({ base, table }: Place, type: BaseFieldType) =>
  done(
    await createBaseField(actor("manager"), base, table, { name: type, type }),
    "created",
  ).field.id;

let place: Place;
let other: Place;
let number: string, person: string, kind: string, option: string, files: string;

const create = (
  who: Name,
  options: object = {},
  at = place,
  presentation: BaseView["presentation"] = "table",
) =>
  createBaseView(actor(who), at.base, at.table, {
    name: "Ansicht",
    presentation,
    options,
  });
const created = async (...args: Parameters<typeof create>) =>
  done(await create(...args), "created").view;
const change = (
  who: Name,
  view: BaseView,
  what: Omit<Parameters<typeof changeBaseView>[4], "version">,
) =>
  changeBaseView(actor(who), view.baseId, view.tableId, view.id, {
    version: view.version,
    ...what,
  });
const changed = async (...args: Parameters<typeof change>) =>
  done(await change(...args), "changed").view;
const share = (who: Name, view: BaseView, shared = true) =>
  changed(who, view, { shared });
const get = (who: Name | Actor, view: BaseView) =>
  getBaseView(
    typeof who === "string" ? actor(who) : who,
    view.baseId,
    view.tableId,
    view.id,
  );
const open = (who: Name, view: BaseView) =>
  resolveBaseView(actor(who), view.baseId, view.tableId, view.id);
const remove = (who: Name, view: BaseView, version = view.version) =>
  removeBaseView(actor(who), view.baseId, view.tableId, view.id, version);
async function listed(who: Name | Actor, at = place) {
  const page = await listBaseViews(
    typeof who === "string" ? actor(who) : who,
    at.base,
    at.table,
    { limit: 100, after: null },
  );
  return page && page.items.map(({ id }) => id);
}
const NOT_FOUND = { status: "not_found" };
const FORBIDDEN = { status: "forbidden" };

async function cursor(): Promise<number> {
  const now = await listChanges(actor("manager"), ws.own, {
    after: null,
    limit: 1,
  });
  return done(now, "ok").seq;
}
/** What the account hears of the view since then. */
async function heard(who: Name, after: number, view: BaseView) {
  const page = await listChanges(actor(who), ws.own, { after, limit: 500 });
  return done(page, "ok")
    .items.filter(({ id }) => id === view.id)
    .map((entry) => {
      expect(entry).toMatchObject({ type: "base_view", baseId: view.baseId });
      return entry.kind;
    });
}
const when = (fieldId: string, comparison: string, ...values: unknown[]) => ({
  fieldId,
  comparison,
  values,
});

beforeAll(async () => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-base-ansichten-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'BaseAns 1 ${run}'), ('${ws.other}', 'BaseAns 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    ...names
      .filter((n) => n !== "stranger" && n !== "outsider")
      .map((n) => member(ws.own, n, "member")),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${(["editor", "plain"] as const).map((n) => `('${ids[n]}', 'base-ans ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
  place = await newPlace();
  other = await newPlace();
  number = await addField(place, "number");
  person = await addField(place, "person");
  kind = await addField(place, "single_select");
  files = await addField(place, "file");
  option = done(
    await createBaseFieldOption(
      actor("manager"),
      place.base,
      place.table,
      kind,
      { name: "O", color: "gray" },
    ),
    "created",
  ).option.id;
  admin(placeMember(place.base, "former", "project_viewer"));
  // Only here: once its account is deleted, it can join no further base.
  admin(placeMember(place.base, "leaving", "project_editor"));
  done(
    await writeBaseEntries(actor("manager"), place.base, place.table, [
      { values: { [place.name]: "E", [number]: 1, [person]: ids.editor } },
      { values: { [place.name]: "S", [number]: 2, [person]: ids.second } },
      { values: { [place.name]: "F", [number]: 3, [person]: ids.former } },
    ]),
    "written",
  );
  admin(
    `DELETE FROM app.place_member WHERE place_id = '${place.base}' AND user_id = '${ids.former}';`,
  );
});

afterAll(() =>
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN ('${ids.editor}', '${ids.plain}'));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app.base_view WHERE workspace_id = '${ws.own}') THEN RAISE EXCEPTION 'views are left'; END IF;
END $$;
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`),
);

describe("personal views", () => {
  it("are created by a reader, who cannot share them, and hidden from everybody else", async () => {
    const before = await cursor();
    const view = await created("reader");
    expect(view).toMatchObject({
      baseId: place.base,
      tableId: place.table,
      shared: false,
      own: true,
      canChange: true,
      version: 1,
      options: { filter: { match: "all", conditions: [] }, fields: null },
    });
    expect(await change("reader", view, { shared: true })).toEqual(FORBIDDEN);
    expect(await listed("reader")).toContain(view.id);
    expect(await heard("reader", before, view)).toEqual(["upsert"]);
    for (const who of ["manager", "editor"] as const) {
      expect(await listed(who)).not.toContain(view.id);
      expect(await get(who, view)).toBeNull();
      expect(await open(who, view)).toBeNull();
      expect(await change(who, view, { name: "x" })).toEqual(NOT_FOUND);
      expect(await change(who, view, { options: { x: 1 } })).toEqual(NOT_FOUND);
      expect(await remove(who, view)).toEqual(NOT_FOUND);
      expect(await heard(who, before, view)).toEqual([]);
    }
    // Its id places another view no better than one that does not exist.
    const own = await created("editor");
    for (const after of [view.id, randomUUID(), own.id]) {
      expect(await change("editor", own, { after })).toEqual({
        status: "invalid_after",
      });
    }
  });

  it("do not exist without access to the base, nor at another table", async () => {
    const view = await share("editor", await created("editor"));
    const before = await cursor();
    const renamed = await changed("editor", view, { name: "Neu" });
    for (const who of WITHOUT_ACCESS) {
      expect(await listed(who), who).toBeNull();
      expect(await get(who, view), who).toBeNull();
      expect(await open(who, view), who).toBeNull();
      expect((await create(who)).status, who).toBe("not_found");
      expect(await change(who, renamed, { name: "x" }), who).toEqual(NOT_FOUND);
      expect(await remove(who, renamed), who).toEqual(NOT_FOUND);
    }
    expect(await heard("plain", before, view)).toEqual([]);
    expect(await heard("second", before, view)).toEqual(["upsert"]);
    const elsewhere = { baseId: other.base, tableId: other.table };
    expect(await get("editor", { ...view, ...elsewhere })).toBeNull();
    expect(
      await get("editor", { ...view, baseId: elsewhere.baseId }),
    ).toBeNull();
    expect(
      await get("editor", { ...view, tableId: elsewhere.tableId }),
    ).toBeNull();
    expect(await listed("editor", { ...other, table: place.table })).toBeNull();
  });

  it("are out of reach for a token without the base", async () => {
    const view = await created("editor");
    const at = async (base: string) => {
      const tokenId = randomUUID();
      const { hash, displayPrefix } = createApiTokenValue();
      admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${tokenId}', '${ids.editor}', 'one base', '${hash}', '${displayPrefix}', '{}', '{${base}}');`);
      return { ...actor("editor"), tokenId };
    };
    const [inside, outside] = [await at(place.base), await at(other.base)];
    expect(await listed(inside)).toContain(view.id);
    expect(await listed(outside)).toBeNull();
    expect(await get(outside, view)).toBeNull();
    const heardBy = done(
      await listChanges(outside, ws.own, { after: 0, limit: 500 }),
      "ok",
    );
    expect(heardBy.items.map(({ id }) => id)).not.toContain(view.id);
  });
});

describe("shared views", () => {
  it("are changed by their author and by managers only", async () => {
    let view = await share("editor", await created("editor"));
    expect(view.shared).toBe(true);
    for (const who of ["reader", "second"] as const) {
      expect(await get(who, view)).toMatchObject({
        own: false,
        canChange: false,
      });
      for (const what of [
        { name: "x" },
        { after: null },
        { shared: false },
        { options: {} },
      ]) {
        expect(await change(who, view, what)).toEqual(FORBIDDEN);
      }
      expect(await remove(who, view)).toEqual(FORBIDDEN);
    }
    const renamed = await changed("manager", view, {
      name: "  Neu ",
      presentation: "list",
      options: { sort: [{ fieldId: number, descending: true }] },
    });
    expect(renamed).toMatchObject({
      name: "Neu",
      presentation: "list",
      version: view.version + 1,
      options: { sort: [{ fieldId: number, descending: true }] },
    });
    const conflict = {
      status: "version_conflict",
      currentVersion: renamed.version,
    };
    expect(await change("editor", view, { name: "alt" })).toEqual(conflict);
    expect(await remove("editor", view)).toEqual(conflict);
    view = await changed("editor", renamed, { after: null });
    expect((await listed("editor"))![0]).toBe(view.id);
    const last = await created("editor");
    expect((await listed("editor"))!.at(-1)).toBe(last.id);
    await changed("editor", last, { after: view.id });
    expect((await listed("editor"))!.slice(0, 2)).toEqual([view.id, last.id]);
    const before = await cursor();
    expect(await remove("manager", view)).toEqual({ status: "removed" });
    expect(await get("editor", view)).toBeNull();
    expect(await heard("reader", before, view)).toEqual(["delete"]);
  });

  it("become personal to their author when a manager stops sharing them", async () => {
    const before = await cursor();
    const view = await share("editor", await created("editor"));
    expect(await heard("second", before, view)).toEqual(["upsert"]);
    expect(await share("manager", view, false)).toMatchObject({
      shared: false,
      canChange: false,
    });
    expect(await get("manager", view)).toBeNull();
    const mine = (await get("editor", view))!;
    expect(mine).toMatchObject({ shared: false, own: true });
    await changed("editor", mine, { name: "nur meins" });
    // The others learn that it is gone and nothing of what happened before or happens after.
    for (const who of ["second", "manager", "reader"] as const) {
      expect(await heard(who, before, view)).toEqual(["delete"]);
    }
    expect(await heard("editor", before, view)).toContain("upsert");
  });

  it("outlive the account of their author, personal ones do not", async () => {
    const view = await share("leaving", await created("leaving"));
    const personal = await created("leaving");
    psql(
      "postgres",
      `UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id = '${ids.leaving}'`,
    );
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.base_view WHERE id = '${personal.id}'`,
      ),
    ).toBe("0");
    expect(await change("manager", view, { shared: false })).toEqual({
      status: "author_gone",
    });
    expect(await changed("manager", view, { name: "bleibt" })).toMatchObject({
      shared: true,
    });
  });

  it("show each account its own entries for 'ich'", async () => {
    const view = await share(
      "editor",
      await created("editor", {
        filter: {
          match: "any",
          conditions: [when(person, "eq", "ich"), when(number, "gt", 2)],
        },
      }),
    );
    for (const [who, found] of [
      ["editor", ["E", "F"]],
      ["second", ["S", "F"]],
      ["reader", ["F"]],
    ] as const) {
      const { options, ignored } = (await open(who, view))!;
      expect(ignored).toEqual([]);
      expect(options).toEqual(view.options);
      const page = await listBaseEntries(actor(who), place.base, place.table, {
        filter: filterFor(ids[who], options.filter, [
          { id: person, type: "person" },
        ]),
        limit: 10,
        after: null,
      });
      expect(done(page, "ok").items.map(({ name }) => name)).toEqual(found);
    }
  });
});

describe("the options", () => {
  it("are taken only when the table offers all of them", async () => {
    const gone = randomUUID();
    for (const [options, ignored] of [
      [{ colour: "red" }, []],
      [{ filter: { match: "none", conditions: [] } }, []],
      [{ fields: [gone] }, [{ key: "fields", fieldId: gone }]],
      [{ fields: [other.name] }, [{ key: "fields", fieldId: other.name }]],
      [
        { filter: { conditions: [when(kind, "eq", gone)] } },
        [{ key: "filter", fieldId: kind, value: gone }],
      ],
      [
        { filter: { conditions: [when(person, "eq", ids.stranger)] } },
        [{ key: "filter", fieldId: person, value: ids.stranger }],
      ],
      [
        { summaries: { [kind]: "sum" } },
        [{ key: "summaries", fieldId: kind, value: "sum" }],
      ],
    ] as const) {
      const refused = { status: "invalid_options", ignored };
      expect(await create("editor", options)).toEqual(refused);
      expect(
        await change("editor", await created("editor"), { options }),
      ).toEqual(refused);
    }
    // Who left can still be asked for, as long as an entry has the name.
    const conditions = [when(person, "eq", ids.former, ids.editor)];
    expect((await create("editor", { filter: { conditions } })).status).toBe(
      "created",
    );
    const { base, table } = place;
    expect(
      await createBaseView(actor("editor"), base, table, {
        name: " ",
        presentation: "table",
        options: {},
      }),
    ).toEqual({ status: "invalid_name" });
  });

  it("lose what the table lost, and the view stays of use", async () => {
    const at = await newPlace();
    const [amount, second] = [
      await addField(at, "number"),
      await addField(at, "number"),
    ];
    const view = await created(
      "reader",
      {
        filter: {
          match: "all",
          conditions: [
            when(amount, "gt", 1),
            { match: "any", conditions: [when(second, "eq", 1, null)] },
          ],
        },
        sort: [{ fieldId: amount, descending: false }],
        group: { fieldId: amount },
        fields: [amount, second],
        widths: { [amount]: 200 },
        summaries: { [amount]: "sum", [second]: "count" },
      },
      at,
    );
    admin(`DELETE FROM app.base_field WHERE id = '${amount}';`);
    const found = (await open("reader", view))!;
    expect(found.view.options).toEqual(view.options);
    expect(found.options).toEqual({
      filter: {
        match: "all",
        conditions: [
          { match: "any", conditions: [when(second, "eq", 1, null)] },
        ],
      },
      sort: [],
      group: null,
      fields: [second],
      widths: {},
      summaries: { [second]: "count" },
    });
    expect(found.ignored.map(({ key, fieldId }) => [key, fieldId])).toEqual(
      ["filter", "sort", "group", "fields", "widths", "summaries"].map(
        (key) => [key, amount],
      ),
    );
    const { filter, sort } = found.options;
    expect(
      await listBaseEntries(actor("reader"), at.base, at.table, {
        filter,
        sort,
        limit: 1,
        after: null,
      }),
    ).toMatchObject({ status: "ok" });
    // Renaming needs no repair, and what is sent has to fit.
    const renamed = await changed("reader", view, { name: "Neu" });
    expect(
      (await change("reader", renamed, { options: view.options })).status,
    ).toBe("invalid_options");
    expect(
      (await changed("reader", renamed, { options: found.options })).options,
    ).toEqual(found.options);
  });

  it("stay behind when the table is duplicated", async () => {
    const at = await newPlace();
    const view = await share("editor", await created("editor", {}, at));
    const copy = done(
      await duplicateBaseTable(actor("manager"), at.base, at.table, {
        name: "Kopie",
      }),
      "created",
    ).table.id;
    expect(await listed("editor", at)).toEqual([view.id]);
    expect(await listed("editor", { ...at, table: copy })).toEqual([]);
  });

  it("can change in an archived base, too", async () => {
    const at = await newPlace();
    const { version } = (await getBase(actor("manager"), at.base))!;
    done(
      await changeBase(actor("manager"), at.base, { version, archived: true }),
      "changed",
    );
    const view = await share("editor", await created("editor", {}, at));
    expect(await listed("reader", at)).toEqual([view.id]);
    expect(await remove("editor", view)).toEqual({ status: "removed" });
  });
});

describe("a gallery and a board", () => {
  const refused = (key: string, fieldId: string | null) => ({
    status: "invalid_options",
    ignored: [{ key, fieldId }],
  });

  it("keep what belongs to them, and only what the table offers", async () => {
    const shown = { imageField: files, cardSize: "large", fields: [number] };
    const gallery = await created("reader", shown, place, "gallery");
    expect(gallery).toMatchObject({ presentation: "gallery", options: shown });
    expect(await create("reader", { imageField: kind })).toEqual(
      refused("imageField", kind),
    );
    for (const fieldId of [kind, person]) {
      const board = { group: { fieldId } };
      expect(await created("reader", board, place, "board")).toMatchObject({
        presentation: "board",
        options: board,
      });
    }
    const board = (options: object) =>
      create("reader", options, place, "board");
    expect(await board({})).toEqual(refused("group", null));
    expect(await board({ group: { fieldId: number } })).toEqual(
      refused("group", number),
    );
    // The same for one that becomes a board.
    const plain = await created("reader", { group: { fieldId: number } });
    expect(await change("reader", plain, { presentation: "board" })).toEqual(
      refused("group", number),
    );
    const options = { group: { fieldId: kind } };
    const turned = await changed("reader", plain, {
      presentation: "board",
      options,
    });
    expect(await change("reader", turned, { options: {} })).toEqual(
      refused("group", null),
    );
    expect(
      await changed("reader", turned, { presentation: "gallery" }),
    ).toMatchObject({ options });
  });

  it("stay of use without the field they need, and name it", async () => {
    const at = await newPlace();
    const [image, by] = [
      await addField(at, "file"),
      await addField(at, "single_select"),
    ];
    const gallery = await created(
      "reader",
      { imageField: image, cardSize: "small" },
      at,
      "gallery",
    );
    const board = await created(
      "reader",
      { group: { fieldId: by } },
      at,
      "board",
    );
    admin(`DELETE FROM app.base_field WHERE id IN ('${image}', '${by}');`);
    const found = (await open("reader", gallery))!;
    expect(found.options.imageField).toBeUndefined();
    expect(found).toMatchObject({
      options: { cardSize: "small" },
      ignored: [{ key: "imageField", fieldId: image }],
    });
    expect(await open("reader", board)).toMatchObject({
      view: { presentation: "board" },
      options: { group: null },
      ignored: [{ key: "group", fieldId: by }],
    });
    // Renaming needs no repair.
    expect(await changed("reader", board, { name: "Neu" })).toMatchObject({
      name: "Neu",
      presentation: "board",
    });
  });

  it("are for nobody but those who see them", async () => {
    for (const [presentation, options] of [
      ["gallery", { imageField: files }],
      ["board", { group: { fieldId: kind } }],
    ] as const) {
      const own = await created("editor", options, place, presentation);
      for (const who of ["second", ...WITHOUT_ACCESS] as const) {
        expect(await open(who, own), who).toBeNull();
        expect(await change(who, own, { presentation: "table" }), who).toEqual(
          NOT_FOUND,
        );
      }
      const shared = await share("editor", own);
      expect(await open("second", shared)).toMatchObject({ ignored: [] });
      expect(await change("second", shared, { presentation: "table" })).toEqual(
        FORBIDDEN,
      );
      for (const who of WITHOUT_ACCESS) {
        expect(await open(who, shared), who).toBeNull();
        expect(await create(who, options, place, presentation), who).toEqual(
          NOT_FOUND,
        );
      }
    }
  });
});

describe("the database", () => {
  it("keeps the rules without the operations", async () => {
    const personal = await created("editor");
    const shared = await share("second", await created("second"));
    const seen = (n: Name, id: string) =>
      acting(n, `SELECT count(*) FROM app.base_view WHERE id = '${id}';`);
    expect(seen("editor", personal.id)).toBe("1");
    expect(seen("reader", shared.id)).toBe("1");
    for (const n of ["manager", "second", "reader"] as const) {
      expect(seen(n, personal.id), n).toBe("0");
    }
    const rename = (id: string) =>
      `UPDATE app.base_view SET name = 'x' WHERE id = '${id}' RETURNING 'written';
DELETE FROM app.base_view WHERE id = '${id}' RETURNING 'written';
SELECT 'unshared ' || COALESCE(app.unshare_base_view('${id}')::text, 'none');`;
    for (const n of WITHOUT_ACCESS) {
      expect(seen(n, shared.id), n).toBe("0");
      expect(acting(n, rename(shared.id)), n).toBe("unshared none");
    }
    expect(acting("reader", rename(shared.id))).toBe("unshared none");
    expect(acting("manager", rename(personal.id))).toBe("unshared none");

    const insert = (n: Name, by: Name, isShared: boolean) =>
      acting(
        n,
        `INSERT INTO app.base_view (workspace_id, base_id, table_id, created_by, shared, name, presentation, options, position)
  VALUES ('${ws.own}', '${place.base}', '${place.table}', '${ids[by]}', ${isShared}, 'x', 'table', '{}', 1);`,
      );
    for (const refused of [
      insert("reader", "editor", false),
      insert("editor", "editor", true),
      ...WITHOUT_ACCESS.map((n) => insert(n, n, false)),
    ]) {
      expect(refused).toContain("row-level security");
    }
    expect(
      acting(
        "reader",
        `INSERT INTO app.base_view (workspace_id, base_id, table_id, created_by, name, presentation, options, position)
  VALUES ('${ws.own}', '${place.base}', '${place.table}', '${ids.reader}', 'x', 'calendar', '{}', 1);`,
      ),
    ).toContain("base_view_presentation_check");
    const mine = await created("reader");
    expect(
      acting(
        "reader",
        `UPDATE app.base_view SET shared = true WHERE id = '${mine.id}';`,
      ),
    ).toContain("may not be shared");

    const record = (n: Name, base: string) =>
      acting(
        n,
        `SELECT app.record_base_view_change('${base}', '${randomUUID()}', 'upsert', 1, NULL);`,
      );
    for (const n of WITHOUT_ACCESS) {
      expect(record(n, place.base), n).toContain("no access to the base");
    }
  });
});

describe("over the API", () => {
  const VIEWS = () => `/api/v1/bases/${place.base}/tables/${place.table}/views`;
  const send = async (
    method: string,
    path: string,
    body?: object,
    headers: Record<string, string> = {},
    { token }: { token: string } = tokens.editor,
  ) => {
    const response = await fetch(new URL(`${VIEWS()}${path}`, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
        ...(body && { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };

  it("creates once, reads, changes on a version and removes", async () => {
    const body = {
      name: "Knapp",
      presentation: "list",
      options: {
        filter: {
          match: "any",
          conditions: [
            when(kind, "eq", option.toUpperCase()),
            { match: "all", conditions: [when(number, "lt", 2)] },
          ],
        },
        group: { fieldId: number, descending: true },
        fields: [number],
      },
    };
    const key = { "Idempotency-Key": randomUUID() };
    const made = await send("POST", "", body, key);
    expect(made).toMatchObject({
      status: 201,
      body: { name: "Knapp", presentation: "list", shared: false },
    });
    const { id, version, options } = made.body;
    expect(options.filter.conditions[0].values).toEqual([option]);
    expect((await send("POST", "", body, key)).body.id).toBe(id);
    expect((await send("GET", `/${id}`)).body).toEqual({
      ...made.body,
      resolved: { options, ignored: [] },
    });
    const page = await send("GET", "?limit=100&fields=id,presentation");
    expect(page.body.data.filter((view: BaseView) => view.id === id)).toEqual([
      { id, presentation: "list" },
    ]);
    // The filter of a view is one of the entries.
    const filter = encodeURIComponent(JSON.stringify(options.filter));
    const entries = await fetch(
      new URL(
        `${VIEWS().replace(/views$/, "entries")}?filter=${filter}`,
        baseUrl,
      ),
      { headers: { Authorization: `Bearer ${tokens.editor.token}` } },
    );
    expect((await entries.json()).data).toMatchObject([{ name: "E" }]);

    const patched = await send("PATCH", `/${id}`, { version, shared: true });
    expect(patched).toMatchObject({
      status: 200,
      body: { shared: true, version: version + 1 },
    });
    expect(await send("PATCH", `/${id}`, { version, name: "x" })).toMatchObject(
      { status: 409, body: { error: { code: "version_conflict" } } },
    );
    expect(
      await send("PATCH", `/${id}`, {
        version: version + 1,
        options: { fields: [other.name] },
      }),
    ).toMatchObject({
      status: 400,
      body: {
        error: {
          field: "options",
          message: `The table does not offer: fields ${other.name}.`,
        },
      },
    });
    const old = { "If-Match": String(version) };
    expect((await send("DELETE", `/${id}`, undefined, old)).status).toBe(409);
    const now = { "If-Match": String(version + 1) };
    expect((await send("DELETE", `/${id}`, undefined, now)).status).toBe(204);
    expect((await send("GET", `/${id}`)).status).toBe(404);
  });

  it("saves a board only with its columns, and opens one that lost them", async () => {
    const at = { name: "Nach Art", presentation: "board" };
    expect(await send("POST", "", { ...at, options: {} })).toMatchObject({
      status: 400,
      body: {
        error: {
          field: "options",
          message:
            "A board needs a group by a field of the type single_select or person.",
        },
      },
    });
    const { status, body } = await send("POST", "", {
      ...at,
      options: { group: { fieldId: kind }, cardSize: "small" },
    });
    expect(status).toBe(201);
    admin(
      `UPDATE app.base_view SET options = options - 'group' || '{"group": null}' WHERE id = '${body.id}';`,
    );
    expect((await send("GET", `/${body.id}`)).body.resolved).toMatchObject({
      options: { group: null, cardSize: "small" },
      ignored: [{ key: "group", fieldId: null }],
    });
  });

  it("does not know the table of somebody else", async () => {
    for (const [method, body] of [
      ["GET", undefined],
      ["POST", { name: "x", presentation: "table", options: {} }],
    ] as const) {
      expect(await send(method, "", body, {}, tokens.plain)).toMatchObject({
        status: 404,
        body: { error: { code: "not_found" } },
      });
    }
  });
});
