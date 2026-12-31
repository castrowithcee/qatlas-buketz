import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  changeAppEntry,
  createBaseApp,
  getAppEntry,
  giveAppAccess,
  openApp,
  pressAppButton,
  publishBaseApp,
  saveBaseAppDraft,
  sendAppForm,
} from "@/lib/apps";
import { findPeople } from "@/lib/people";
import type { AppDocument } from "@/lib/apps/format";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseAutomation,
  createBaseAutomation,
  removeBaseAutomation,
  getBaseAutomation,
  listBaseAutomationRuns,
} from "@/lib/automations";
import {
  changeBaseEntry,
  changeBaseView,
  convertBaseField,
  createBaseField,
  createBaseFieldOption,
  createBaseView,
  deleteBaseEntry,
  deleteBaseField,
  deleteBaseTable,
  getBase,
  getBaseProtection,
  listBaseEditorGroups,
  listBaseHistory,
  previewBaseConversion,
  previewBaseUndo,
  protectBase,
  restrictBase,
  undoBaseHistory,
  unrestrictBase,
  type BaseProtection,
} from "@/lib/bases";
import { withActingAccount } from "@/lib/db";
import { createBlockId } from "@/lib/pages/format/ids";
import { deletePlace, restorePlace } from "@/lib/places";
import { createApiTokenValue } from "@/lib/tokens/token";
import { got, type Table } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  ALL,
  countOf,
  newTable,
  newTeamBase,
  stored,
  upload,
} from "./bases-persoenlich-daten";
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
  tokens,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { psqlConnection, waitFor } from "./stack";

// Bases that are locked or left to certain people. Member and colleague both manage them, so that a refusal never
// comes from a missing right: the member is on every list, the colleague is not. The friend edits and the admin only
// reads there. The guest has an app at most, the outsider belongs to another workspace, and the instance admin to none.
// The operations run against the runtime role through psql-db.ts, everything over the API with tokens.
vi.mock("@/lib/db", async () => import("./psql-db"));

const member = actor("member");
const colleague = actor("colleague");
const LOCKED = { status: "locked" };
const RESTRICTED = { status: "restricted" };

const joinBase = (base: string, n: Name, key: string) =>
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids[n]}', ${role(`project_${key}`)});`);
async function newBase(name: string) {
  const base = await newTeamBase(member, name);
  joinBase(base, "colleague", "manager");
  joinBase(base, "friend", "editor");
  joinBase(base, "admin", "viewer");
  return base;
}
const only = (base: string, ...accounts: Name[]) =>
  restrictBase(member, base, {
    accounts: accounts.map((n) => ids[n]),
    groups: [],
  });
async function set(base: string, to: BaseProtection) {
  if (to === "restricted") got(await only(base, "member"), "changed");
  else {
    got(await unrestrictBase(member, base), "changed");
    got(await protectBase(member, base, to), "changed");
  }
}
const tokenOf = (n: Name) =>
  sql(`SELECT id FROM app.api_token WHERE token_hash = '${tokens[n].hash}'`);
const versionOf = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function refused(
  answer: Promise<Response>,
  status: number,
  code: string,
) {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(status);
  const { error } = JSON.parse(text) as {
    error: { code: string; message: string; next: string };
  };
  expect(error.code).toBe(code);
  return error;
}

const storage = mkdtempSync(join(tmpdir(), "qatlas-one-"));
beforeAll(() => {
  // Of the operations that run here. The app has its own.
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  vi.stubEnv("STORAGE_DRIVER", "filesystem");
  vi.stubEnv("STORAGE_PATH", storage);
  vi.stubEnv("VIRUS_SCAN", "0");
  setUp();
});
afterAll(() => {
  tearDown();
  rmSync(storage, { recursive: true });
});
beforeEach(() =>
  sql(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",")}))`),
);

/** A base with everything that can be changed in one, and with something in the trash of each kind. */
async function store() {
  const base = await newBase("Weinkeller");
  const wines = await newTable(member, base, "Weine");
  const old = await newTable(member, base, "Alt");
  const lost = await newTable(member, base, "Verloren");
  const field = async (input: Parameters<typeof addField>[2]) =>
    (await addField(member, wines, input)).id;
  const amount = await field({ name: "Bestand", type: "number" });
  const spare = await field({ name: "Weg", type: "text" });
  const gone = await field({ name: "Fort", type: "text" });
  const state = await field({ name: "Stand", type: "single_select" });
  const files = await field({ name: "Dateien", type: "file" });
  const button = await field({ name: "Prüfen", type: "button" });
  const twice = await field({
    name: "Doppelt",
    type: "formula",
    formula: { stored: `{#${amount}} * 2` },
  });
  const next = await field({
    name: "Danach",
    type: "link",
    link: { kind: "entry", tableId: wines.id, multiple: true },
  });
  const option = got(
    await createBaseFieldOption(member, base, wines.id, state, {
      name: "offen",
      color: "red",
    }),
    "created",
  ).option.id;
  const add = (name: string) =>
    addEntry(member, wines, { [wines.name]: name, [amount]: 1 });
  const [riesling, merlot, last, more, trashed, bulk] = [
    await add("Riesling"),
    await add("Merlot"),
    await add("Letzter"),
    await add("Weiterer"),
    await add("Gelöscht"),
    await add("Auch gelöscht"),
  ];
  for (const id of [trashed, bulk]) {
    got(
      await deleteBaseEntry(
        member,
        base,
        wines.id,
        id,
        versionOf("base_entry", id),
      ),
      "deleted",
    );
  }
  got(
    await deleteBaseField(
      member,
      base,
      wines.id,
      gone,
      versionOf("base_field", gone),
    ),
    "deleted",
  );
  got(
    await deleteBaseTable(
      member,
      base,
      lost.id,
      versionOf("base_table", lost.id),
    ),
    "deleted",
  );
  const view = async (who: Actor, name: string, shared: boolean) => {
    const made = got(
      await createBaseView(who, base, wines.id, {
        name,
        presentation: "table",
        options: {},
      } as unknown as Parameters<typeof createBaseView>[3]),
      "created",
    ).view;
    if (shared) {
      got(
        await changeBaseView(who, base, wines.id, made.id, {
          version: made.version,
          shared,
        }),
        "changed",
      );
    }
    return made.id;
  };
  const rule = async (trigger: object, action: object) =>
    got(
      await createBaseAutomation(member, base, {
        trigger: { tableId: wines.id, ...trigger },
        action,
      } as Parameters<typeof createBaseAutomation>[2]),
      "created",
    ).automation;
  return {
    ...{
      base,
      wines,
      old,
      lost,
      amount,
      spare,
      gone,
      state,
      files,
      button,
      twice,
    },
    ...{ next, option, riesling, merlot, last, more, trashed, bulk },
    view: await view(member, "Alle", true),
    extra: await view(member, "Übrig", true),
    /** The personal views, which each account wants to share. */
    mine: {
      member: await view(member, "Meine", false),
      colleague: await view(colleague, "Ihre", false),
    },
    file: await upload(member, { baseId: base }, "Etikett.txt", "Etikett"),
    rule: await rule(
      { type: "entry.button_pressed", fieldId: button },
      { type: "set_field", fieldId: amount, value: 7 },
    ),
  };
}
type Store = Awaited<ReturnType<typeof store>>;
type Way = [
  name: string,
  run: (who: "member" | "colleague") => Promise<Response>,
];

