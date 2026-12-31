import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { appAccessEndpoints } from "@/lib/api/endpoints/app-access";
import { baseHandoverPreviewSchema } from "@/lib/api/endpoints/uebergabe";
import type { Actor } from "@/lib/auth/actor";
import {
  changeAppAccess,
  createBaseApp,
  deleteBaseApp,
  duplicateBaseApp,
  endAppAccess,
  getAppAccessChoices,
  getAppOrigin,
  getBaseApp,
  getBaseAppDraft,
  giveAppAccess,
  listAppGrants,
  listBaseAppsWithUse,
  listGrantedApps,
  openApp,
  openBaseApp,
  prepareAppGuest,
  publishBaseApp,
  restoreBaseApp,
  saveBaseAppDraft,
  type AppGrant,
  type AppGrantHolder,
  type AppLevel,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import {
  changeBaseField,
  changeBaseView,
  createBase,
  createBaseFieldOption,
  createBaseView,
  deleteBaseField,
  getBaseField,
  restoreBaseField,
} from "@/lib/bases";
import { handOverBases, previewBaseHandover } from "@/lib/bases/handover";
import { addGroupMember, changeGroupLead } from "@/lib/groups";
import type { Mail } from "@/lib/mail";
import { createBlockId } from "@/lib/pages/format/ids";
import { createApiTokenValue } from "@/lib/tokens/token";
import { listMembers } from "@/lib/workspaces/members";
import { got } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  newOwnBase,
  newTable,
} from "./bases-persoenlich-daten";
import {
  acting,
  actor,
  admin,
  as,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  status,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { changeCursorAt } from "./change-cursor";
import { baseUrl, compose, psqlSession } from "./stack";

// Access to a single app: who gives it, what it opens and how it ends. The operations run against the runtime role
// through psql-db.ts. The owner of the workspace manages the base, the admin only sees it. Member, friend and
// colleague are members of the workspace without a role in it, the guest is in no place at all.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  checkWorkspacePermission: (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  }),
}));
vi.mock("@/lib/auth/config", async (original) => ({
  ...(await original<object>()),
  readAuthEnv: () => ({ publicUrl: new URL("http://app.test") }),
}));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
const guest = actor("guest");
/** Without any right in the base. */
const OTHERS = ["member", "friend", "colleague", "guest", "outsider"] as const;
const NOT_FOUND = { status: "not_found" };
const FORBIDDEN = { status: "forbidden" };
/** One word each that nothing else has, for what the app does not show. */
const hidden = {
  base: `geheimbase${run}`,
  table: `geheimtabelle${run}`,
  field: `geheimfeld${run}`,
  option: `geheimoption${run}`,
  value: `geheimwert${run}`,
  condition: `geheimbedingung${run}`,
  page: `geheimseite${run}`,
  text: `geheimtext${run}`,
};

let base: string;
let orders: Awaited<ReturnType<typeof newTable>>;
let customers: Awaited<ReturnType<typeof newTable>>;
const field = {} as Record<
  "amount" | "secret" | "state" | "customer" | "person",
  string
>;
let open: string;
let view: string;
let entry: string;

const frame = (y: number) => ({ id: createBlockId(), x: 0, y, w: 12, h: 1 });
const text = (y: number, said: string, visibleTo?: string[]) => ({
  ...frame(y),
  type: "text" as const,
  text: said,
  ...(visibleTo && { visibleTo }),
});
const page = (name: string, blocks: object[], visibleTo?: string[]) => ({
  id: createBlockId(),
  name,
  kind: "free",
  blocks,
  ...(visibleTo && { visibleTo }),
});
/** A portal that shows some of the orders, with all that nobody who only uses it may notice. */
const portal = (...more: object[]) =>
  ({
    version: 1,
    pages: [
      page("Übersicht", [
        {
          ...frame(0),
          type: "view",
          viewId: view,
          editable: [field.amount, field.secret],
          filter: {
            match: "all",
            conditions: [
              {
                fieldId: field.secret,
                comparison: "ne",
                values: [hidden.condition],
              },
            ],
          },
        },
        {
          ...frame(1),
          type: "form",
          tableId: orders.id,
          fields: [
            { fieldId: orders.name, required: true },
            { fieldId: field.secret, label: "Hinweis" },
          ],
          presets: [{ fieldId: field.state, value: open }],
        },
        text(2, hidden.text, []),
      ]),
      {
        id: createBlockId(),
        name: "Bestellungen",
        kind: "list",
        tableId: orders.id,
        subtitleFieldId: field.amount,
        own: [field.customer, field.person],
        blocks: [
          {
            ...frame(0),
            type: "field",
            fieldId: field.amount,
            editable: true,
          },
          { ...frame(1), type: "linked", fieldId: field.customer },
        ],
      },
      page(hidden.page, [], []),
      ...more,
    ],
  }) as unknown as AppDocument;

async function newApp(
  document: AppDocument = portal(),
  { at = base, by = owner, name = `Portal ${randomUUID()}` } = {},
): Promise<string> {
  const { id } = got(
    await createBaseApp(by, at, { name, document }),
    "created",
  ).app;
  await publish(id, 1, { at, by });
  return id;
}
const publish = async (
  app: string,
  version: number,
  { at = base, by = owner } = {},
) => got(await publishBaseApp(by, at, app, { version }), "published");
/** Saves and publishes. */
async function show(app: string, version: number, document: AppDocument) {
  got(await saveBaseAppDraft(owner, base, app, { version, document }), "saved");
  return publish(app, version + 1);
}
const give = async (
  app: string,
  holder: AppGrantHolder,
  level: AppLevel = "view",
  { at = base, by = owner } = {},
): Promise<AppGrant> =>
  got(await giveAppAccess(by, at, app, { holder, level }), "granted").grant;
const take = async (app: string, { id, version }: AppGrant) =>
  got(await endAppAccess(owner, base, app, id, version), "ended");
const account = (n: Name) => ({ accountId: ids[n] });
function newToken(n: Name, columns = "", values = ""): Actor {
  const tokenId = randomUUID();
  const { hash, displayPrefix } = createApiTokenValue();
  admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix${columns && `, ${columns}`})
  VALUES ('${tokenId}', '${ids[n]}', 't', '${hash}', '${displayPrefix}'${values && `, ${values}`});`);
  return { accountId: ids[n], tokenId };
}
async function newGroup(...members: Name[]): Promise<string> {
  const id = randomUUID();
  admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'Gruppe ${id}');
${members.map((n) => `INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${id}', '${ws.own}', '${ids[n]}');`).join("\n")}`);
  return id;
}
const listed = async (who: Actor, workspace = ws.own) => {
  const list = await listGrantedApps(who, workspace, {
    limit: 100,
    after: null,
  });
  return list && list.items.map(({ id }) => id);
};
const pagesOf = async (who: Actor, app: string) =>
  (await openApp(who, app))?.pages.map(({ name }) => name) ?? null;