/** Every way over the API to change the base. Each goes through once for whoever may. */
function ways(s: Store): Way[] {
  const { base, wines } = s;
  const B = `/bases/${base}`;
  const T = `${B}/tables/${wines.id}`;
  const E = `${T}/entries`;
  const F = `${T}/fields`;
  const send =
    (
      method: string,
      path: string,
      body?: object | string,
      of?: [table: string, id: string],
    ) =>
    (who: Name) =>
      call(
        who,
        method,
        path,
        body,
        of && { "If-Match": `"${versionOf(...of)}"` },
      );
  const entry = (id: string) =>
    ({ id, version: versionOf("base_entry_with_trash", id) }) as const;
  return [
    ["renames it", send("PATCH", B, { name: "Keller" }, ["base", base])],
    ["changes its zone", send("PATCH", B, { timeZone: "UTC" }, ["base", base])],
    [
      "changes its symbol",
      (who) =>
        call(
          who,
          "PATCH",
          `${B}/symbol`,
          { icon: "star" },
          { "If-Match": '"0"' },
        ),
    ],
    ["adds a table", send("POST", `${B}/tables`, { name: "Neu" })],
    [
      "renames a table",
      send("PATCH", T, { name: "Rebsorten" }, ["base_table", wines.id]),
    ],
    ["duplicates a table", send("POST", `${T}/duplicate`, { name: "Kopie" })],
    [
      "deletes a table",
      send("DELETE", `${B}/tables/${s.old.id}`, undefined, [
        "base_table",
        s.old.id,
      ]),
    ],
    [
      "restores a table",
      send("POST", `${B}/tables/${s.lost.id}/restore`, {}, [
        "base_table_with_trash",
        s.lost.id,
      ]),
    ],
    ["adds a field", send("POST", F, { name: "Neu", type: "text" })],
    [
      "renames a field",
      send("PATCH", `${F}/${s.amount}`, { name: "Menge" }, [
        "base_field",
        s.amount,
      ]),
    ],
    [
      "deletes a field",
      send("DELETE", `${F}/${s.spare}`, undefined, ["base_field", s.spare]),
    ],
    [
      "restores a field",
      send("POST", `${F}/${s.gone}/restore`, {}, [
        "base_field_with_trash",
        s.gone,
      ]),
    ],
    [
      "adds an option",
      send("POST", `${F}/${s.state}/options`, { name: "neu" }),
    ],
    [
      "changes an option",
      send("PATCH", `${F}/${s.state}/options/${s.option}`, { name: "alt" }, [
        "base_field_option",
        s.option,
      ]),
    ],
    ["adds an entry", send("POST", E, { values: { [wines.name]: "Neu" } })],
    [
      "changes an entry",
      send("PATCH", `${E}/${s.riesling}`, { values: { [s.amount]: 2 } }, [
        "base_entry",
        s.riesling,
      ]),
    ],
    [
      "moves an entry",
      send("PATCH", `${E}/${s.riesling}`, { after: s.merlot }, [
        "base_entry",
        s.riesling,
      ]),
    ],
    [
      "links an entry",
      send(
        "PATCH",
        `${E}/${s.riesling}`,
        { values: { [s.next]: [s.merlot] } },
        ["base_entry", s.riesling],
      ),
    ],
    [
      "describes an entry",
      (who) =>
        call(
          who,
          "PATCH",
          `${E}/${s.merlot}`,
          { description: "Trocken", descriptionRevision: 0 },
          { "If-Match": `"${versionOf("base_entry", s.merlot)}"` },
        ),
    ],
    ["duplicates an entry", send("POST", `${E}/${s.merlot}/duplicate`)],
    [
      "writes several entries",
      (who) =>
        call(who, "POST", `${E}/batch`, {
          entries: [
            { values: { [wines.name]: "Viele" } },
            { ...entry(s.merlot), values: { [s.amount]: 3 } },
          ],
        }),
    ],
    [
      "attaches a file",
      send("POST", `${E}/${s.riesling}/attachments`, { file: s.file }),
    ],
    [
      "ends an attachment",
      send("DELETE", `${E}/${s.riesling}/attachments/${s.file}`),
    ],
    [
      "uploads a file to an entry",
      (who) =>
        call(who, "POST", `${E}/${s.riesling}/files?name=Neu.txt`, "Inhalt", {
          "Content-Type": "application/octet-stream",
        }),
    ],
    [
      "deletes an entry",
      send("DELETE", `${E}/${s.last}`, undefined, ["base_entry", s.last]),
    ],
    [
      "restores an entry",
      send("POST", `${E}/${s.trashed}/restore`, {}, [
        "base_entry_with_trash",
        s.trashed,
      ]),
    ],
    [
      "deletes several entries",
      (who) => call(who, "POST", `${E}/delete`, { entries: [entry(s.more)] }),
    ],
    [
      "restores several entries",
      (who) => call(who, "POST", `${E}/restore`, { entries: [entry(s.bulk)] }),
    ],
    [
      "shares a view",
      (who) =>
        send("PATCH", `${T}/views/${s.mine[who]}`, { shared: true }, [
          "base_view",
          s.mine[who],
        ])(who),
    ],
    [
      "changes a shared view",
      send("PATCH", `${T}/views/${s.view}`, { name: "Anders" }, [
        "base_view",
        s.view,
      ]),
    ],
    [
      "deletes a shared view",
      send("DELETE", `${T}/views/${s.extra}`, undefined, [
        "base_view",
        s.extra,
      ]),
    ],
    [
      "arranges the diagram",
      send("PATCH", `${B}/layout`, {
        positions: [{ node: wines.id, x: 5, y: 5 }],
      }),
    ],
    [
      "presses a button",
      send("POST", `${E}/${s.merlot}/buttons/${s.button}/press`),
    ],
    [
      "begins an import",
      send("POST", `${B}/imports`, { format: "qatlas-one-base" }),
    ],
  ];
}

/** All that a protected base keeps, its rules, symbol and what it says of itself included. */
const stateOf = (base: string) => ({
  ...stored(base),
  more: sql(`SELECT concat_ws('|',
  (SELECT version || protection || restricted FROM app.base WHERE id = '${base}'),
  (SELECT string_agg(a::text, ';' ORDER BY a.id) FROM app.automation a JOIN app.base_table t ON t.id = a.table_id WHERE t.base_id = '${base}'),
  (SELECT string_agg(s::text, ';') FROM app.symbol s WHERE s.base_id = '${base}'),
  (SELECT string_agg(p::text, ';' ORDER BY p::text) FROM app.base_diagram_position p WHERE p.base_id = '${base}'),
  (SELECT string_agg(b::text, ';' ORDER BY b::text) FROM app.base_button b WHERE b.base_id = '${base}'),
  (SELECT count(*) FROM app.base_import i WHERE i.base_id = '${base}'))`),
});

describe("a protected base", () => {
  let s: Store;
  beforeAll(async () => {
    s = await store();
  }, 60_000);

  it("keeps everything from everybody while it is locked", async () => {
    await set(s.base, "locked");
    const before = stateOf(s.base);
    for (const [name, run] of ways(s)) {
      for (const who of ["member", "colleague"] as const) {
        const error = await refused(run(who), 409, "base_locked").catch(
          (cause: unknown) => {
            throw new Error(`${name} for ${who}`, { cause });
          },
        );
        expect(error.next).toContain("/protection");
      }
    }
    expect(stateOf(s.base)).toEqual(before);
  }, 120_000);

  it("keeps everything from whoever is not on its list, and tells nobody who is", async () => {
    await set(s.base, "restricted");
    const before = stateOf(s.base);
    for (const [name, run] of ways(s)) {
      const error = await refused(
        run("colleague"),
        403,
        "base_restricted",
      ).catch((cause: unknown) => {
        throw new Error(name, { cause });
      });
      expect(JSON.stringify(error)).not.toContain("Konto member");
    }
    expect(stateOf(s.base)).toEqual(before);
  }, 120_000);

  it("is changed by whoever is on the list in every one of these ways", async () => {
    await set(s.base, "restricted");
    for (const [name, run] of ways(s)) {
      const response = await run("member");
      expect(response.status, `${name}: ${await response.text()}`).toBeLessThan(
        300,
      );
    }
  }, 120_000);

  it("is no other for accounts that do not see it", async () => {
    for (const to of ["locked", "restricted"] as const) {
      await set(s.base, to);
      for (const who of ["outsider", "instance", "guest"] as const) {
        const path = `/bases/${s.base}`;
        for (const answer of [
          call(who, "GET", `${path}/protection`),
          call(who, "PUT", `${path}/protection`, { protection: "none" }),
          call(
            who,
            "PATCH",
            path,
            { name: "x" },
            {
              "If-Match": '"1"',
            },
          ),
          call(who, "POST", `${path}/tables/${s.wines.id}/entries`, {}),
        ]) {
          await refused(answer, 404, "not_found");
        }
        expect(await getBaseProtection(actor(who), s.base)).toBeNull();
        for (const result of [
          await protectBase(actor(who), s.base, "none"),
          await restrictBase(actor(who), s.base, { accounts: [], groups: [] }),
          await unrestrictBase(actor(who), s.base),
          await listBaseEditorGroups(actor(who), s.base),
        ]) {
          expect(result).toEqual({ status: "not_found" });
        }
        await set(s.base, to);
      }
    }
  });
});