const textsOf = async (who: Actor, app: string) =>
  (await openApp(who, app))?.pages.flatMap(({ blocks }) =>
    blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])),
  ) ?? null;
/** All that an answer says, but for what every answer has of its own. */
async function said(response: Response): Promise<string> {
  const head = [...response.headers].filter(
    ([name]) => !/^(date|ratelimit|x-ratelimit)/i.test(name),
  );
  return JSON.stringify([response.status, head, await response.text()]);
}

beforeAll(async () => {
  setUp();
  base = got(await createBase(owner, ws.own, { name: hidden.base }), "created")
    .base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
  orders = await newTable(owner, base, hidden.table);
  customers = await newTable(owner, base, `Kunden ${hidden.table}`);
  const add = async (
    table: typeof orders,
    input: Parameters<typeof addField>[2],
  ) => (await addField(owner, table, input)).id;
  field.amount = await add(orders, { name: "Betrag", type: "number" });
  field.secret = await add(orders, { name: hidden.field, type: "text" });
  field.state = await add(orders, {
    name: `Status ${hidden.field}`,
    type: "single_select",
  });
  field.person = await add(customers, { name: hidden.field, type: "person" });
  field.customer = await add(orders, {
    name: "Kunde",
    type: "link",
    link: { kind: "entry", tableId: customers.id, multiple: true },
  });
  open = got(
    await createBaseFieldOption(owner, base, orders.id, field.state, {
      name: hidden.option,
      color: "gray",
    }),
    "created",
  ).option.id;
  const made = got(
    await createBaseView(owner, base, orders.id, {
      name: "Offene",
      presentation: "table",
      options: {
        fields: [field.amount],
        filter: {
          conditions: [
            { fieldId: field.state, comparison: "eq", values: [open] },
          ],
        },
        sort: [
          { fieldId: field.secret, descending: true },
          { fieldId: field.amount, descending: false },
        ],
        group: { fieldId: field.state },
        widths: { [field.secret]: 200, [field.amount]: 120 },
        summaries: { [field.secret]: "count", [field.amount]: "sum" },
      },
    }),
    "created",
  ).view;
  view = got(
    await changeBaseView(owner, base, orders.id, made.id, {
      version: made.version,
      shared: true,
    }),
    "changed",
  ).view.id;
  entry = await addEntry(owner, orders, {
    [orders.name]: hidden.value,
    [field.secret]: hidden.value,
    [field.state]: open,
  });
}, 120_000);
/** Accounts beyond those of setUp. */
const more: string[] = [];
afterAll(() => {
  tearDown();
  for (const id of more) admin(`DELETE FROM app.auth_user WHERE id = '${id}';`);
});

describe("giving access", () => {
  /** Every operation about it, with a grant that is there and one that is not. */
  const attempts = (who: Actor, app: string, grant: string) => ({
    list: listAppGrants(who, base, app, { limit: 10, after: null }),
    choose: getAppAccessChoices(who, base, app),
    give: giveAppAccess(who, base, app, {
      holder: account("friend"),
      level: "edit",
    }),
    invite: prepareAppGuest(new Headers(), who, base, app, {
      email: `niemand-${run}@qatlas-one.test`,
    }),
    change: changeAppAccess(who, base, app, grant, {
      version: 1,
      level: "edit",
    }),
    end: endAppAccess(who, base, app, grant, 1),
  });

  it("is for whoever manages the base, in person", async () => {
    const app = await newApp();
    const grant = await give(app, account("guest"));
    for (const of of [app, randomUUID()]) {
      for (const [who, answer] of [
        [actor("admin"), FORBIDDEN],
        [newToken("owner"), FORBIDDEN],
        ...OTHERS.map((n) => [actor(n), NOT_FOUND] as const),
      ] as const) {
        for (const id of [grant.id, randomUUID()]) {
          for (const [name, attempt] of Object.entries(attempts(who, of, id))) {
            expect(await attempt, `${who.accountId} ${name}`).toEqual(answer);
          }
        }
      }
    }
    // Nor does the database let them.
    for (const n of ["admin", ...OTHERS] as const) {
      const out = acting(
        n,
        `SELECT 'sees ' || count(*) FROM app.base_app_access;
WITH x AS (UPDATE app.base_app_access SET level = 'edit' RETURNING 1) SELECT 'changes ' || count(*) FROM x;
WITH x AS (DELETE FROM app.base_app_access RETURNING 1) SELECT 'takes ' || count(*) FROM x;
INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, user_id, level, created_by)
  VALUES (gen_random_uuid(), '${ws.own}', '${base}', '${app}', '${ids[n]}', 'edit', '${ids[n]}') RETURNING 'gives';`,
      );
      expect(out, n).toContain("sees 0\nchanges 0\ntakes 0\n");
      expect(out, n).toContain("violates row-level security policy");
      expect(out, n).not.toContain("gives");
    }
    const { items } = got(
      await listAppGrants(owner, base, app, { limit: 10, after: null }),
      "ok",
    );
    expect(items).toEqual([grant]);
    expect(grant).toMatchObject({
      version: 1,
      level: "view",
      holder: { kind: "account", id: ids.guest, external: true },
    });
  });

  it("takes members and groups of the workspace alone, once each", async () => {
    const app = await newApp();
    const other = await newApp();
    const group = await newGroup("friend");
    const tried = (holder: AppGrantHolder, at = base) =>
      giveAppAccess(owner, at, app, { holder, level: "view" });
    for (const id of [ids.outsider, randomUUID(), "keine"]) {
      expect(await tried({ accountId: id })).toEqual({
        status: "not_workspace_member",
      });
      expect(await tried({ groupId: id })).toEqual({ status: "unknown_group" });
    }
    const elsewhere = await newOwnBase(owner, "Anderswo");
    expect(await tried(account("friend"), elsewhere)).toEqual(NOT_FOUND);

    const [single, all] = [
      await give(app, account("friend")),
      await give(app, { groupId: group }, "edit"),
    ];
    for (const holder of [account("friend"), { groupId: group }]) {
      expect(await tried(holder)).toEqual({ status: "already_granted" });
    }
    // A grant belongs to its app.
    for (const attempt of [
      changeAppAccess(owner, base, other, single.id, {
        version: 1,
        level: "edit",
      }),
      endAppAccess(owner, base, other, single.id, 1),
      endAppAccess(owner, elsewhere, app, single.id, 1),
    ]) {
      expect(await attempt).toEqual(NOT_FOUND);
    }
    const changed = got(
      await changeAppAccess(owner, base, app, single.id, {
        version: 1,
        level: "edit",
      }),
      "changed",
    ).grant;
    expect(changed).toEqual({ ...single, version: 2, level: "edit" });
    expect(await endAppAccess(owner, base, app, single.id, 1)).toEqual({
      status: "version_conflict",
      currentVersion: 2,
    });
    // People first, then groups, page by page.
    const first = got(
      await listAppGrants(owner, base, app, { limit: 1, after: null }),
      "ok",
    );
    const second = got(
      await listAppGrants(owner, base, app, { limit: 1, after: first.next }),
      "ok",
    );
    expect([first.items, second.items, second.next]).toEqual([
      [changed],
      [all],
      null,
    ]);
    expect(all.holder).toMatchObject({ kind: "group", memberCount: 1 });
    const choices = async (of: string) =>
      got(await getAppAccessChoices(owner, base, of), "ok");
    const named = (list: { id: string }[]) => list.map(({ id }) => id);
    expect(named((await choices(app)).groups)).not.toContain(group);
    const elsewhereToo = await choices(other);
    expect(named(elsewhereToo.groups)).toContain(group);
    expect(elsewhereToo).toMatchObject({ takesGroups: true, canInvite: true });
  });

  it("is not given by filling a group without managing the base", async () => {
    const people = [ids.admin, ids.owner].map((id) => `'${id}'`).join(",");
    admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${people});
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${people});`);
    const app = await newApp();
    const group = await newGroup("friend");
    const add = (by: Name, n: Name) =>
      addGroupMember(actor(by), ws.own, group, ids[n]);
    // The admin manages the groups and only sees the base.
    expect(await add("admin", "member")).toEqual({ status: "added" });
    await give(app, { groupId: group });
    const refused = { status: "group_not_assignable" };
    const direct = () =>
      acting(
        "admin",
        `INSERT INTO app.account_group_member (group_id, workspace_id, user_id)
  VALUES ('${group}', '${ws.own}', '${ids.admin}');`,
      );
    const refuses = async () => {
      expect(await add("admin", "admin")).toEqual(refused);
      expect(await add("admin", "guest")).toEqual(refused);
      expect(direct()).toContain("row-level security");
    };
    await refuses();
    expect(await openApp(guest, app)).toBeNull();
    // Leading it opens nothing that a member does not have.
    expect(
      await changeGroupLead(actor("admin"), ws.own, group, ids.friend, true),
    ).toEqual({ status: "changed" });
    // It may come back.
    got(await deleteBaseApp(owner, base, app, 1), "deleted");
    await refuses();
    got(await restoreBaseApp(owner, base, app, 2), "restored");
    expect(await add("owner", "guest")).toEqual({ status: "added" });
    expect(await openApp(guest, app)).not.toBeNull();
  });
});

describe("the list of the apps of a base", () => {
  it("tells of drafts and holders whoever manages it, and nobody else that there are any", async () => {
    const at = got(
      await createBase(owner, ws.own, { name: "Liste" }),
      "created",
    ).base.id;
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${at}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
    const list = async (who: Actor) =>
      (await listBaseAppsWithUse(who, at, { limit: 10, after: null }))?.items ??
      null;
    const document = (...pages: object[]) =>
      ({ version: 1, pages }) as unknown as AppDocument;
    const draft = got(
      await createBaseApp(owner, at, {
        name: "Entwurf",
        document: document(page("Seite", [])),
      }),
      "created",
    ).app.id;
    // A reader hears the same of it as of a base without apps.
    expect(await list(actor("admin"))).toEqual([]);

    const pages = [page("Offen", []), page(hidden.page, [], [])];
    const app = await newApp(document(...pages), { at, name: "Lager" });
    for (const n of ["guest", "friend", "member", "colleague"] as const) {
      await give(app, account(n), "view", { at });
    }
    const before = await list(actor("admin"));
    expect(before).toEqual([
      expect.objectContaining({ id: app, pageCount: 1, management: null }),
    ]);
    const seen = (await list(owner))!;
    expect(seen).toHaveLength(2);
    expect(seen.find(({ id }) => id === draft)).toMatchObject({
      pageCount: 1,
      publishedAt: null,
      management: { isDraftNewer: false, holders: [], holderCount: 0 },
    });
    const listed = async () =>
      (await list(owner))!.find(({ id }) => id === app)!;
    expect(await listed()).toMatchObject({
      pageCount: 2,
      management: { isDraftNewer: false, holderCount: 4 },
    });
    expect((await listed()).management!.holders).toHaveLength(3);
    got(
      await saveBaseAppDraft(owner, at, app, {
        version: 1,
        document: document(...pages, page("Neu", [])),
      }),
      "saved",
    );
    expect((await listed()).management!.isDraftNewer).toBe(true);
    expect(await list(actor("admin"))).toEqual(before);
    // Access to an app opens no way to the list of its base.
    for (const n of OTHERS) expect(await list(actor(n)), n).toBeNull();
  });
});

describe("the names of entries", () => {
  it("stay those of the field that was first when the app was published", async () => {
    const at = got(
      await createBase(owner, ws.own, { name: "Namen" }),
      "created",
    ).base.id;
    const [shops, towns, unnamed] = [
      await newTable(owner, at, "Läden"),
      await newTable(owner, at, "Orte"),
      await newTable(owner, at, "Unbeteiligt"),
    ];
    const town = await addField(owner, shops, {
      name: "Ort",
      type: "link",
      link: { kind: "entry", tableId: towns.id, multiple: true },
    });
    const code = await addField(owner, towns, { name: "Kürzel", type: "text" });
    const list = (blocks: object[]) =>
      ({
        version: 1,
        pages: [
          {
            id: createBlockId(),
            name: "Läden",
            kind: "list",
            tableId: shops.id,
            blocks,
          },
        ],
      }) as unknown as AppDocument;
    const namesOf = (app: string) =>
      JSON.parse(
        sql(
          `SELECT jsonb_agg(names ORDER BY number) FROM app.base_app_version WHERE app_id = '${app}'`,
        ),
      ) as object[];
    expect(namesOf(await newApp(list([]), { at }))).toEqual([
      { [shops.id]: shops.name },
    ]);

    const app = await newApp(
      list([{ ...frame(0), type: "linked", fieldId: town.id }]),
      { at },
    );
    const before = { [shops.id]: shops.name, [towns.id]: towns.name };
    expect(namesOf(app)).toEqual([before]);
    got(
      await changeBaseField(owner, at, towns.id, code.id, {
        version: code.version,
        after: null,
      }),
      "changed",
    );
    expect(namesOf(app)).toEqual([before]);
    // Not until somebody publishes it, also without any other change.
    expect((await publish(app, 1, { at })).isNew).toBe(true);
    expect((await publish(app, 1, { at })).isNew).toBe(false);
    expect(namesOf(app)).toEqual([before, { ...before, [towns.id]: code.id }]);

    await give(app, account("guest"), "view", { at });
    for (const seen of [
      await openApp(guest, app),
      await openBaseApp(owner, at, app),
      sql(
        `SELECT jsonb_agg(shown) FROM app.base_app_version WHERE app_id = '${app}'`,
      ),
    ]) {
      const told = JSON.stringify(seen);
      expect(told).toContain(town.id);
      for (const id of [shops.name, towns.name, code.id, unnamed.name]) {
        expect(told).not.toContain(id);
      }
    }
  });
});

describe("whoever only has access to the app", () => {
  it("gets what it shows and no word of anything else", async () => {
    const app = await newApp();
    expect(await openApp(guest, app)).toBeNull();
    await give(app, account("guest"));
    const seen = (await openApp(guest, app))!;
    expect(seen.canEdit).toBe(false);
    expect(seen.pages.map(({ name, blocks }) => [name, blocks.length])).toEqual(
      [
        ["Übersicht", 2],
        ["Bestellungen", 2],
      ],
    );
    expect(seen.pages[0]!.blocks[0]).toMatchObject({
      type: "view",
      name: "Offene",
      options: {
        fields: [orders.name, field.amount],
        sort: [{ fieldId: field.amount, descending: false }],
        widths: { [field.amount]: 120 },
        summaries: { [field.amount]: "sum" },
      },
    });
    // The label stands for the name of the field.
    expect(seen.pages[0]!.blocks[1]).toMatchObject({
      type: "form",
      fields: [{ required: true }, { fieldId: field.secret, name: "Hinweis" }],
    });
    expect(Object.keys(seen.fields).sort()).toEqual(
      [orders.name, field.amount, field.customer].sort(),
    );

    const answer = await call("guest", "GET", `/apps/${app}`);
    const told = await said(answer);
    const body = JSON.parse(told)[2] as string;
    expect(JSON.parse(body)).toEqual(seen);
    for (const secret of [
      ...Object.values(hidden),
      ...[base, orders.id, customers.id, view, open, field.state, field.person],
    ]) {
      expect(told).not.toContain(secret);
    }
    expect(body).not.toMatch(
      /"(visibleTo|presets|filter|own|comparison|version|tableId|viewId|ruleId|editable|publishedAt)"/,
    );
    // Who sees the base reads the same there as before.
    const shown = (await openBaseApp(actor("admin"), base, app))!;
    expect(shown.app.pages.map(({ name }) => name)).toEqual([
      "Übersicht",
      "Bestellungen",
    ]);
  });

  it("does not learn where it comes from and what is missing in it", async () => {
    const app = await newApp();
    const nobody = async () => {
      for (const n of OTHERS) {
        expect(await getAppOrigin(actor(n), app), n).toBeNull();
      }
    };
    await nobody();
    await give(app, account("guest"));
    await give(app, account("friend"), "edit");
    await nobody();
    const seen = { baseId: base, published: null };
    expect(await getAppOrigin(actor("admin"), app)).toEqual(seen);
    const { version } = (await getBaseField(
      owner,
      base,
      orders.id,
      field.amount,
    ))!;
    const gone = got(
      await deleteBaseField(owner, base, orders.id, field.amount, version),
      "deleted",
    ).field;
    try {
      await nobody();
      expect(await getAppOrigin(actor("admin"), app)).toEqual(seen);
      const { published } = (await getAppOrigin(owner, app))!;
      expect(published!.app.pages).toHaveLength(3);
      expect(published!.gaps).toContainEqual({
        pageId: published!.app.pages[1]!.id,
        blockId: published!.app.pages[1]!.blocks[0]!.id,
        ...{ part: "field", id: field.amount, reason: "missing" },
      });
    } finally {
      got(
        await restoreBaseField(
          owner,
          base,
          orders.id,
          field.amount,
          gone.version,
        ),
        "restored",
      );
    }
    // What is not published is the same as what is not there.
    const draft = got(
      await createBaseApp(owner, base, { name: "Entwurf", document: portal() }),
      "created",
    ).app.id;
    for (const id of [draft, randomUUID(), "keine"]) {
      expect(await getAppOrigin(owner, id), id).toBeNull();
    }
  });

  it("finds nothing of the base on any other way", async () => {
    const app = await newApp();
    await give(app, account("guest"), "edit");
    const at = `/bases/${base}`;
    const table = `${at}/tables/${orders.id}`;
    for (const path of [
      at,
      `${at}/tables`,
      `${at}/members`,
      `${at}/apps`,
      `${at}/apps/${app}`,
      `${at}/apps/${app}/published`,
      `${at}/apps/${app}/draft`,
      `${at}/trash`,
      `${table}/fields`,
      `${table}/views`,
      `${table}/entries`,
      `${table}/entries/${entry}`,
    ]) {
      expect(await status(call("guest", "GET", path)), path).toBe(404);
    }
    for (const path of [
      `/workspaces/${ws.own}/bases?fields=id,name`,
      `/workspaces/${ws.own}/export`,
      `/workspaces/${ws.own}/changes?after=${changeCursorAt(ws.own, 0)}`,
      ...Object.values(hidden).map((word) => `/search?q=${word}`),
      `/search?kind=base_app`,
    ]) {
      const response = await call("guest", "GET", path);
      const text = await response.text();
      for (const secret of [...Object.values(hidden), base, orders.id, entry]) {
        // The search tells what it was asked for.
        if (!path.includes(secret)) expect(text, path).not.toContain(secret);
      }
      expect(text, path).not.toContain(app);
    }
    // Nor is the guest anybody of the base for those who see it.
    const members = await ok<object>(
      call("owner", "GET", `${at}/members?fields=id,name`),
    );
    expect(JSON.stringify(members)).not.toContain(ids.guest);
    const [, ...counts] = acting(
      "guest",
      `SELECT 'counts';
${[
  "base",
  "base_table",
  "base_field",
  "base_entry",
  "base_view",
  "base_app",
  "base_app_draft",
  "base_app_version",
  "base_app_access",
  "published_base_app",
]
  .map((name) => `SELECT count(*) FROM app.${name};`)
  .join("\n")}`,
    )
      .trim()
      .split("\n");
    expect(counts).toEqual(Array(10).fill("0"));
    // What the functions are made of cannot be asked by the app itself.
    expect(
      sql(`SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p
 WHERE p.pronamespace = 'app'::regnamespace AND p.proname ~ '(^app_|_apps?$|_app_)'
   AND has_function_privilege('buketz_app', p.oid, 'EXECUTE')
   AND p.proname IN ('app_access', 'app_tables', 'app_filter_holds', 'app_own_holds', 'app_presets_hold',
                     'app_knows_person', 'app_view_fields', 'app_view_options', 'shown_app',
                     'app_at_address')`),
    ).toBe("");
  });

  it("loses it with the next call, and each level counts as long as it lasts", async () => {
    const app = await newApp();
    const group = await newGroup("guest", "friend");
    const single = await give(app, account("guest"), "edit");
    const all = await give(app, { groupId: group });
    const reach = async (who: Name) =>
      (await openApp(actor(who), app))?.canEdit ?? null;
    expect(await reach("guest")).toBe(true);
    expect(await reach("friend")).toBe(false);
    const block = (await openApp(guest, app))!.pages[0]!.blocks[0];
    // Only what the view shows.
    expect(block).toMatchObject({ editable: [field.amount] });
    for (const n of ["member", "colleague", "outsider"] as const) {
      expect(await reach(n), n).toBeNull();
      expect((await listed(actor(n))) ?? [], n).not.toContain(app);
    }
    expect(await listed(actor("outsider"))).toBeNull();
    expect(await listed(guest)).toContain(app);

    await take(app, single);
    expect(await reach("guest")).toBe(false);
    admin(
      `DELETE FROM app.account_group_member WHERE group_id = '${group}' AND user_id = '${ids.guest}';`,
    );
    expect(await reach("guest")).toBeNull();
    expect(await listed(guest)).not.toContain(app);
    expect(await status(call("guest", "GET", `/apps/${app}`))).toBe(404);
    expect(await reach("friend")).toBe(false);
    await take(app, all);
    expect(await reach("friend")).toBeNull();
  });

  it("hears the same of an app that is gone, held back or never was", async () => {
    const draft = got(
      await createBaseApp(owner, base, { name: "Entwurf" }),
      "created",
    ).app.id;
    const [taken, trashed, never] = [
      await newApp(),
      await newApp(),
      await newApp(),
    ];
    const grant = await give(taken, account("guest"));
    for (const app of [draft, trashed]) await give(app, account("guest"));
    for (const app of [taken, trashed]) {
      expect(await status(call("guest", "GET", `/apps/${app}`))).toBe(200);
    }
    await take(taken, grant);
    got(await deleteBaseApp(owner, base, trashed, 1), "deleted");
    const answers = await Promise.all(
      [randomUUID(), never, draft, taken, trashed].map(async (id) =>
        said(await call("guest", "GET", `/apps/${id}`)),
      ),
    );
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toContain("404");

    // It comes back with the app.
    const version = Number(
      sql(`SELECT version FROM app.base_app WHERE id = '${trashed}'`),
    );
    got(await restoreBaseApp(owner, base, trashed, version), "restored");
    expect(await openApp(guest, trashed)).not.toBeNull();
    admin(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${base}', '${ws.own}', 'base');`,
    );
    try {
      expect(await openApp(guest, trashed)).toBeNull();
      expect(await listed(guest)).not.toContain(trashed);
    } finally {
      admin(`DELETE FROM app.trashed_place WHERE place_id = '${base}';`);
    }
    expect(await openApp(guest, trashed)).not.toBeNull();
  });

  it("reaches it with a token only where that is not restricted to places", async () => {
    const app = await newApp();
    await give(app, account("guest"), "edit");
    const [free, reading, placed, impersonal] = [
      newToken("guest"),
      newToken("guest", "read_only", "true"),
      newToken(
        "guest",
        "workspace_ids, project_ids",
        `'{}', ARRAY['${base}']::uuid[]`,
      ),
      newToken("guest", "excludes_personal", "true"),
    ];
    expect((await openApp(free, app))!.canEdit).toBe(true);
    expect((await openApp(reading, app))!.canEdit).toBe(false);
    for (const who of [placed, impersonal, { ...free, ...account("friend") }]) {
      expect(await openApp(who, app)).toBeNull();
      // Null where the token does not even reach the workspace.
      expect((await listed(who)) ?? []).not.toContain(app);
    }
  });

  it("notices nothing of what leads nowhere by now", async () => {
    const at = got(
      await createBase(owner, ws.own, { name: "Lücken" }),
      "created",
    ).base.id;
    const table = await newTable(owner, at, "T");
    const [shown, compared, person] = [
      (await addField(owner, table, { name: "Zahl", type: "number" })).id,
      (await addField(owner, table, { name: "Text", type: "text" })).id,
      (await addField(owner, table, { name: "Wer", type: "person" })).id,
    ];
    const made = got(
      await createBaseView(owner, at, table.id, {
        name: "V",
        presentation: "table",
        options: {
          fields: [shown],
          filter: {
            conditions: [
              { fieldId: compared, comparison: "eq", values: ["x"] },
            ],
          },
        },
      }),
      "created",
    ).view;
    got(
      await changeBaseView(owner, at, table.id, made.id, {
        version: made.version,
        shared: true,
      }),
      "changed",
    );
    const list = (name: string, more: object) => ({
      id: createBlockId(),
      name,
      kind: "list",
      tableId: table.id,
      ...more,
    });
    const app = await newApp(
      {
        version: 1,
        pages: [
          page("Ansicht", [{ ...frame(0), type: "view", viewId: made.id }]),
          list("Eigene", { own: [person], blocks: [] }),
          list("Alle", {
            blocks: [{ ...frame(0), type: "field", fieldId: shown }],
          }),
        ],
      } as unknown as AppDocument,
      { at },
    );
    await give(app, account("guest"), "view", { at });
    const seen = async () => {
      const it = await openApp(guest, app);
      return it!.pages.map(({ name, blocks }) => `${name} ${blocks.length}`);
    };
    const all = ["Ansicht 1", "Eigene 0", "Alle 1"];
    expect(await seen()).toEqual(all);
    for (const [id, left] of [
      [shown, ["Ansicht 1", "Eigene 0", "Alle 0"]],
      [compared, ["Ansicht 0", "Eigene 0", "Alle 1"]],
      [person, ["Ansicht 1", "Alle 1"]],
    ] as const) {
      const { version } = (await getBaseField(owner, at, table.id, id))!;
      const gone = got(
        await deleteBaseField(owner, at, table.id, id, version),
        "deleted",
      ).field;
      expect(await seen()).toEqual(left);
      expect(JSON.stringify(await openApp(guest, app))).not.toContain(id);
      got(
        await restoreBaseField(owner, at, table.id, id, gone.version),
        "restored",
      );
      expect(await seen()).toEqual(all);
    }
  });
});