describe("setting it", () => {
  let base: string;
  beforeEach(async () => {
    base = await newBase("Schloss");
  });

  it("locks and unlocks for whoever may edit, a token included, and for nobody else", async () => {
    const path = `/bases/${base}/protection`;
    const { version } = (await getBase(member, base))!;
    expect(
      await ok(call("friend", "PUT", path, { protection: "locked" })),
    ).toMatchObject({ id: base, protection: "locked", version: version + 1 });
    // Again, nothing is changed.
    expect(
      await ok(call("colleague", "PUT", path, { protection: "locked" })),
    ).toMatchObject({ version: version + 1 });
    expect(await ok(call("admin", "GET", path))).toEqual({
      protection: "locked",
      canChange: false,
      restriction: null,
    });
    await refused(
      call("admin", "PUT", path, { protection: "none" }),
      403,
      "forbidden",
    );
    await ok(call("colleague", "PUT", path, { protection: "none" }));
    expect(await getBaseProtection(actor("friend"), base)).toMatchObject({
      protection: "none",
      canChange: true,
    });
  });

  it("leaves the list to whoever manages the base in a session, on it or not", async () => {
    for (const who of ["friend", "admin"] as const) {
      const empty = { accounts: [], groups: [] };
      expect(await restrictBase(actor(who), base, empty)).toEqual({
        status: "forbidden",
      });
      expect(await listBaseEditorGroups(actor(who), base)).toEqual({
        status: "forbidden",
      });
    }
    expect(await listBaseEditorGroups(colleague, base)).toEqual({
      status: "ok",
      groups: [],
    });
    const found = await findPeople(
      colleague,
      { kind: "base_editors", baseId: base },
      { limit: 100 },
    );
    expect(found!.items.map(({ id }) => id).sort()).toEqual(
      [ids.member, ids.colleague, ids.friend].sort(),
    );
    for (const method of ["PUT", "DELETE"]) {
      await refused(
        call(
          "member",
          method,
          `/bases/${base}/editors`,
          method === "PUT" ? {} : undefined,
        ),
        403,
        "token_not_allowed",
      );
    }
    const token = { ...colleague, tokenId: tokenOf("colleague") };
    expect(
      await restrictBase(token, base, { accounts: [], groups: [] }),
    ).toEqual({ status: "forbidden" });

    // The colleague leaves the base to the friend alone, and changes the list without being on it.
    const to = (...names: Name[]) =>
      restrictBase(colleague, base, {
        accounts: names.map((n) => ids[n]),
        groups: [],
      });
    got(await to("friend"), "changed");
    expect(await getBaseProtection(colleague, base)).toEqual({
      protection: "restricted",
      canChange: false,
      restriction: {
        editors: [{ kind: "account", id: ids.friend, name: "Konto friend" }],
        hiddenEditors: 0,
      },
    });
    expect(await getBaseProtection(actor("friend"), base)).toMatchObject({
      canChange: true,
    });
    expect(await protectBase(actor("friend"), base, "locked")).toEqual(
      RESTRICTED,
    );
    expect(await protectBase(actor("friend"), base, "none")).toEqual(
      RESTRICTED,
    );
    got(await to("friend", "member"), "changed");
    // Nobody who may not edit there, whom the account does not know or who is not even an account.
    for (const id of [ids.admin, ids.outsider, randomUUID(), "x"]) {
      expect(
        await restrictBase(colleague, base, { accounts: [id], groups: [] }),
      ).toEqual({ status: "unknown_editor" });
    }
    expect(
      (await getBaseProtection(colleague, base))!.restriction,
    ).toMatchObject({ editors: [{ id: ids.friend }, { id: ids.member }] });
    got(await unrestrictBase(colleague, base), "changed");
    expect(await getBaseProtection(colleague, base)).toMatchObject({
      protection: "none",
      canChange: true,
      restriction: null,
    });
  });

  it("follows a group on the list, and ends with neither the group nor the right", async () => {
    const group =
      sql(`WITH g AS (INSERT INTO app.account_group (id, workspace_id, name)
  VALUES (gen_random_uuid(), '${ws.own}', 'Keller ${base.slice(0, 8)}') RETURNING id) SELECT id FROM g`);
    admin(`INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids.friend}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id) VALUES ('${base}', '${ws.own}', 'base', '${group}', ${role("project_editor")});`);
    got(
      await restrictBase(member, base, { accounts: [], groups: [group] }),
      "changed",
    );
    const table = () =>
      call("colleague", "POST", `/bases/${base}/tables`, { name: "Neu" });
    await refused(table(), 403, "base_restricted");
    expect(await getBaseProtection(actor("friend"), base)).toMatchObject({
      canChange: true,
    });
    admin(
      `INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids.colleague}');`,
    );
    await ok(table(), 201);
    admin(`DELETE FROM app.account_group WHERE id = '${group}';`);
    expect(await getBaseProtection(member, base)).toMatchObject({
      protection: "restricted",
      canChange: false,
      restriction: { editors: [], hiddenEditors: 0 },
    });
    // The list gives nobody the right to edit.
    got(await only(base, "friend"), "changed");
    admin(
      `UPDATE app.place_member SET role_id = ${role("project_viewer")} WHERE place_id = '${base}' AND user_id = '${ids.friend}';`,
    );
    expect(await getBaseProtection(actor("friend"), base)).toMatchObject({
      canChange: false,
    });
  });

  it("lets a locked base be archived and deleted, a restricted one only by those on the list", async () => {
    const version = () => versionOf("base", base);
    await set(base, "locked");
    const archive = (who: Name, archived: boolean) =>
      call(
        who,
        "PATCH",
        `/bases/${base}`,
        { archived },
        {
          "If-Match": `"${version()}"`,
        },
      );
    await ok(archive("colleague", true));
    await ok(archive("colleague", false));
    got(await deletePlace("base", colleague, base, version()), "deleted");
    got(await restorePlace("base", colleague, base, version()), "restored");
    expect(await getBaseProtection(member, base)).toMatchObject({
      protection: "locked",
    });

    await set(base, "restricted");
    await refused(archive("colleague", true), 403, "base_restricted");
    expect(await deletePlace("base", colleague, base, version())).toEqual(
      RESTRICTED,
    );
    await ok(archive("member", true));
    await ok(archive("member", false));
    got(await deletePlace("base", member, base, version()), "deleted");
  });

  it("leaves open what does not change it", async () => {
    const table = await newTable(member, base, "Weine");
    const entry = await addEntry(member, table, { [table.name]: "Riesling" });
    for (const to of ["locked", "restricted"] as const) {
      await set(base, to);
      const E = `/bases/${base}/tables/${table.id}`;
      const comment = await call(
        "colleague",
        "POST",
        `${E}/entries/${entry}/comments`,
        {
          body: "Wirklich?",
        },
      );
      expect(comment.status, await comment.text()).toBe(201);
      const view = await ok(
        call("admin", "POST", `${E}/views`, {
          name: "Meine",
          presentation: "table",
          options: {},
        }),
        201,
      );
      await ok(
        call(
          "admin",
          "PATCH",
          `${E}/views/${view.id}`,
          { name: "Eigene" },
          {
            "If-Match": '"1"',
          },
        ),
      );
      await upload(colleague, { baseId: base }, `${to}.txt`, "Datei");
    }
  });
});