describe("what is held back for some", () => {
  it("is there for the people and groups it names, and for managers", async () => {
    const app = await newApp();
    const group = await newGroup("friend", "colleague");
    const [single, all, other] = [
      await give(app, account("guest")),
      await give(app, { groupId: group }),
      await give(app, account("member")),
    ];
    const document = portal(
      page("Für alle", [
        text(0, "Gast", [single.id]),
        text(1, "Gruppe", [all.id]),
        text(2, "Beide", [single.id, all.id]),
        text(3, "Alle"),
      ]),
      page("Nur Gast", [], [single.id]),
    );
    await show(app, 1, document);
    const common = ["Übersicht", "Bestellungen", "Für alle"];
    expect(await pagesOf(guest, app)).toEqual([...common, "Nur Gast"]);
    expect(await textsOf(guest, app)).toEqual(["Gast", "Beide", "Alle"]);
    for (const n of ["friend", "colleague"] as const) {
      expect(await pagesOf(actor(n), app), n).toEqual(common);
      expect(await textsOf(actor(n), app), n).toEqual([
        "Gruppe",
        "Beide",
        "Alle",
      ]);
    }
    // One with other access, and one that only sees the base. There a grant counts for nothing.
    for (const n of ["member", "admin"] as const) {
      expect(await textsOf(actor(n), app), n).toEqual(["Alle"]);
    }
    await give(app, account("admin"));
    for (const n of ["owner", "admin"] as const) {
      const { app: shown } = (await openBaseApp(actor(n), base, app))!;
      expect(shown.pages.map(({ name }) => name).includes("Nur Gast"), n).toBe(
        n === "owner",
      );
      expect(JSON.stringify(shown)).not.toContain("visibleTo");
    }
    expect(await textsOf(owner, app)).toEqual([
      hidden.text,
      "Gast",
      "Gruppe",
      "Beide",
      "Alle",
    ]);

    // A grant that is gone counts no longer, not even for the same account with a new one.
    await take(app, single);
    await give(app, account("guest"));
    expect(await pagesOf(guest, app)).toEqual(common);
    expect(await textsOf(guest, app)).toEqual(["Alle"]);
    expect(await textsOf(actor("friend"), app)).toHaveLength(3);
    const { draft } = got(await getBaseAppDraft(owner, base, app), "ok");
    expect(draft.gaps.map(({ part, id }) => [part, id])).toEqual(
      Array(3).fill(["grant", single.id]),
    );
    expect(other.level).toBe("view");
  });

  it("takes only grants of the app itself", async () => {
    const [app, second] = [await newApp(), await newApp()];
    const [own, foreign] = [
      await give(app, account("guest")),
      await give(second, account("guest")),
    ];
    const save = (id: string, version: number) =>
      saveBaseAppDraft(owner, base, app, {
        version,
        document: portal(page("Neu", [], [id])),
      });
    for (const id of [foreign.id, ids.guest, randomUUID()]) {
      expect(await save(id, 1)).toMatchObject({
        status: "invalid_bindings",
        gaps: [{ part: "grant", id }],
      });
    }
    expect(got(await save(own.id, 1), "saved").draft.gaps).toEqual([]);
    // An agent knows them from the document, and does not get the list.
    const agent = newToken("owner");
    expect(
      got(await getBaseAppDraft(agent, base, app), "ok").draft.gaps,
    ).toEqual([]);
    // A copy has none.
    const copy = got(
      await duplicateBaseApp(owner, base, app, { name: "Kopie" }),
      "created",
    ).app.id;
    await publish(copy, 1);
    await give(copy, account("guest"));
    expect(await pagesOf(guest, copy)).toEqual(["Übersicht", "Bestellungen"]);
    expect(
      got(await getBaseAppDraft(owner, base, copy), "ok").draft.gaps,
    ).toMatchObject([{ part: "grant", id: own.id }]);
  });
});