describe("rules", () => {
  const E = "entry.created" as const;
  async function withRule(who: Actor, to: "set" | "notify" = "set") {
    const base = await newBase("Regeln");
    const table = await newTable(member, base, "Weine");
    const amount = (
      await addField(member, table, { name: "Bestand", type: "number" })
    ).id;
    const rule = got(
      await createBaseAutomation(who, base, {
        trigger: { type: E, tableId: table.id },
        action:
          to === "set"
            ? { type: "set_field", fieldId: amount, value: 7 }
            : { type: "notify", accountId: ids.colleague },
      } as Parameters<typeof createBaseAutomation>[2]),
      "created",
    ).automation;
    const seen = async () =>
      got(await getBaseAutomation(member, base, rule.id), "ok").automation;
    return { base, table, amount, rule, seen };
  }

  it("are set by nobody for a protected base", async () => {
    const { base, table, amount, rule } = await withRule(colleague);
    for (const [to, answer] of [
      ["locked", LOCKED],
      ["restricted", RESTRICTED],
    ] as const) {
      await set(base, to);
      const before = stateOf(base);
      const input = {
        trigger: { type: E, tableId: table.id },
        action: { type: "set_field", fieldId: amount, value: 1 },
      } as Parameters<typeof createBaseAutomation>[2];
      const { version } = got(
        await getBaseAutomation(colleague, base, rule.id),
        "ok",
      ).automation;
      expect(await createBaseAutomation(colleague, base, input)).toEqual(
        answer,
      );
      expect(
        await changeBaseAutomation(colleague, base, rule.id, {
          version,
          active: false,
        }),
      ).toEqual(answer);
      expect(
        await removeBaseAutomation(colleague, base, rule.id, version),
      ).toEqual(answer);
      expect(stateOf(base)).toEqual(before);
    }
  });

  it("halt once their account is not on the list, and go on by whoever is", async () => {
    const { base, table, amount, seen } = await withRule(colleague);
    await set(base, "restricted");
    const entry = await addEntry(member, table, { [table.name]: "Riesling" });
    const halted = await waitFor(seen, ({ active }) => !active, 60_000, 200);
    expect(halted).toMatchObject({
      active: false,
      pauseReason: "base_restricted",
    });
    expect(
      sql(`SELECT doc ? '${amount}' FROM app.base_entry WHERE id = '${entry}'`),
    ).toBe("f");

    got(
      await changeBaseAutomation(member, base, halted.id, {
        version: halted.version,
        active: true,
      }),
      "changed",
    );
    const next = await addEntry(member, table, { [table.name]: "Merlot" });
    await waitFor(
      async () =>
        sql(
          `SELECT doc ->> '${amount}' FROM app.base_entry WHERE id = '${next}'`,
        ),
      (value) => value === "7",
      60_000,
      200,
    );
  }, 120_000);

  it("go on when they change nothing in the base", async () => {
    const { base, table, seen } = await withRule(colleague, "notify");
    await set(base, "restricted");
    await addEntry(member, table, { [table.name]: "Riesling" });
    await waitFor(
      async () =>
        countOf(
          "automation_run",
          `t.automation_id = '${(await seen()).id}' AND t.status = 'done'`,
        ),
      (count) => count === 1,
      60_000,
      200,
    );
    expect(await seen()).toMatchObject({ active: true, pauseReason: null });
  }, 90_000);

  it("fail for what happened before the base was locked, and stay switched on", async () => {
    const { base, table, amount, rule, seen } = await withRule(member);
    // In one transaction, so that no worker is faster.
    const entry = await withActingAccount(member, async () =>
      addEntry(member, table, { [table.name]: "Riesling" }),
    );
    await set(base, "locked");
    const { reason } = await waitFor(
      async () =>
        got(await listBaseAutomationRuns(member, base, rule.id, ALL), "ok")
          .items[0]!,
      (run) => run && run.status !== "waiting",
      60_000,
      200,
    );
    const value = sql(
      `SELECT doc ->> '${amount}' FROM app.base_entry WHERE id = '${entry}'`,
    );
    // The worker may have been there first.
    expect([reason, value]).toEqual(
      reason === null ? [null, "7"] : ["base_locked", ""],
    );
    expect(await seen()).toMatchObject({ active: true });
  }, 90_000);
});

describe("from somewhere else", () => {
  it("no link of another base reaches a protected one through its other side", async () => {
    const [base, elsewhere] = [
      await newBase("Keller"),
      await newBase("Einkauf"),
    ];
    const wines = await newTable(member, base, "Weine");
    const orders = await newTable(member, elsewhere, "Bestellungen");
    const linkTo = (name: string, otherSide?: string) =>
      createBaseField(colleague, elsewhere, orders.id, {
        name,
        type: "link",
        link: {
          kind: "entry",
          tableId: wines.id,
          multiple: true,
          ...(otherSide && { otherSide: { name: otherSide, multiple: true } }),
        },
      });
    const both = got(await linkTo("Wein", "Bestellt"), "created").field.id;
    const wine = await addEntry(member, wines, { [wines.name]: "Riesling" });
    const order = await addEntry(member, orders, {
      [orders.name]: "Erste",
      [both]: [wine],
    });
    const change = (values: Record<string, unknown>) =>
      changeBaseEntry(colleague, elsewhere, orders.id, order, {
        version: versionOf("base_entry", order),
        values,
      });
    for (const to of ["locked", "restricted"] as const) {
      await set(base, to);
      const before = stateOf(base);
      expect(await change({ [both]: [] })).toMatchObject({
        status: "invalid_value",
        fieldId: both,
      });
      expect((await linkTo("Noch einer", "Auch bestellt")).status).not.toBe(
        "created",
      );
      // What is only in the other base goes on, also a link without another side.
      got(await change({ [orders.name]: `Bestellung ${to}` }), "changed");
      const own = got(await linkTo(`Hin ${to}`), "created").field.id;
      got(await change({ [own]: [wine] }), "changed");
      expect(stateOf(base)).toEqual(before);
    }
    await set(base, "none");
    got(await change({ [both]: [] }), "changed");
  });

  it("no app changes a protected base, and its draft goes on", async () => {
    const base = await newBase("Portal");
    const table = await newTable(member, base, "Weine");
    const amount = (
      await addField(member, table, { name: "Bestand", type: "number" })
    ).id;
    const entry = await addEntry(member, table, {
      [table.name]: "Riesling",
      [amount]: 1,
    });
    const button = (
      await addField(member, table, { name: "Knopf", type: "button" })
    ).id;
    const rule = got(
      await createBaseAutomation(member, base, {
        trigger: {
          type: "entry.button_pressed",
          ...{ tableId: table.id, fieldId: button },
        },
        action: { type: "set_field", fieldId: amount, value: 7 },
      }),
      "created",
    ).automation.id;
    const pageId = createBlockId();
    const blockIds = { form: createBlockId(), button: createBlockId() };
    const frame = (y: number) => ({ x: 0, y, w: 12, h: 1 });
    const document = (name = "Weine") =>
      ({
        version: 1,
        pages: [
          {
            ...{ id: pageId, name, kind: "list", tableId: table.id },
            blocks: [
              {
                ...{ id: createBlockId(), x: 0, y: 0, w: 12, h: 1 },
                ...{ type: "field", fieldId: amount, editable: true },
              },
              {
                ...{ id: blockIds.form, ...frame(1), type: "form" },
                ...{ tableId: table.id, fields: [{ fieldId: table.name }] },
              },
              {
                ...{ id: blockIds.button, ...frame(2), type: "button" },
                ...{ ruleId: rule, label: "Los" },
              },
            ],
          },
        ],
      }) as unknown as AppDocument;
    const app = got(
      await createBaseApp(member, base, {
        name: "Portal",
        document: document(),
      }),
      "created",
    ).app.id;
    got(await publishBaseApp(member, base, app, { version: 1 }), "published");
    for (const n of ["guest", "member"] as const) {
      got(
        await giveAppAccess(member, base, app, {
          holder: { accountId: ids[n] },
          level: "edit",
        }),
        "granted",
      );
    }
    const place = { appId: app, pageId, blockId: null };
    const change = async (who: Actor, value: number) =>
      changeAppEntry(who, place, entry, {
        state: (await getAppEntry(who, place, entry))!.state ?? "none",
        values: { [amount]: value },
      });
    const send = (who: Actor, name: string) =>
      sendAppForm(
        who,
        { appId: app, pageId, blockId: blockIds.form },
        { [table.name]: name },
      );
    const press = (who: Actor) =>
      pressAppButton(
        who,
        { appId: app, pageId, blockId: blockIds.button },
        entry,
      );
    const guest = actor("guest");
    got(await change(guest, 2), "changed");
    got(await send(guest, "Merlot"), "sent");
    let version = 1;
    for (const to of ["locked", "restricted"] as const) {
      await set(base, to);
      const before = stateOf(base);
      expect(await change(guest, 9)).toEqual({ status: "forbidden" });
      expect(await send(guest, "Zu spät")).toEqual({ status: "forbidden" });
      expect(await press(guest)).toEqual({ status: "forbidden" });
      expect(await openApp(guest, app)).not.toBeNull();
      expect(stateOf(base)).toEqual(before);
      got(
        await saveBaseAppDraft(colleague, base, app, {
          version: version++,
          document: document(to),
        }),
        "saved",
      );
    }
    await set(base, "none");
    got(await change(guest, 3), "changed");
    got(await send(guest, "Silvaner"), "sent");
    got(await press(guest), "pressed");
  });

  it("neither an undo nor a conversion that was prepared before goes through", async () => {
    const base = await newBase("Verlauf");
    const table = await newTable(member, base, "Weine");
    const note = (
      await addField(member, table, { name: "Notiz", type: "text" })
    ).id;
    await addEntry(member, table, { [table.name]: "Riesling", [note]: "1" });
    const lineId = got(await listBaseHistory(colleague, base, ALL), "ok")
      .items[0]!.id;
    const undo = async () =>
      got(await previewBaseUndo(colleague, base, { lineId }), "ok").preview;
    const { state } = await undo();
    const conversion = got(
      await previewBaseConversion(colleague, base, table.id, note, "number"),
      "ok",
    ).preview;
    const convert = () =>
      convertBaseField(colleague, base, table.id, note, {
        type: "number",
        state: conversion.state,
      });
    for (const [at, answer] of [
      ["locked", LOCKED],
      ["restricted", RESTRICTED],
    ] as const) {
      await set(base, at);
      const before = stateOf(base);
      expect(await undoBaseHistory(colleague, base, { lineId, state })).toEqual(
        answer,
      );
      expect(await convert()).toEqual(answer);
      expect(stateOf(base)).toEqual(before);
    }
    await set(base, "none");
    got(
      await undoBaseHistory(colleague, base, {
        lineId,
        state: (await undo()).state,
      }),
      "ok",
    );
  });

  it("no import that was prepared before writes anything", async () => {
    const base = await newBase("Import");
    type Import = Doc & { status: string; errorCode: string | null };
    const own = await ok<Import>(
      call("colleague", "POST", `/bases/${base}/imports`, {
        format: "qatlas-one-base",
      }),
      201,
    );
    const path = `/base-imports/${own.id}`;
    const settled = async () => {
      await waitFor(
        async () =>
          sql(`SELECT status FROM app.base_import WHERE id = '${own.id}'`),
        (status) => !["reading", "previewing", "executing"].includes(status),
        60_000,
        200,
      );
      return ok<Import>(call("colleague", "GET", path));
    };
    const step = (name: string, { version }: Import) =>
      call("colleague", "POST", `${path}/${name}`, undefined, {
        "If-Match": `"${version}"`,
      });
    await ok(
      call("colleague", "POST", `${path}/content`, {
        format: "qatlas-one-base",
        formatVersion: 1,
        source: base,
        base: { name: "Quelle" },
        tables: [
          {
            ...{ id: "t", name: "Neue" },
            fields: [{ id: "n", name: "Name", type: "text" }],
            entries: [{ id: "e", values: { n: "Eins" } }],
          },
        ],
      }),
      201,
    );
    await ok(step("reading", own));
    await ok(step("preview", await settled()));
    const ready = await settled();
    expect(ready).toMatchObject({ status: "previewed", errorCode: null });
    for (const [to, status, code] of [
      ["locked", 409, "base_locked"],
      ["restricted", 403, "base_restricted"],
    ] as const) {
      await set(base, to);
      await refused(step("execution", ready), status, code);
    }
    expect(countOf("base_table", `t.base_id = '${base}'`)).toBe(0);
    await set(base, "none");
    await ok(step("execution", await settled()));
    expect(await settled()).toMatchObject({ status: "executed" });
  }, 120_000);

  it("leaves the place on a page to whoever edits the page", async () => {
    const base = await newBase("Eingebettet");
    const table = await newTable(member, base, "Weine");
    await set(base, "restricted");
    const page = await ok(
      call(
        "colleague",
        "POST",
        `/teamspaces/${team.teamspace}/pages`,
        newPage("Mit Base"),
      ),
      201,
    );
    const before = stateOf(base);
    await ok(
      call("colleague", "POST", `/pages/${page.id}/base-views`, {
        ...{ baseId: base, tableId: table.id, presentation: "table" },
        options: {},
      }),
      201,
    );
    expect(stateOf(base)).toEqual(before);
  });
});