describe("an app of a personal area", () => {
  const member = actor("member");
  const EMPTY = { version: 1, pages: [] } as AppDocument;
  const direct = (who: Name, at: string, app: string, holder: string) =>
    acting(
      who,
      `INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, ${holder.split(" ")[0]}, level, created_by)
  VALUES (gen_random_uuid(), '${ws.own}', '${at}', '${app}', '${holder.split(" ")[1]}', 'view', '${ids[who]}') RETURNING 'written';`,
    );

  it("is for single people, whom only its owner names", async () => {
    const at = await newOwnBase(member, "Eigenes");
    const app = await newApp(EMPTY, { at, by: member });
    const group = await newGroup("friend");
    const giving = (by: Actor, holder: AppGrantHolder) =>
      giveAppAccess(by, at, app, { holder, level: "edit" });
    expect(await giving(member, { groupId: group })).toEqual({
      status: "takes_no_groups",
    });
    expect(got(await getAppAccessChoices(member, at, app), "ok")).toMatchObject(
      { takesGroups: false, groups: [] },
    );
    expect(direct("member", at, app, `group_id ${group}`)).toContain(
      "for single people",
    );
    expect(direct("owner", at, app, `user_id ${ids.guest}`)).toContain("ERROR");
    expect(
      psqlSession(
        "postgres",
        `INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, group_id, level)
  VALUES (gen_random_uuid(), '${ws.own}', '${at}', '${app}', '${group}', 'view');`,
      ),
    ).toContain("for single people");
    for (const n of ["owner", "friend", "guest"] as const) {
      expect(await giving(actor(n), account("guest")), n).toEqual(NOT_FOUND);
    }
    const grant = await give(app, account("guest"), "edit", { at, by: member });
    expect((await openApp(guest, app))!.canEdit).toBe(true);
    // Nobody else learns of it, not even an owner of the workspace.
    for (const n of ["owner", "admin", "friend"] as const) {
      expect(await openApp(actor(n), app), n).toBeNull();
      expect(await getBaseApp(actor(n), at, app), n).toBeNull();
      expect(await listed(actor(n)), n).not.toContain(app);
      expect(
        acting(
          n,
          `SELECT count(*) FROM app.base_app_access WHERE id = '${grant.id}';`,
        ),
      ).toMatch(/^0\s*$/);
    }
    // As long as the owner may not use the area it is only read.
    const roleOf = (key: string) =>
      admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.owner}', true) \\g /dev/null
UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.member}';
COMMIT;`);
    roleOf("guest");
    try {
      expect((await openApp(guest, app))!.canEdit).toBe(false);
    } finally {
      roleOf("member");
    }
    expect((await openApp(guest, app))!.canEdit).toBe(true);
  });

  it("takes groups once it belongs to the team, and loses whom its owner had named", async () => {
    const at = await newOwnBase(member, "Übergeben");
    const app = await newApp(EMPTY, { at, by: member });
    await give(app, account("guest"), "view", { at, by: member });
    const version = Number(
      sql(`SELECT version FROM app.base WHERE id = '${at}'`),
    );
    const ending = async () =>
      got(
        await previewBaseHandover(member, ws.own, [at], {
          managerIds: [ids.colleague],
        }),
        "ok",
      ).endingAppAccess;
    expect(await ending()).toBe(1);
    await give(app, account("friend"), "edit", { at, by: member });
    expect(await ending()).toBe(2);
    got(
      await handOverBases(member, ws.own, [{ id: at, version }], {
        managerIds: [ids.colleague],
      }),
      "handed_over",
    );
    expect(await openApp(guest, app)).toBeNull();
    const by = actor("colleague");
    const group = await newGroup("guest");
    await give(app, { groupId: group }, "view", { at, by });
    expect(await openApp(guest, app)).not.toBeNull();
  });

  it("closes at once when its owner leaves the workspace, and for good", async () => {
    const leaver = { accountId: randomUUID() };
    const join = `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${leaver.accountId}', ${role("member")});`;
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified)
  VALUES ('${leaver.accountId}', 'Geht', 'geht-${run}@qatlas-one.test', true);
${join}`);
    more.push(leaver.accountId);
    const at = await newOwnBase(leaver, "Zurückgelassen");
    const app = await newApp(EMPTY, { at, by: leaver });
    await give(app, account("guest"), "view", { at, by: leaver });
    expect(await openApp(guest, app)).not.toBeNull();
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${leaver.accountId}';`,
    );
    expect(await openApp(guest, app)).toBeNull();
    admin(join);
    expect(await openApp(leaver, app)).not.toBeNull();
    expect(await openApp(guest, app)).toBeNull();
  });
});

describe("access", () => {
  it("ends with the membership, the group and the app", async () => {
    const [app, second] = [await newApp(), await newApp()];
    const person = randomUUID();
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${person}', 'P', 'p-${run}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${person}', ${role("guest")});`);
    const group = await newGroup("friend");
    await give(app, { accountId: person }, "edit");
    await give(app, { groupId: group });
    await give(second, account("guest"));
    const left = (of: string) =>
      Number(
        sql(`SELECT count(*) FROM app.base_app_access WHERE app_id = '${of}'`),
      );
    expect(await openApp({ accountId: person }, app)).not.toBeNull();
    admin(`DELETE FROM app.workspace_member WHERE user_id = '${person}';`);
    expect(await openApp({ accountId: person }, app)).toBeNull();
    expect(left(app)).toBe(1);
    admin(`DELETE FROM app.account_group WHERE id = '${group}';`);
    expect(await openApp(actor("friend"), app)).toBeNull();
    expect(left(app)).toBe(0);
    admin(`DELETE FROM app.base_app WHERE id = '${second}';
DELETE FROM app.auth_user WHERE id = '${person}';`);
    expect(left(second)).toBe(0);
  });

  it("only reads in an archived base, where it can still be taken", async () => {
    const at = got(
      await createBase(owner, ws.own, { name: "Archiv" }),
      "created",
    ).base.id;
    const app = await newApp({ version: 1, pages: [] }, { at });
    const grant = await give(app, account("guest"), "edit", { at });
    admin(`UPDATE app.base SET archived_at = now() WHERE id = '${at}';`);
    expect((await openApp(guest, app))!.canEdit).toBe(false);
    const archived = { status: "archived" };
    expect(
      await giveAppAccess(owner, at, app, {
        holder: account("friend"),
        level: "view",
      }),
    ).toEqual(archived);
    expect(
      await changeAppAccess(owner, at, app, grant.id, {
        version: 1,
        level: "view",
      }),
    ).toEqual(archived);
    expect(await endAppAccess(owner, at, app, grant.id, 1)).toEqual({
      status: "ended",
    });
    expect(await openApp(guest, app)).toBeNull();
  });
});