describe("the runtime role", () => {
  it("writes nothing past a protection, whatever the operation forgets", async () => {
    const s = await store();
    const statements = [
      `UPDATE base SET name = 'x' WHERE id = '${s.base}';`,
      `UPDATE base_table SET name = 'x' WHERE id = '${s.wines.id}';`,
      `UPDATE base_field SET name = 'x' WHERE id = '${s.amount}';`,
      `UPDATE base_field_option SET name = 'x' WHERE id = '${s.option}';`,
      `UPDATE base_view SET name = 'x' WHERE id = '${s.view}';`,
      `SELECT * FROM app.trash_base_field('${s.spare}');`,
      `SELECT * FROM app.trash_base_table('${s.old.id}');`,
      `SELECT * FROM app.set_base_formulas('${s.wines.id}', '[{"id": "${s.twice}", "version": 1, "source": "2", "result": {"type": "number"}, "stored": true, "bases": [], "uses": []}]');`,
      `UPDATE automation SET account_id = '${ids.colleague}', paused_at = now(), pause_reason = 'manual' WHERE id = '${s.rule.id}';`,
      `INSERT INTO base_diagram_position (base_id, workspace_id, table_id, x, y) VALUES ('${s.base}', '${ws.own}', '${s.wines.id}', 1, 1);`,
    ];
    for (const [to, message] of [
      ["locked", "the base is locked"],
      ["restricted", "the base is restricted"],
    ] as const) {
      await set(s.base, to);
      const before = stateOf(s.base);
      for (const statement of statements) {
        expect(acting("colleague", statement), statement).toContain(message);
      }
      expect(stateOf(s.base)).toEqual(before);
    }
  }, 60_000);

  it("sets no restriction by itself and reads no list", async () => {
    const base = await newBase("Direkt");
    await set(base, "restricted");
    for (const statement of [
      "SELECT * FROM base_editor;",
      `INSERT INTO base_editor (base_id, workspace_id, user_id) VALUES ('${base}', '${ws.own}', '${ids.colleague}');`,
      `UPDATE base SET restricted = false WHERE id = '${base}';`,
      `UPDATE base SET protection = 'locked' WHERE id = '${base}';`,
    ]) {
      expect(acting("colleague", statement), statement).toContain("ERROR");
    }
    // Neither do the functions tell or do more for whoever does not manage the base.
    for (const who of ["friend", "admin", "outsider", "instance"] as const) {
      for (const call of [
        `app.restrict_base('${base}', ARRAY['${ids[who]}']::uuid[], '{}')`,
        `app.unrestrict_base('${base}')`,
      ]) {
        expect(acting(who, `SELECT ${call};`), who).toContain("ERROR");
      }
      expect(
        acting(
          who,
          `SELECT 'n' || count(*) FROM app.base_editor_candidates('${base}');`,
        ),
      ).toContain("n0");
    }
    for (const who of ["outsider", "instance", "guest"] as const) {
      expect(
        acting(
          who,
          `SELECT 'n' || count(*) FROM app.base_editors_seen('${base}');`,
        ),
      ).toContain("n0");
      expect(
        acting(
          who,
          `SELECT 'r' || COALESCE(app.base_refusal('${base}'), '-');`,
        ),
      ).toMatch(/r(-|restricted)/);
    }
    expect(await getBaseProtection(member, base)).toMatchObject({
      restriction: { editors: [{ id: ids.member }] },
    });
  });
});