describe("an address that nobody has here", () => {
  const mails: Mail[] = [];
  const deliver = async (mail: Mail) => void mails.push(mail);
  const invite = async (app: string, email: string, level?: AppLevel) => {
    const { guest: found } = got(
      await prepareAppGuest(as("owner"), owner, base, app, { email }, deliver),
      "prepared",
    );
    return give(app, { guest: found }, level);
  };
  const openInvitations = (email: string) =>
    sql(
      `SELECT count(*) FROM app.invitation WHERE email = '${email}' AND accepted_at IS NULL`,
    );

  it("is invited as a guest, who has the app from then on", async () => {
    const email = `neu-app-${run}@qatlas-one.test`;
    const app = await newApp(portal(), { name: `Einladung ${run}` });
    const grant = await invite(app, email, "edit");
    expect(grant).toMatchObject({
      level: "edit",
      holder: { kind: "invitation", email, expired: false },
    });
    expect(mails).toHaveLength(1);
    // Neither the mail nor the administration of the workspace names app or base.
    const members = JSON.stringify(await listMembers(as("admin"), ws.own));
    expect(members).toContain(email);
    for (const told of [mails[0]!.text, mails[0]!.subject, members]) {
      for (const secret of [`Einladung ${run}`, hidden.base, app, base]) {
        expect(told).not.toContain(secret);
      }
    }
    // The same invitation serves another app, and what is held back can name it before it is accepted.
    const second = await newApp();
    await invite(second, email);
    expect(mails).toHaveLength(1);
    await show(app, 1, portal(page("Willkommen", [], [grant.id])));

    const token = /\/einladung\/([A-Za-z0-9_-]{43})/.exec(mails[0]!.text)![1];
    const accepted = await fetch(new URL("/einladung/annehmen", baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: new URL(baseUrl).origin,
        // An own rate limit budget, apart from the other test files.
        "X-Forwarded-For": `198.18.${randomInt(256)}.${randomInt(256)}`,
      },
      body: JSON.stringify({
        token,
        password: randomBytes(18).toString("base64url"),
      }),
    });
    // Two apps wait, so none of them is where the sign-in leads.
    expect(await accepted.json()).toEqual({
      status: "accepted",
      signIn: "/anmelden",
    });
    const accountId = sql(
      `SELECT id FROM app.auth_user WHERE email = '${email}'`,
    );
    more.push(accountId);
    expect(
      sql(
        `SELECT r.key FROM app.workspace_member m JOIN app.role r ON r.id = m.role_id WHERE m.user_id = '${accountId}'`,
      ),
    ).toBe("guest");
    const who = { accountId };
    expect((await listed(who))!.sort()).toEqual([app, second].sort());
    expect((await openApp(who, app))!.canEdit).toBe(true);
    expect(await pagesOf(who, app)).toContain("Willkommen");
    const { items } = got(
      await listAppGrants(owner, base, app, { limit: 10, after: null }),
      "ok",
    );
    expect(items).toMatchObject([
      { id: grant.id, holder: { kind: "account", id: accountId } },
    ]);
  });

  it("is not invited any more once the last access that waited is taken", async () => {
    const email = `doch-nicht-app-${run}@qatlas-one.test`;
    const [app, second] = [await newApp(), await newApp()];
    const [a, b] = [await invite(app, email), await invite(second, email)];
    await take(app, a);
    expect(openInvitations(email)).toBe("1");
    await take(second, b);
    expect(openInvitations(email)).toBe("0");
    // A member needs none.
    const { guest: found } = got(
      await prepareAppGuest(
        as("owner"),
        owner,
        base,
        app,
        {
          email: sql(
            `SELECT email FROM app.auth_user WHERE id = '${ids.friend}'`,
          ),
        },
        deliver,
      ),
      "prepared",
    );
    expect(found).toEqual(account("friend"));
    expect(
      await prepareAppGuest(as("owner"), owner, base, app, { email: "keine" }),
    ).toEqual({ status: "invalid_email" });
  });
});

describe("over the API", () => {
  /** The cookie of a new session, as the app signs it. */
  function cookieOf(n: Name): string {
    const session = randomBytes(24).toString("hex");
    const secret = compose([
      "exec",
      "-T",
      "app",
      "printenv",
      "BETTER_AUTH_SECRET",
    ]).trim();
    const signature = createHmac("sha256", secret)
      .update(session)
      .digest("base64");
    admin(
      `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids[n]}');`,
    );
    return `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
  }
  const send = (
    cookie: string,
    method: string,
    path: string,
    body?: object,
    version?: number,
  ) =>
    fetch(new URL(`/api/v1${path}`, baseUrl), {
      method,
      headers: {
        Cookie: cookie,
        Origin: new URL(baseUrl).origin,
        ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
      },
      body: body && JSON.stringify(body),
    });
  /** What the description says of the answer. */
  const described = (method: string, path: string, code: 200 | 201) =>
    appAccessEndpoints.find(
      (one) =>
        one.method === method &&
        new RegExp(`^${one.path.replace(/\{\w+\}/g, "[^/]+")}$`).test(
          `/api/v1${path}`,
        ),
    )!.responses[code] as z.ZodType;

  it("tells before a base goes to the team how much access ends", async () => {
    const member = actor("member");
    const at = await newOwnBase(member, "Vorschau");
    const app = await newApp({ version: 1, pages: [] }, { at, by: member });
    await give(app, account("guest"), "view", { at, by: member });
    const preview = await ok(
      send(
        cookieOf("member"),
        "POST",
        `/workspaces/${ws.own}/base-handovers/preview`,
        { bases: [at], managerIds: [ids.colleague] },
      ),
    );
    expect(baseHandoverPreviewSchema.parse(preview)).toEqual(preview);
    expect(preview.endingAppAccess).toBe(1);
  });

  it("is given in a session, never with a token", async () => {
    const app = await newApp();
    const at = `/bases/${base}/apps/${app}/access`;
    const cookie = cookieOf("owner");
    const answer = async <T extends object>(
      code: 200 | 201,
      method: string,
      path: string,
      body?: object,
    ) => {
      const got = await ok<T>(send(cookie, method, path, body), code);
      expect(described(method, path, code).parse(got)).toEqual(got);
      return got;
    };
    const created = await answer<{ id: string }>(201, "POST", at, {
      accountId: ids.guest,
      level: "view",
    });
    expect(created).toEqual({
      id: expect.any(String),
      version: 1,
      level: "view",
      kind: "account",
    });
    const one = `${at}/${created.id}`;
    const list = await answer<{ data: object[] }>(200, "GET", at);
    expect(list.data).toMatchObject([
      { id: created.id, holder: { id: ids.guest } },
    ]);
    const change = { version: 1, level: "edit" };
    const refused: [string, string, object?][] = [
      ["GET", at],
      ["POST", at, { accountId: ids.friend, level: "view" }],
      ["PATCH", one, change],
      ["DELETE", one],
    ];
    for (const [method, path, body] of refused) {
      const response = await call("owner", method, path, body, {
        "If-Match": '"1"',
      });
      expect((await response.json()).error.code, `${method} ${path}`).toBe(
        "token_not_allowed",
      );
    }
    for (const [who, code] of [
      ["admin", 403],
      ["friend", 404],
      ["guest", 404],
      ["outsider", 404],
    ] as const) {
      const theirs = cookieOf(who);
      expect(await status(send(theirs, "GET", at)), who).toBe(code);
      expect(await status(send(theirs, "PATCH", one, change)), who).toBe(code);
      expect(await status(send(theirs, "DELETE", one, undefined, 1)), who).toBe(
        code,
      );
      expect(
        await status(
          send(theirs, "POST", at, { accountId: ids[who], level: "edit" }),
        ),
        who,
      ).toBe(code);
    }
    for (const [body, code] of [
      [{ accountId: ids.guest, level: "view" }, 409],
      [{ accountId: ids.outsider, level: "view" }, 400],
      [{ groupId: randomUUID(), level: "view" }, 400],
      [{ accountId: ids.friend, level: "manage" }, 400],
      [
        {
          accountId: ids.friend,
          email: `beides-${run}@qatlas-one.test`,
          level: "view",
        },
        400,
      ],
      [{ email: "keine", level: "view" }, 400],
    ] as const) {
      expect(
        await status(send(cookie, "POST", at, body)),
        JSON.stringify(body),
      ).toBe(code);
    }

    const mine = `/workspaces/${ws.own}/apps`;
    const open = `/apps/${app}`;
    expect(await answer(200, "PATCH", one, change)).toMatchObject({
      version: 2,
      level: "edit",
    });
    const seen = await ok<{ data: { id: string }[] }>(
      call("guest", "GET", `${mine}?limit=100`),
    );
    expect(described("GET", mine, 200).parse(seen)).toEqual(seen);
    expect(seen.data.find(({ id }) => id === app)).toMatchObject({
      canEdit: true,
    });
    const used = await ok<object>(call("guest", "GET", open));
    expect(described("GET", open, 200).parse(used)).toEqual(used);
    expect(await status(call("outsider", "GET", mine))).toBe(404);
    await ok(send(cookie, "DELETE", one, undefined, 2), 204);
    expect(await status(call("guest", "GET", open))).toBe(404);
  });
});