describe("in the moment of locking", () => {
  /** A transaction of the account that has done this and waits to be committed. */
  async function holding(who: Name, statements: string) {
    const session = psqlConnection();
    let out = "";
    session.stdout!.setEncoding("utf8");
    session.stdout!.on("data", (chunk: string) => (out += chunk));
    session.stdin!.write(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true);
${statements}
\\echo ready
`);
    await waitFor(
      async () => out,
      (text) => text.includes("ready"),
      30_000,
      20,
    );
    expect(out).not.toContain("ERROR");
    return async () => {
      const closed = new Promise((done) => session.on("close", done));
      session.stdin!.end("COMMIT;\n");
      await closed;
      expect(out).not.toContain("ERROR");
    };
  }
  /** Whether it is still under way after a while. */
  const waits = async (work: Promise<unknown>) =>
    (await Promise.race([work.then(() => "done"), wait(1_500)])) === undefined;

  let base: string;
  let table: Table;
  let entry: string;
  const change = () =>
    call(
      "colleague",
      "PATCH",
      `/bases/${base}/tables/${table.id}/entries/${entry}`,
      { values: { [table.name]: "Danach" } },
      { "If-Match": `"${versionOf("base_entry", entry)}"` },
    );
  beforeEach(async () => {
    base = await newBase("Gleichzeitig");
    table = await newTable(member, base, "Weine");
    entry = await addEntry(member, table, { [table.name]: "Vorher" });
  });

  it("an open value is refused once the lock holds, and stays with whoever entered it", async () => {
    for (const [statement, status, code] of [
      [
        `UPDATE base SET protection = 'locked' WHERE id = '${base}';`,
        ...[409, "base_locked"],
      ],
      [
        `SELECT app.restrict_base('${base}', ARRAY['${ids.member}']::uuid[], '{}');`,
        ...[403, "base_restricted"],
      ],
    ] as [string, number, string][]) {
      const commit = await holding("member", statement);
      const answer = change();
      expect(await waits(answer)).toBe(true);
      await commit();
      await refused(answer, status, code);
      expect(
        sql(
          `SELECT doc ->> '${table.name}' FROM app.base_entry WHERE id = '${entry}'`,
        ),
      ).toBe("Vorher");
      await set(base, "none");
    }
    await ok(change());
  });

  it("a lock waits for a change that is under way", async () => {
    const commit = await holding(
      "colleague",
      `UPDATE base_table SET name = 'Unterwegs' WHERE id = '${table.id}';`,
    );
    const locking = protectBase(member, base, "locked");
    expect(await waits(locking)).toBe(true);
    await commit();
    got(await locking, "changed");
    expect(
      sql(`SELECT name FROM app.base_table WHERE id = '${table.id}'`),
    ).toBe("Unterwegs");
    await refused(change(), 409, "base_locked");
  });
});

it("tells a token that is limited to some places nothing about the list", async () => {
  const base = await newBase("Begrenzt");
  await set(base, "restricted");
  const limited = createApiTokenValue();
  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${ids.member}', 'Ort', '${limited.hash}', '${limited.displayPrefix}', '{}', '{${base}}');`);
  const path = `/bases/${base}/protection`;
  expect(await ok(call(limited, "GET", path))).toEqual({
    protection: "restricted",
    canChange: true,
    restriction: { editors: null, hiddenEditors: null },
  });
});
