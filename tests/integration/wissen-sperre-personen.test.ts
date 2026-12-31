import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { openClient, type TestClient } from "@/collab/test-client";
import { createPageBase, previewPageBase } from "@/lib/bases/page-base";
import {
  checkLiveConnections,
  getPageProtection,
  listPageEditorGroups,
  restrictPage,
  unrestrictPage,
} from "@/lib/pages";
import { findPeople } from "@/lib/people";
import type { CollabMessage } from "@/lib/pages/collab-protocol";
import { FRAGMENT } from "@/lib/pages/collab/state";
import { embedInPage, takeFromPage } from "@/lib/pages/embed";
import { purgeTrashedPages } from "@/lib/pages/trash";
import { addGroupMember, deleteGroup } from "@/lib/groups";
import { sharePageWithAccount, sharePageWithGroup } from "@/lib/shares";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  pageRows,
  role,
  roleId,
  setUp,
  sql,
  tearDown,
  team,
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, psqlConnection, waitFor } from "./stack";

// Pages that only certain people and groups change. The friend manages the places of the team, the owner does so
// without being a member. Member and colleague edit there: the member is the one on the lists, the colleague is not.
// The admin only reads there, the guest has shares at most, and the outsider belongs to another workspace.
vi.mock("@/lib/db", async () => import("./psql-db"));

type Page = {
  id: string;
  parentId: string | null;
  version: number;
  revision: number;
  protection: string;
};
const T = `teamspaces/${team.teamspace}`;
const create = (title: string, content = "Text", more: object = {}) =>
  ok<Page>(
    call("member", "POST", `/${T}/pages`, {
      ...newPage(title, content),
      ...more,
    }),
    201,
  );
const get = (page: string, who: Name = "member") =>
  ok<Page>(call(who, "GET", `/pages/${page}`));

type Editors = { accounts?: Name[]; groups?: string[]; subpages?: boolean };
const restrictTo = (
  page: string,
  { accounts = [], groups = [], subpages = false }: Editors,
  who: Name = "friend",
) =>
  restrictPage(actor(who), page, {
    accounts: accounts.map((n) => ids[n]),
    groups,
    subpages,
  });
/** By default to the member alone. */
async function restrict(
  page: string,
  editors: Editors = { accounts: ["member"] },
  who: Name = "friend",
) {
  const result = await restrictTo(page, editors, who);
  expect(result.status).toBe("changed");
}
async function restricted(
  title: string,
  editors?: Editors,
  content?: string,
  more?: object,
) {
  const page = await create(title, content, more);
  await restrict(page.id, editors);
  return page.id;
}
const seenBy = (page: string, who: Name = "admin") =>
  getPageProtection(actor(who), page);

async function refused(
  answer: Promise<Response>,
  status = 403,
  code = "page_restricted",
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

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const sendImage = (page: string, who: Name) =>
  fetch(new URL(`/api/v1/pages/${page}/symbol/image`, baseUrl), {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      "Idempotency-Key": randomUUID(),
      "If-Match": '"0"',
    },
    body: PNG,
  });
/** All that a restricted page has to keep. */
const stateOf = (page: string) =>
  sql(
    `SELECT concat_ws('|', p.title,
            (SELECT string_agg(l.label_id::text, ',' ORDER BY l.label_id) FROM app.page_label l WHERE l.page_id = p.id),
            p.version, p.title_version, p.protection, p.restricted, p.restricted_subpages,
            p.place_id, COALESCE(p.parent_id::text, '-'), p.position, p.deleted_at IS NULL, h.revision, h.state_revision,
            (SELECT count(*) FROM app.page_change c WHERE c.page_id = p.id),
            (SELECT max(s.revision) FROM app.page_state s WHERE s.page_id = p.id),
            (SELECT count(*) FROM app.page_version v WHERE v.page_id = p.id AND v.reason = 'change'),
            (SELECT count(*) FROM app.page s WHERE s.parent_id = p.id),
            (SELECT concat_ws(',', y.icon, y.color, y.version) FROM app.symbol y WHERE y.id = p.id),
            (SELECT string_agg(concat_ws(',', b.presentation, b.version), ' ') FROM app.base_page_view b WHERE b.page_id = p.id),
            (SELECT string_agg(concat_ws(',', b.settings, b.version), ' ') FROM app.base_page_form b WHERE b.page_id = p.id),
            (SELECT string_agg(COALESCE(e.user_id, e.group_id)::text, ',' ORDER BY COALESCE(e.user_id, e.group_id))
               FROM app.page_editor e WHERE e.page_id = p.id))
       FROM app.page p JOIN app.page_head h ON h.page_id = p.id WHERE p.id = '${page}'`,
  );
const listOf = (page: string) =>
  sql(
    `SELECT COALESCE(string_agg(COALESCE(e.user_id, e.group_id)::text, ',' ORDER BY COALESCE(e.user_id, e.group_id)), '')
       FROM app.page_editor e WHERE e.page_id = '${page}'`,
  );
const protectionOf = (page: string) =>
  sql(
    `SELECT concat_ws(' ', CASE WHEN protection <> 'none' OR NOT restricted THEN protection END,
            CASE WHEN restricted THEN 'restricted' || CASE WHEN restricted_subpages THEN '+' ELSE '' END END)
       FROM app.page WHERE id = '${page}'`,
  );
const versionOf = (page: string) =>
  Number(sql(`SELECT version FROM app.page WHERE id = '${page}'`));
const revisionOf = (page: string) =>
  Number(sql(`SELECT revision FROM app.page_head WHERE page_id = '${page}'`));

type Caller = Name | { token: string };
const append = (page: string, who: Caller = "member") =>
  call(who, "POST", `/pages/${page}/content?position=end`, {
    content: "Mehr",
    revision: revisionOf(page),
  });
const appendShared = (page: string, who: Name) =>
  call(who, "POST", `/shared-pages/${page}/content?position=end`, {
    content: "Mehr",
    revision: revisionOf(page),
  });
const put = (page: string, parentId: string | null, who: Name = "member") =>
  call(who, "PUT", `/pages/${page}/position`, {
    version: versionOf(page),
    parentId,
  });
const move = (page: string, who: Name = "member", more: object = {}) =>
  call(who, "PUT", `/pages/${page}/place`, {
    version: versionOf(page),
    projectId: team.project,
    ...more,
  });
const remove = (page: string, who: Name = "member") =>
  call(who, "DELETE", `/pages/${page}`, undefined, {
    "If-Match": `"${versionOf(page)}"`,
  });
const restore = (page: string, who: Name = "member", more: object = {}) =>
  call(who, "POST", `/pages/${page}/restore`, {
    version: versionOf(page),
    ...more,
  });
const protect = (page: string, protection: string, who: Name = "member") =>
  call(who, "PUT", `/pages/${page}/protection`, { protection });

const table = randomUUID();
const field = randomUUID();
const viewBody = {
  baseId: team.base,
  tableId: table,
  presentation: "table",
  options: {},
};
const settings = { fields: [{ fieldId: field }] };
const formBody = { baseId: team.base, tableId: table, settings };
const otherLabel = randomUUID();
/** Runs one statement as the runtime role for the account and counts its rows, rolled back. */
const count = (who: Name, statement: string) =>
  acting(who, `WITH t AS (${statement} RETURNING 1) SELECT count(*) FROM t;`);

function addGroup(name: string, members: Name[], roleKey?: string): string {
  const id = randomUUID();
  admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${id}', '${ws.own}', '${name}');
${members.map((n) => join(id, n)).join("\n")}
${
  roleKey
    ? `INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
       VALUES ('${team.teamspace}', '${ws.own}', 'teamspace', '${id}', ${role(roleKey)});`
    : ""
}`);
  return id;
}
const join = (group: string, who: Name) =>
  `INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids[who]}');`;
const leave = (group: string, who: Name) =>
  `DELETE FROM app.account_group_member WHERE group_id = '${group}' AND user_id = '${ids[who]}';`;
const setRole = (who: Name, key: string, place = team.teamspace) =>
  admin(
    `UPDATE app.place_member SET role_id = ${role(key)} WHERE place_id = '${place}' AND user_id = '${ids[who]}';`,
  );
const share = async (page: string, who: Name, key = "project_editor") =>
  expect(
    (
      await sharePageWithAccount(actor("friend"), page, ids[who], {
        roleId: roleId(key),
        subpages: false,
      })
    ).status,
  ).toBe("shared");

beforeAll(() => {
  setUp();
  admin(
    `INSERT INTO app.base_table_with_trash (id, base_id, workspace_id, name, position)
     VALUES ('${table}', '${team.base}', '${ws.own}', 'Tabelle', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
  VALUES ('${field}', '${ws.own}', '${team.base}', '${table}', 'Name', 'text', 1);
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES ('${otherLabel}', '${ws.own}', 'Regel', 2, 'gray');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${team.teamspace}', '${ws.own}', 'teamspace', '${ids.friend}', ${role("project_manager")}),
  ('${team.project}', '${ws.own}', 'project', '${ids.friend}', ${role("project_manager")}),
  ('${team.base}', '${ws.own}', 'base', '${ids.friend}', ${role("project_viewer")});`,
  );
  // Which managing groups takes.
  const managers = [ids.admin, ids.owner].map((id) => `'${id}'`).join(",");
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${managers});
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${managers});`);
});
afterAll(tearDown);

describe("restricting a page", () => {
  it("takes the right to manage the place, and no place on the list", async () => {
    const { id, version } = await create("Regelung");
    for (const who of ["friend", "owner"] as const) {
      const set = await restrictTo(id, { accounts: ["member"] }, who);
      expect(set).toMatchObject({
        status: "changed",
        page: { protection: "restricted", version },
      });
      await refused(append(id, who));
      expect(await unrestrictPage(actor(who), id)).toMatchObject({
        status: "changed",
        page: { protection: "none", version },
      });
      expect(listOf(id)).toBe("");
      await ok(append(id, who));
    }
    await restrict(id);
    const before = stateOf(id);
    // Also whoever is on the list.
    for (const who of ["member", "colleague", "admin"] as const) {
      expect((await restrictTo(id, { accounts: [who] }, who)).status).toBe(
        "forbidden",
      );
      expect((await unrestrictPage(actor(who), id)).status).toBe("forbidden");
      expect((await listPageEditorGroups(actor(who), id)).status).toBe(
        "forbidden",
      );
    }
    for (const who of ["guest", "outsider", "instance"] as const) {
      expect((await restrictTo(id, {}, who)).status).toBe("not_found");
      expect((await unrestrictPage(actor(who), id)).status).toBe("not_found");
      expect((await listPageEditorGroups(actor(who), id)).status).toBe(
        "not_found",
      );
      expect(await seenBy(id, who)).toBeNull();
    }
    expect(stateOf(id)).toBe(before);
  });

  it("is never done by a token", async () => {
    const { id } = await create("Agent");
    const token = {
      ...actor("friend"),
      tokenId: sql(
        `SELECT id FROM app.api_token WHERE user_id = '${ids.friend}' LIMIT 1`,
      ),
    };
    const input = { accounts: [ids.member], groups: [], subpages: false };
    expect((await restrictPage(token, id, input)).status).toBe("forbidden");
    await refused(
      call("friend", "PUT", `/pages/${id}/editors`, input),
      403,
      "token_not_allowed",
    );
    await restrict(id);
    expect((await unrestrictPage(token, id)).status).toBe("forbidden");
    expect((await listPageEditorGroups(token, id)).status).toBe("forbidden");
    await refused(
      call("friend", "DELETE", `/pages/${id}/editors`),
      403,
      "token_not_allowed",
    );
    await refused(
      call("friend", "PUT", `/pages/${id}/protection`, {
        protection: "restricted",
      }),
      400,
      "invalid_request",
    );
    // Nor by the database.
    expect(
      acting(
        "friend",
        `SELECT set_config('buketz.acting_token', '${token.tokenId}', true) \\g /dev/null
SELECT app.unrestrict_page('${id}');`,
      ),
    ).toContain("the page is not managed");
    expect(protectionOf(id)).toBe("restricted");
  });

  it("names only who may edit and is seen, and does not tell the others apart", async () => {
    const { id } = await create("Auswahl");
    const editors = addGroup("Redaktion", ["colleague"], "project_editor");
    const readers = addGroup("Leser", ["admin"], "project_viewer");
    const elsewhere = addGroup("Woanders", ["member"]);
    const candidates = async () => {
      const groups = await listPageEditorGroups(actor("friend"), id);
      const people = await findPeople(
        actor("friend"),
        { kind: "page_editors", pageId: id },
        { limit: 100 },
      );
      return [
        ...(groups.status === "ok" ? groups.groups : []),
        ...people!.items,
      ]
        .map((it) => it.id)
        .sort();
    };
    const inPlace = [ids.member, ids.colleague, ids.friend, editors];
    expect(await candidates()).toEqual([...inPlace].sort());
    const unknown = { status: "unknown_editor" };
    for (const who of ["admin", "guest", "owner", "outsider"] as const) {
      expect(await restrictTo(id, { accounts: ["member", who] })).toEqual(
        unknown,
      );
    }
    for (const group of [readers, elsewhere, randomUUID(), "x"]) {
      expect(await restrictTo(id, { groups: [group] })).toEqual(unknown);
    }
    expect(protectionOf(id)).toBe("none");
    // A share is enough, and the owner can always be named by itself.
    await share(id, "guest");
    expect(
      (
        await sharePageWithGroup(actor("friend"), id, elsewhere, {
          roleId: roleId("project_editor"),
          subpages: false,
        })
      ).status,
    ).toBe("shared");
    expect(await candidates()).toEqual(
      [...inPlace, ids.guest, elsewhere].sort(),
    );
    await restrict(id, { accounts: ["guest"], groups: [elsewhere] });
    await restrict(id, { accounts: ["owner"] }, "owner");
    // The friend does not see that one here, so it stays when the others change.
    await restrict(id, { accounts: ["member"] });
    expect(listOf(id)).toBe([ids.member, ids.owner].sort().join(","));
    await ok(append(id, "owner"));
    admin(
      `DELETE FROM app.account_group WHERE id IN ('${editors}', '${readers}', '${elsewhere}');`,
    );
  });

  it("ends a lock, which nobody sets while it lasts", async () => {
    const { id } = await create("Schloss");
    await ok(protect(id, "locked"));
    await restrict(id);
    for (const who of ["member", "colleague", "friend"] as const) {
      await refused(protect(id, "none", who));
      await refused(protect(id, "locked", who));
    }
    await refused(protect(id, "none", "admin"), 403, "forbidden");
    await refused(protect(id, "none", "outsider"), 404, "not_found");
    await ok(append(id));
    await unrestrictPage(actor("friend"), id);
    expect(protectionOf(id)).toBe("none");
    // Nothing to end: a lock is not its business.
    await ok(protect(id, "locked"));
    await unrestrictPage(actor("friend"), id);
    expect(protectionOf(id)).toBe("locked");
  });
});

describe("a restricted page", () => {
  it("is changed on no way of the API by anybody who is not on the list", async () => {
    const { id } = await create("Verbindlich", "Eins");
    const under = await create("Darunter", "Kind", { parentId: id });
    const target = await create("Ziel");
    const view = await ok<{ id: string; version: number }>(
      call("member", "POST", `/pages/${id}/base-views`, viewBody),
      201,
    );
    const form = await ok<{ id: string; version: number }>(
      call("member", "POST", `/pages/${id}/base-forms`, formBody),
      201,
    );
    await ok(
      call("member", "POST", `/pages/${id}/versions`, { name: "Erste" }),
      201,
    );
    await ok(append(id));
    await restrict(id, { accounts: ["member"], subpages: true });
    const before = [stateOf(id), stateOf(under.id)];
    const number = sql(
      `SELECT number FROM app.page_version WHERE page_id = '${id}' AND reason = 'requested'`,
    );
    const version = versionOf(id);
    const revision = revisionOf(id);
    const at = `/pages/${id}`;
    const project = { projectId: team.project };
    const pages = [{ id, version }];
    const ways: Record<string, (who: Name) => Promise<Response>> = {
      title: (who) => call(who, "PATCH", at, { version, title: "Anders" }),
      labels: (who) =>
        call(who, "PATCH", at, { version, labels: [otherLabel] }),
      replace: (who) =>
        call(who, "PUT", `${at}/content`, { content: "Neu", revision }),
      insert: (who) => append(id, who),
      "version back": (who) =>
        call(who, "POST", `${at}/versions/${number}/restore`, { revision }),
      symbol: (who) =>
        call(who, "PATCH", `${at}/symbol`, { version: 0, icon: "star" }),
      image: (who) => sendImage(id, who),
      "new view": (who) => call(who, "POST", `${at}/base-views`, viewBody),
      view: (who) =>
        call(who, "PATCH", `${at}/base-views/${view.id}`, {
          version: view.version,
          presentation: "list",
        }),
      "new form": (who) => call(who, "POST", `${at}/base-forms`, formBody),
      form: (who) =>
        call(who, "PATCH", `${at}/base-forms/${form.id}`, {
          version: form.version,
          settings: { ...settings, title: "Neu" },
        }),
      lock: (who) => protect(id, "locked", who),
      order: (who) =>
        call(who, "PUT", `${at}/position`, {
          version,
          parentId: null,
          after: null,
        }),
      parent: (who) => put(id, target.id, who),
      place: (who) => move(id, who),
      "place preview": (who) =>
        call(who, "GET", `${at}/place/preview?projectId=${team.project}`),
      "together to a place": (who) =>
        call(who, "POST", "/pages/move", { pages, ...project }),
      "preview of that": (who) =>
        call(who, "POST", "/pages/move/preview", {
          pages: [id],
          ...project,
        }),
      deletion: (who) => remove(id, who),
      "deletion preview": (who) => call(who, "GET", `${at}/deletion-preview`),
      "new page below": (who) =>
        call(who, "POST", `/${T}/pages`, { ...newPage("Neu"), parentId: id }),
      "page put below": (who) => put(target.id, id, who),
      "page below": (who) => append(under.id, who),
      "page below moved out": (who) => put(under.id, null, who),
    };
    for (const [way, send] of Object.entries(ways)) {
      for (const who of ["colleague", "friend", "owner"] as const) {
        const response = await send(who);
        const text = await response.text();
        // Nobody can lock it now.
        expect(response.status, `${way} ${who} ${text}`).toBe(403);
        const { error } = JSON.parse(text);
        expect(error.code, `${way} ${who}`).toBe("page_restricted");
        expect(error.next).toContain("manages its place");
        expect(text).not.toMatch(/Verbindlich|Darunter|Konto/);
      }
      // Who may not change it anyway hears of that alone, and others of nothing.
      const reader = await send("admin");
      const answer = JSON.stringify(await reader.json());
      expect(reader.status, `${way} ${answer}`).toBeOneOf([403, 409]);
      expect(answer).not.toContain("page_restricted");
      const stranger = await send("outsider");
      expect(stranger.status, way).toBeOneOf([404, 409]);
      expect(JSON.stringify(await stranger.json())).not.toContain(
        "page_restricted",
      );
    }
    const batch = await ok<{ results: { status: number }[] }>(
      call("colleague", "POST", "/batch", {
        operations: [
          {
            method: "PATCH",
            path: `/api/v1/pages/${id}`,
            body: { version, title: "Im Bündel" },
          },
        ],
      }),
    );
    expect(batch.results.map(({ status }) => status)).toEqual([403]);
    expect([stateOf(id), stateOf(under.id)]).toEqual(before);

    // Another place is up to who manages this one.
    for (const way of [
      "place",
      "place preview",
      "together to a place",
      "preview of that",
    ]) {
      const { message, next } = await refused(ways[way]!("member"));
      expect(message, way).toContain("manages its place");
      expect(next, way).toContain("to move it");
    }
    expect([stateOf(id), stateOf(under.id)]).toEqual(before);

    // The one on the list does all else, except for the restriction.
    delete ways.lock;
    delete ways.deletion;
    for (const way of [
      "title",
      "insert",
      "symbol",
      "new view",
      "view",
      "order",
      "new page below",
      "page put below",
      "page below",
      "deletion preview",
    ]) {
      const response = await ways[way]!("member");
      const text = await response.text();
      const isStale = text.includes("version_conflict");
      expect(response.ok || isStale, `${way} ${text}`).toBe(true);
    }
  });

  it("goes on for whoever reads it", async () => {
    const id = await restricted("Lesbar", undefined, "Suchwort");
    for (const who of ["admin", "colleague", "friend"] as const) {
      expect((await get(id, who)).protection).toBe("restricted");
      await ok(call(who, "PUT", `/pages/${id}/watch`, { state: "watching" }));
    }
    // A version keeps what is there and changes nothing of it.
    await ok(
      call("colleague", "POST", `/pages/${id}/versions`, { name: "Gesichert" }),
      201,
    );
    await share(id, "guest", "project_viewer");
    // Without the pages below they stay open.
    const child = await ok<Page>(
      call("colleague", "POST", `/${T}/pages`, {
        ...newPage("Frei", "x"),
        parentId: id,
      }),
      201,
    );
    await ok(append(child.id, "colleague"));
  });

  it("is still followed by the worker, which is no change of an account", async () => {
    const id = await restricted("Gefolgt", undefined, "Suchwort");
    const follows = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.page_content c JOIN app.page_head h USING (page_id) WHERE page_id = '${id}' AND c.revision = h.revision`,
        ),
      (found) => found === "1",
      60_000,
      500,
    );
    expect(follows).toBe("1");
  });

  it("takes nothing that is put there from outside, and leaves no base behind", async () => {
    const id = await restricted("Ziel");
    const before = stateOf(id);
    const bases = () =>
      sql(`SELECT count(*) FROM app.base WHERE workspace_id = '${ws.own}'`);
    const found = bases();
    const base = { kind: "base", id: team.base } as const;
    const refusal = { status: "restricted" };
    for (const who of ["colleague", "friend"] as const) {
      expect(await embedInPage(actor(who), id, base)).toEqual(refusal);
      expect(
        await takeFromPage(actor(who), id, base, ["aaaaaaaaaaaa"]),
      ).toEqual(refusal);
      expect((await previewPageBase(actor(who), id)).status).toBe("restricted");
      expect(
        await createPageBase(actor(who), id, { name: "Neu", seen: null }),
      ).toEqual(refusal);
    }
    expect(bases()).toBe(found);
    expect(stateOf(id)).toBe(before);
    expect((await embedInPage(actor("member"), id, base)).status).toBe(
      "embedded",
    );
  });

  it("is not changed by the runtime role either", async () => {
    const { id } = await create("Direkt");
    const child = await create("Kind", "x", { parentId: id });
    const target = await create("Oben");
    const free = await create("Frei", "x", { parentId: target.id });
    // Below it as well, and nothing has followed its content.
    const low = randomUUID();
    admin(pageRows(ws.own, [{ id: low, place: team.teamspace, title: "Alt" }]));
    admin(`UPDATE app.page SET parent_id = '${child.id}' WHERE id = '${low}';`);
    await ok(call("member", "POST", `/pages/${id}/base-views`, viewBody), 201);
    await ok(call("member", "POST", `/pages/${id}/base-forms`, formBody), 201);
    await ok(
      call("member", "PATCH", `/pages/${id}/symbol`, {
        version: 0,
        icon: "star",
      }),
    );
    const change = (what: string) =>
      `UPDATE page SET ${what} WHERE id = '${id}';`;
    const trash =
      "SELECT set_config('buketz.page_trash', 'on', true) \\g /dev/null\n";
    const ways = [
      change("title = 'x'"),
      `INSERT INTO page_label (page_id, label_id, workspace_id) VALUES ('${id}', '${otherLabel}', '${ws.own}');`,
      change("version = version + 1"),
      change("title_version = title_version, titled_at = now()"),
      change("position = 999"),
      change(`parent_id = '${target.id}'`),
      change(`restore_parent_id = '${target.id}'`),
      `UPDATE page SET place_id = '${team.project}', parent_id = NULL WHERE id IN ('${id}', '${child.id}', '${low}');`,
      `${trash}${change("deleted_at = now(), deleted_with = id")}`,
      change("protection = 'locked'"),
      // On to the pages below, and below the page itself.
      `UPDATE page SET title = 'x' WHERE id = '${child.id}';`,
      `UPDATE page SET parent_id = NULL WHERE id = '${child.id}';`,
      `UPDATE page SET protection = 'locked' WHERE id = '${child.id}';`,
      `UPDATE page SET parent_id = '${child.id}' WHERE id = '${free.id}';`,
      `INSERT INTO page (id, workspace_id, place_id, parent_id, position, title, created_by)
         VALUES (gen_random_uuid(), '${ws.own}', '${team.teamspace}', '${id}', 99, 'x', app.acting_account());`,
      `INSERT INTO page_version (page_id, workspace_id, number, title, created_by)
         SELECT id, workspace_id, app.next_page_version(id), title, app.acting_account() FROM page WHERE id = '${id}';`,
      `INSERT INTO page_change (page_id, workspace_id, revision, yjs_update, blocks, created_by)
         VALUES ('${id}', '${ws.own}', 99, '\\x0000', '{}', app.acting_account());`,
      `INSERT INTO page_state (page_id, workspace_id, revision, format, state) VALUES ('${id}', '${ws.own}', 99, 1, '\\x0000');`,
      `UPDATE page_head SET revision = revision + 1 WHERE page_id = '${id}';`,
      `INSERT INTO page_version (page_id, workspace_id, number, title, created_by, reason) VALUES ('${id}', '${ws.own}', 1000, 'x', app.acting_account(), 'change');`,
      `UPDATE page_head SET covered_revision = NULL WHERE page_id = '${id}';`,
      // What is derived from the content.
      `INSERT INTO page_content (page_id, workspace_id, revision, content) VALUES ('${low}', '${ws.own}', 0, '{}');`,
      `SELECT app.set_page_references('${id}', '{x}', '{page}', '{${target.id}}');`,
      `SELECT app.set_page_file_usages('${id}', '{x}', '{${team.file}}');`,
      `SELECT app.set_page_base_usages('${id}', '{${team.base}}');`,
      `UPDATE symbol SET icon = 'moon' WHERE id = '${id}';`,
      `INSERT INTO symbol (workspace_id, page_id) VALUES ('${ws.own}', '${child.id}');`,
      `UPDATE base_page_view SET presentation = 'list' WHERE page_id = '${id}';`,
      `INSERT INTO base_page_view (workspace_id, base_id, table_id, page_id, presentation, options)
         VALUES ('${ws.own}', '${team.base}', '${table}', '${id}', 'table', '{}');`,
      `UPDATE base_page_form SET settings = settings || '{"title": "x"}' WHERE page_id = '${id}';`,
      `INSERT INTO base_page_form (workspace_id, base_id, table_id, page_id, settings)
         VALUES ('${ws.own}', '${team.base}', '${table}', '${id}', '${JSON.stringify(settings)}');`,
    ];
    for (const way of ways) {
      expect(acting("colleague", way), way).not.toContain("ERROR");
    }
    await restrict(id, { accounts: ["member"], subpages: true });
    for (const way of ways) {
      for (const who of ["colleague", "friend"] as const) {
        expect(acting(who, way), way).toContain("the page is restricted");
      }
      if (way.includes("place_id = ")) {
        expect(acting("member", way), way).toContain("the page is restricted");
      } else if (!way.includes("protection =")) {
        expect(acting("member", way), way).not.toContain("ERROR");
      }
    }
    for (const who of ["admin", "guest", "outsider"] as const) {
      expect(count(who, change("title = 'x'").slice(0, -1))).toBe("0");
    }
    // Nobody deletes for good but the worker.
    expect(count("member", `DELETE FROM page WHERE id = '${id}'`)).toBe("0");
    // The restriction itself has only its functions, also for whoever may use them.
    for (const who of ["member", "colleague", "friend", "owner"] as const) {
      for (const way of [
        change("restricted = false, restricted_subpages = false"),
        change("restricted_subpages = false"),
        change(`restriction_sources = '{${free.id}}'`),
        `UPDATE page SET restricted = true WHERE id = '${free.id}';`,
        `UPDATE page SET leaves_restriction = '${id}' WHERE id = '${free.id}';`,
        `INSERT INTO page (id, workspace_id, place_id, position, title, created_by, restricted)
           VALUES (gen_random_uuid(), '${ws.own}', '${team.teamspace}', 99, 'x', app.acting_account(), true);`,
      ]) {
        expect(acting(who, way), way).toContain("the page is restricted");
      }
      for (const way of [
        `INSERT INTO page_editor (page_id, workspace_id, user_id) VALUES ('${id}', '${ws.own}', '${ids[who]}');`,
        `DELETE FROM page_editor WHERE page_id = '${id}';`,
        "SELECT * FROM page_editor;",
      ]) {
        expect(acting(who, way), way).toContain("permission denied");
      }
    }
    for (const who of ["member", "colleague", "admin", "outsider"] as const) {
      for (const way of [
        `SELECT app.restrict_page('${id}', false, '{${ids[who]}}', '{}');`,
        `SELECT app.unrestrict_page('${id}');`,
      ]) {
        expect(acting(who, way), way).toContain("the page is not managed");
      }
    }
  });
});

describe("the list", () => {
  it("names a group for whoever is in it at the moment", async () => {
    const group = addGroup("Fachleute", ["colleague"], "project_editor");
    const id = await restricted("Gruppe", { groups: [group] });
    await ok(append(id, "colleague"));
    await refused(append(id, "member"));
    admin(join(group, "member"));
    await ok(append(id, "member"));
    admin(leave(group, "colleague"));
    await refused(append(id, "colleague"));
    // A group that reads only does not get to edit by it.
    admin(join(group, "admin"));
    admin(
      `UPDATE app.place_group SET role_id = ${role("project_viewer")} WHERE group_id = '${group}';`,
    );
    await refused(append(id, "admin"), 403, "forbidden");
    // With the group it is nobody any more, until whoever manages the place names somebody.
    admin(`DELETE FROM app.account_group WHERE id = '${group}';`);
    expect(listOf(id)).toBe("");
    expect(protectionOf(id)).toBe("restricted");
    for (const who of ["member", "colleague", "friend", "owner"] as const) {
      await refused(append(id, who));
    }
    await restrict(id, { accounts: ["friend"] });
    await ok(append(id, "friend"));
  });

  it("gives nobody a right that is gone", async () => {
    const id = await restricted("Recht weg", {
      accounts: ["member", "colleague"],
    });
    setRole("colleague", "project_viewer");
    try {
      await refused(append(id, "colleague"), 403, "forbidden");
      await refused(protect(id, "none", "colleague"), 403, "forbidden");
      expect((await seenBy(id, "colleague"))!.canChange).toBe(false);
      expect(listOf(id)).toContain(ids.colleague);
      // Whoever is named still stays on it.
      await restrict(id, { accounts: ["member", "colleague"] });
    } finally {
      setRole("colleague", "project_editor");
    }
    await ok(append(id, "colleague"));
  });

  it("takes nobody in over a group that they could only fill", async () => {
    const group = addGroup("Benannt", ["colleague"], "project_editor");
    const { id } = await create("Nur die Gruppe");
    const add = (who: Name) =>
      addGroupMember(actor("admin"), ws.own, group, ids[who]);
    // Whoever manages groups, and edits where this one does.
    setRole("admin", "project_editor");
    try {
      expect(await add("friend")).toEqual({ status: "added" });
      await restrict(id, { groups: [group] });
      const refuses = async () => {
        for (const who of ["admin", "member"] as const) {
          expect(await add(who)).toEqual({ status: "group_not_assignable" });
          const direct = acting("admin", join(group, who).replace("app.", ""));
          expect(direct).toContain("row-level security");
          expect(direct).not.toContain(id);
        }
      };
      await refuses();
      await refused(append(id, "admin"));
      // It may come back with its list.
      await ok(remove(id, "colleague"));
      await refuses();
      await ok(restore(id));
      setRole("admin", "project_manager");
      expect(await add("member")).toEqual({ status: "added" });
    } finally {
      setRole("admin", "project_viewer");
      admin(`DELETE FROM app.account_group WHERE id = '${group}';`);
    }
  });

  it("loses whoever leaves the workspace", async () => {
    const { id } = await create("Ausgeschieden");
    await share(id, "guest");
    await restrict(id, { accounts: ["guest"] });
    await ok(appendShared(id, "guest"));
    await refused(append(id, "member"));
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.guest}';`,
    );
    try {
      expect(listOf(id)).toBe("");
      expect(protectionOf(id)).toBe("restricted");
      await refused(append(id, "member"));
      await restrict(id);
      await ok(append(id, "member"));
    } finally {
      admin(
        `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids.guest}', ${role("guest")});`,
      );
    }
    expect(listOf(id)).toBe(ids.member);
  });

  it("counts for a share too, which is no way around it", async () => {
    const { id } = await create("Geteilt");
    await share(id, "guest");
    await restrict(id);
    const before = stateOf(id);
    type Shared = { version: number; canEdit: boolean; protection: string };
    const read = async () => {
      const response = await call("guest", "GET", `/shared-pages/${id}`);
      const text = await response.text();
      expect(text).not.toMatch(/hiddenEditors|editors|Konto/);
      return JSON.parse(text) as Shared;
    };
    const { version, ...state } = await read();
    expect(state).toMatchObject({ canEdit: false, protection: "restricted" });
    const { next } = await refused(
      call("guest", "PATCH", `/shared-pages/${id}`, {
        version,
        title: "Meins",
      }),
    );
    expect(next).not.toMatch(/\/api\/v1|place/);
    await refused(appendShared(id, "guest"));
    for (const path of ["protection", "editors"]) {
      const response = await call("guest", "GET", `/pages/${id}/${path}`);
      expect(response.status).toBeOneOf([404, 405]);
    }
    expect(stateOf(id)).toBe(before);
    await restrict(id, { accounts: ["guest"] });
    expect(await read()).toMatchObject({
      canEdit: true,
      protection: "restricted",
    });
    await ok(appendShared(id, "guest"));
    await refused(append(id, "guest"), 404, "not_found");
    // With the share alone.
    await refused(append(id, "member"));
  });

  it("counts for an agent as for its account, within the limits of its token", async () => {
    const mine = await restricted("Agent");
    const others = await restricted("Agent fremd", { accounts: ["colleague"] });
    await ok(append(mine, "member"));
    await refused(append(others, "member"));
    const token = (more: string, values: string) => {
      const created = createApiTokenValue();
      admin(
        `INSERT INTO app.api_token (user_id, name, token_hash, prefix, ${more})
         VALUES ('${ids.member}', 'begrenzt', '${created.hash}', '${created.displayPrefix}', ${values});`,
      );
      return created;
    };
    await refused(
      append(mine, token("read_only", "true")),
      403,
      "token_read_only",
    );
    const elsewhere = token(
      "workspace_ids, project_ids",
      `'{}', '{${team.project}}'`,
    );
    await refused(append(mine, elsewhere), 404, "not_found");
  });
});

describe("who learns of the list", () => {
  it("is told names only of those it sees in the place, and else a number", async () => {
    const elsewhere = addGroup("Beirat", ["guest"]);
    const { id } = await create("Namen");
    await share(id, "guest");
    expect(
      (
        await sharePageWithGroup(actor("friend"), id, elsewhere, {
          roleId: roleId("project_editor"),
          subpages: false,
        })
      ).status,
    ).toBe("shared");
    await restrict(id, { accounts: ["owner"] }, "owner");
    await restrict(id, { accounts: ["member", "guest"], groups: [elsewhere] });
    const own = { kind: "account", id: ids.member, name: "Konto member" };
    const reader = await seenBy(id, "admin");
    expect(reader).toEqual({
      protection: "restricted",
      canChange: false,
      restriction: {
        inheritedFrom: null,
        subpages: false,
        editors: [own],
        hiddenEditors: 3,
      },
    });
    expect((await seenBy(id, "member"))!.canChange).toBe(true);
    // Whoever manages the place knows the shares.
    const managed = (await seenBy(id, "friend"))!;
    expect(managed.canChange).toBe(false);
    expect(managed.restriction!.editors!.map((it) => it.id).sort()).toEqual(
      [ids.member, ids.guest, elsewhere].sort(),
    );
    expect(managed.restriction!.hiddenEditors).toBe(1);

    expect(await ok(call("admin", "GET", `/pages/${id}/protection`))).toEqual(
      reader,
    );
    await refused(
      call("outsider", "GET", `/pages/${id}/protection`),
      404,
      "not_found",
    );
    await refused(
      call("guest", "GET", `/pages/${id}/protection`),
      404,
      "not_found",
    );
    const limited = createApiTokenValue();
    admin(
      `INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids)
       VALUES ('${ids.member}', 'Ort', '${limited.hash}', '${limited.displayPrefix}', '{}', '{${team.teamspace}}');`,
    );
    expect(await ok(call(limited, "GET", `/pages/${id}/protection`))).toEqual({
      protection: "restricted",
      canChange: true,
      restriction: {
        inheritedFrom: null,
        subpages: false,
        editors: null,
        hiddenEditors: null,
      },
    });
    admin(`DELETE FROM app.account_group WHERE id = '${elsewhere}';`);
  });

  it("is not told by the export of the workspace", async () => {
    const id = await restricted("Export");
    const response = await call(
      "colleague",
      "GET",
      `/workspaces/${ws.own}/export`,
    );
    const text = await response.text();
    expect(response.status, text.slice(0, 300)).toBe(200);
    const { pages } = JSON.parse(text) as {
      pages: { id: string; protection: string }[];
    };
    const page = pages.find((it) => it.id === id)!;
    expect(page.protection).toBe("restricted");
    expect(JSON.stringify(page)).not.toMatch(/editor/i);
  });
});

describe("with the pages below", () => {
  it("the nearest list counts, and a lock besides", async () => {
    const top = await restricted("Handbuch", {
      accounts: ["member"],
      subpages: true,
    });
    const middle = (await create("Teil", "x", { parentId: top })).id;
    const low = (await create("Kapitel", "x", { parentId: middle })).id;
    await refused(append(low, "colleague"));
    await ok(append(low, "member"));
    expect((await get(low)).protection).toBe("none");
    expect(await seenBy(low)).toMatchObject({
      protection: "none",
      canChange: false,
      restriction: {
        inheritedFrom: { id: top, title: "Handbuch" },
        subpages: true,
        hiddenEditors: 0,
      },
    });

    // Its own list, for itself alone: what is below still belongs to the top.
    await restrict(middle, { accounts: ["colleague"] });
    await ok(append(middle, "colleague"));
    await refused(append(middle, "member"));
    await ok(append(low, "member"));
    await refused(append(low, "colleague"));
    await restrict(middle, { accounts: ["colleague"], subpages: true });
    await ok(append(low, "colleague"));
    await refused(append(low, "member"));
    await unrestrictPage(actor("friend"), middle);
    await refused(append(middle, "colleague"));

    // Whoever is on the list locks and unlocks a page below, nobody else.
    await refused(protect(low, "locked", "colleague"));
    await ok(protect(low, "locked"));
    await refused(append(low), 409, "page_locked");
    await refused(append(low, "colleague"));
    await refused(append(low, "admin"), 403, "forbidden");
    await ok(protect(low, "none"));

    await restrict(top, { accounts: ["member"] });
    await ok(append(low, "colleague"));
    await refused(append(top, "colleague"));
  });

  it("comes along with a page that is moved out, and holds one that is moved in", async () => {
    const top = await restricted("Oben", {
      accounts: ["member"],
      subpages: true,
    });
    const child = (await create("Kind", "x", { parentId: top })).id;
    const low = (await create("Enkel", "x", { parentId: child })).id;
    const other = (await create("Andere")).id;
    await refused(put(child, null, "colleague"));
    await refused(put(low, other, "friend"));
    // Whoever may do so does not end the restriction by it.
    await ok(put(child, null));
    expect([protectionOf(child), listOf(child)]).toEqual([
      "restricted+",
      ids.member,
    ]);
    expect(protectionOf(low)).toBe("none");
    await refused(append(child, "colleague"));
    await refused(append(low, "colleague"));

    await refused(put(other, top, "colleague"));
    await ok(put(other, top));
    await refused(append(other, "colleague"));

    // A page with a list for itself alone is not enough for those below it.
    const between = (await create("Zwischen", "x", { parentId: top })).id;
    const under = (await create("Unter", "x", { parentId: between })).id;
    await restrict(between, { accounts: ["member", "colleague"] });
    await ok(put(between, null));
    expect([protectionOf(between), listOf(between).split(",").length]).toEqual([
      "restricted",
      2,
    ]);
    expect([protectionOf(under), listOf(under)]).toEqual([
      "restricted+",
      ids.member,
    ]);
  });

  it("comes along to below another list as well, unless the same one counts there", async () => {
    const top = await restricted("Erste Liste", {
      accounts: ["member"],
      subpages: true,
    });
    const other = await restricted("Zweite Liste", {
      accounts: ["member", "colleague"],
      subpages: true,
    });
    const child = (await create("Wechselt", "x", { parentId: top })).id;
    const inner = (await create("Innen", "x", { parentId: top })).id;
    await ok(put(child, other));
    expect([protectionOf(child), listOf(child)]).toEqual([
      "restricted+",
      ids.member,
    ]);
    await refused(append(child, "colleague"));
    await ok(put(child, null));
    expect(listOf(child)).toBe(ids.member);
    await ok(put(inner, child));
    await ok(put(child, top));
    // Below the first list again there is nothing left of a copy, whichever way they came.
    for (const page of [child, inner]) {
      expect([protectionOf(page), listOf(page)]).toEqual(["none", ""]);
    }
    await ok(put(inner, top));
    expect(protectionOf(inner)).toBe("none");
  });

  it("does not go out of date on a page that comes back to it", async () => {
    const top = await restricted("Quelle", {
      accounts: ["member"],
      subpages: true,
    });
    const [child, own, changed, apart] = await Promise.all(
      ["Kopie", "Eigene", "Geändert", "Für sich"].map(
        async (title) => (await create(title, "x", { parentId: top })).id,
      ),
    ).then((found) => found as [string, string, string, string]);
    const below = (await create("Darunter", "x", { parentId: apart })).id;
    await restrict(own, { accounts: ["member"], subpages: true });
    await restrict(apart, { accounts: ["member"] });
    for (const page of [child, own, changed, apart]) await ok(put(page, null));
    expect([child, below].map(protectionOf)).toEqual([
      "restricted+",
      "restricted+",
    ]);
    // Decided on by who manages the place, even if to the same.
    await restrict(changed, { accounts: ["member"], subpages: true });
    await restrict(top, { accounts: ["member", "colleague"], subpages: true });
    for (const page of [child, own, changed, apart]) await ok(put(page, top));
    expect([child, own, changed, apart, below].map(protectionOf)).toEqual([
      "none",
      "restricted+",
      "restricted+",
      "restricted",
      "none",
    ]);
    for (const page of [child, below]) {
      expect(listOf(page)).toBe("");
      await ok(append(page, "colleague"));
    }
    for (const page of [own, changed, apart]) {
      await refused(append(page, "colleague"));
    }
    // Below a page that had it from there itself, and that is under it again since.
    await ok(put(child, null));
    const low = (await create("Tief", "x", { parentId: child })).id;
    await ok(put(low, null));
    await ok(put(child, top));
    await ok(put(low, child));
    expect([protectionOf(low), listOf(low)]).toEqual(["none", ""]);
  });

  it("ends copies as well when it counts there again without a move", async () => {
    const list = { accounts: ["member"] as Name[], subpages: true };
    const wider = { accounts: ["member", "colleague"] as Name[] };
    const top = await restricted("Oben", list);
    const child = (await create("Hin und her", "x", { parentId: top })).id;
    const low = (await create("Darunter", "x", { parentId: child })).id;
    const end = (page: string) => unrestrictPage(actor("friend"), page);
    await ok(put(child, null));
    await end(top);
    await ok(put(child, top));
    expect(protectionOf(child)).toBe("restricted+");
    // For the page alone it is none for what is below.
    await restrict(top, wider);
    expect(protectionOf(child)).toBe("restricted+");
    await restrict(top, { ...wider, subpages: true });
    expect([protectionOf(child), listOf(child)]).toEqual(["none", ""]);
    await ok(append(low, "colleague"));

    // A page in between had a list of its own.
    const middle = (await create("Mitte", "x", { parentId: top })).id;
    await restrict(middle, list);
    await ok(put(child, null));
    await ok(put(child, middle));
    expect(protectionOf(child)).toBe("restricted+");
    await restrict(top, list);
    expect(protectionOf(child)).toBe("restricted+");
    await end(middle);
    expect([protectionOf(child), listOf(child)]).toEqual(["none", ""]);
    await refused(append(low, "colleague"));
    // What was decided on for a page itself stays.
    await restrict(child, wider);
    await end(top);
    await restrict(top, list);
    expect(protectionOf(child)).toBe("restricted");
  });

  it("leaves a lock as it was, which those on the list still end", async () => {
    const top = await restricted("Mit Schloss", {
      accounts: ["member"],
      subpages: true,
    });
    const child = (await create("Gesperrt", "x", { parentId: top })).id;
    await ok(protect(child, "locked"));
    await ok(put(child, null));
    expect([protectionOf(child), listOf(child)]).toEqual([
      "locked restricted+",
      ids.member,
    ]);
    const states = async () =>
      Object.fromEntries(
        await Promise.all(
          (["member", "colleague", "admin"] as const).map(async (who) => {
            const seen = (await seenBy(child, who))!;
            expect(seen.restriction).toMatchObject({ inheritedFrom: null });
            expect((await get(child, who)).protection).toBe(seen.protection);
            return [who, [seen.protection, seen.canChange]] as const;
          }),
        ),
      );
    expect(await states()).toEqual({
      member: ["locked", false],
      colleague: ["restricted", false],
      admin: ["restricted", false],
    });
    await refused(append(child), 409, "page_locked");
    for (const who of ["colleague", "friend"] as const) {
      await refused(append(child, who));
      await refused(protect(child, "none", who));
    }
    const unlock = `UPDATE page SET protection = 'none' WHERE id = '${child}';`;
    expect(acting("colleague", unlock)).toContain("the page is restricted");
    expect(await ok<Page>(protect(child, "none"))).toMatchObject({
      protection: "restricted",
    });
    await ok(append(child));
    await refused(append(child, "colleague"));
    await refused(protect(child, "locked"));

    // Under the list again it only has the lock, and both end with what who manages the place does.
    const lock = async () => {
      await ok(put(child, top));
      await ok(protect(child, "locked"));
      await ok(put(child, null));
    };
    await lock();
    await ok(put(child, top));
    expect(protectionOf(child)).toBe("locked");
    await ok(put(child, null));
    await restrict(child);
    expect(protectionOf(child)).toBe("restricted");
    await unrestrictPage(actor("friend"), child);
    await lock();
    await unrestrictPage(actor("friend"), child);
    expect(protectionOf(child)).toBe("none");
  });

  it("nothing above is moved or deleted without the right to all of it", async () => {
    const top = (await create("Ordner")).id;
    const child = (await create("Geheimname", "x", { parentId: top })).id;
    const low = (await create("Ganz unten", "x", { parentId: child })).id;
    await restrict(low);
    const before = [top, child, low].map(stateOf);
    const other = (await create("Anderswo")).id;
    for (const send of [
      () => put(top, other, "colleague"),
      () =>
        call("colleague", "PUT", `/pages/${top}/position`, {
          version: versionOf(top),
          parentId: null,
          after: null,
        }),
      () => put(child, null, "colleague"),
      () => move(top, "colleague"),
      () =>
        call("colleague", "POST", "/pages/move", {
          pages: [top, other].map((id) => ({ id, version: versionOf(id) })),
          projectId: team.project,
        }),
      () => remove(top, "colleague"),
      () => remove(child, "friend"),
    ]) {
      const error = await refused(send());
      expect(JSON.stringify(error)).not.toMatch(/Ganz unten|Geheimname|Konto/);
    }
    for (const way of [
      `UPDATE page SET parent_id = '${other}' WHERE id = '${top}';`,
      `UPDATE page SET position = 5 WHERE id = '${child}';`,
      // Leaving the one below behind does not help.
      `UPDATE page SET deleted_at = now(), deleted_with = id WHERE id = '${top}';`,
    ]) {
      expect(acting("colleague", way), way).toContain("the page is restricted");
    }
    expect([top, child, low].map(stateOf)).toEqual(before);
    // All else of the pages above stays open.
    await ok(append(top, "colleague"));
    await ok(put(top, other));
    await ok(remove(top));
  });
});

describe("the trash", () => {
  it("gives a page back restricted, to where it was and nowhere else", async () => {
    const id = await restricted("Weg und zurück", {
      accounts: ["member", "friend"],
    });
    const list = listOf(id);
    await refused(remove(id, "colleague"));
    await ok(remove(id));
    // While it is there nobody restricts it, nor ends that.
    expect((await unrestrictPage(actor("friend"), id)).status).toBe(
      "not_found",
    );
    const preview = (who: Name) =>
      call(
        who,
        "GET",
        `/pages/${id}/restore/preview?projectId=${team.project}`,
      );
    await refused(preview("colleague"));
    await refused(restore(id, "colleague", { projectId: team.project }));
    const trash =
      "SELECT set_config('buketz.page_trash', 'on', true) \\g /dev/null\n";
    for (const what of [
      `deleted_at = NULL, deleted_with = NULL, place_id = '${team.project}'`,
      "deleted_at = NULL, deleted_with = NULL, title = 'x'",
      "deleted_at = deleted_at - interval '20 days'",
    ]) {
      expect(
        acting(
          "colleague",
          `${trash}UPDATE page SET ${what} WHERE id = '${id}';`,
        ),
        what,
      ).toContain("the page is restricted");
    }
    const back = await ok<Page>(restore(id, "colleague"));
    expect(back.protection).toBe("restricted");
    expect(listOf(id)).toBe(list);
    await refused(append(id, "colleague"));

    await ok(remove(id));
    // Whoever is on the list alone gets it nowhere else, on no way.
    for (const send of [
      () => preview("member"),
      () => restore(id, "member", { projectId: team.project }),
    ]) {
      expect((await refused(send())).message).toContain("manages its place");
    }
    expect(
      acting(
        "member",
        `${trash}UPDATE page SET deleted_at = NULL, deleted_with = NULL, place_id = '${team.project}' WHERE id = '${id}';`,
      ),
    ).toContain("the page is restricted");
    await ok(preview("friend"));
    await ok(restore(id, "friend", { projectId: team.project }));
    expect(listOf(id)).toBe(list);
    await refused(append(id, "colleague"));
  });

  it("loses no restriction of a page above on the way", async () => {
    const top = await restricted("Dach", {
      accounts: ["member", "friend"],
      subpages: true,
    });
    const names = ["Eins", "Zwei", "Drei"];
    const [first, second, third] = await Promise.all(
      names.map(async (it) => (await create(it, "x", { parentId: top })).id),
    ).then((found) => found as [string, string, string]);
    await ok(remove(first));
    await ok(remove(second));
    await ok(remove(top));
    // At the top for now, while the page that covers it is in the trash.
    const back = await ok<Page>(restore(first, "colleague"));
    expect(back.parentId).toBeNull();
    await refused(append(first, "colleague"));
    await ok(append(first));
    expect(protectionOf(first)).toBe("restricted+");
    // Whoever may not change them brings back what belongs together all the same.
    const again = await ok<Page>(restore(top, "colleague"));
    expect(again.protection).toBe("restricted");
    expect((await get(first)).parentId).toBe(top);
    expect((await get(third)).parentId).toBe(top);
    // Its list counts again, and no copy of it stays behind.
    expect([protectionOf(first), listOf(first)]).toEqual(["none", ""]);
    for (const id of [top, first, third]) {
      await refused(append(id, "colleague"));
    }

    // Left behind in the trash when the page above goes elsewhere.
    await ok(move(top, "friend"));
    const left = await ok<Page>(restore(second, "colleague"));
    expect(left).toMatchObject({ parentId: null, protection: "restricted" });
    await refused(append(second, "colleague"));
    await ok(append(second));
  });

  it("keeps it when the page above is deleted for good", async () => {
    const top = await restricted("Fristende", {
      accounts: ["member"],
      subpages: true,
    });
    const child = (await create("Bleibt übrig", "x", { parentId: top })).id;
    await ok(remove(child));
    await ok(remove(top));
    // As the worker does it, without an account.
    admin(
      `UPDATE app.page SET deleted_at = now() - interval '90 days' WHERE id = '${top}';`,
    );
    const session = psqlConnection();
    session.stdin!.end(
      `BEGIN;
SELECT app.detach_expired_subpages('${top}');
DELETE FROM page WHERE id = '${top}' AND app.trash_until(workspace_id, deleted_at) <= now();
COMMIT;\n`,
    );
    await new Promise((done) => session.on("close", done));
    expect(sql(`SELECT count(*) FROM app.page WHERE id = '${top}'`)).toBe("0");
    await ok(restore(child, "colleague"));
    expect([protectionOf(child), listOf(child)]).toEqual([
      "restricted+",
      ids.member,
    ]);
    await refused(append(child, "colleague"));
  });
});

describe("the runtime role", () => {
  const trash =
    "SELECT set_config('buketz.page_trash', 'on', true) \\g /dev/null\n";
  const top = (editors: Editors = { accounts: ["member"], subpages: true }) =>
    restricted("Geschlossen", editors);
  const tree = async (parentId: string) => {
    const mid = (await create("Mitte", "x", { parentId })).id;
    return [mid, (await create("Unten", "x", { parentId: mid })).id] as const;
  };

  it("brings no page below a list by where it would return to", async () => {
    const id = await top();
    const own = (await create("Von mir")).id;
    const set = `UPDATE page SET restore_parent_id = '${id}' WHERE id = '${own}';`;
    const back = `UPDATE page SET parent_id = '${id}', restore_parent_id = NULL WHERE id = '${own}';`;
    const added = randomUUID();
    for (const way of [
      `${set}\n${back}`,
      `INSERT INTO page (id, workspace_id, place_id, restore_parent_id, position, title, created_by)
  VALUES ('${added}', '${ws.own}', '${team.teamspace}', '${id}', 99, 'x', app.acting_account());`,
    ]) {
      expect(acting("colleague", way), way).toContain("the page is restricted");
      expect(acting("member", way), way).not.toContain("ERROR");
    }
  });

  it("finds within a statement what counted before it, in any order", async () => {
    const id = await top();
    const [mid, low] = await tree(id);
    await ok(remove(id));
    // What anybody may: back to the top until the page above is there again.
    const back = `deleted_at = NULL, deleted_with = NULL, parent_id = NULL, restore_parent_id = parent_id`;
    const rename = "title = 'x', deleted_at = NULL, deleted_with = NULL";
    const change = (what: string, page: string) =>
      `UPDATE page SET ${what} WHERE id = '${page}' RETURNING 1`;
    const write = `INSERT INTO page_change (page_id, workspace_id, revision, yjs_update, blocks, created_by)
  VALUES ('${low}', '${ws.own}', 99, '\\x0000', '{}', app.acting_account()) RETURNING 1`;
    const both = (a: string, b: string) =>
      `${trash}WITH a AS (${a}), b AS (${b}) SELECT 1;`;
    const detach = change(back, mid);
    for (const other of [
      change(rename, low),
      write,
      change(
        "parent_id = NULL, deleted_at = NULL, deleted_with = NULL, position = 77",
        low,
      ),
    ]) {
      for (const way of [both(detach, other), both(other, detach)]) {
        expect(acting("colleague", way), way).toContain(
          "the page is restricted",
        );
      }
    }
    // Both at once are only returned, and neither loses the list.
    for (const way of [
      both(detach, change(back, low)),
      both(change(back, low), detach),
    ]) {
      const out = acting(
        "colleague",
        `${way}\nSELECT 'open ' || count(*) FROM page WHERE id IN ('${mid}', '${low}') AND NOT restricted;\n${change("title = 'x'", low)};`,
      );
      expect(out, way).toContain("open 0");
      expect(out, way).toContain("the page is restricted");
    }
  });

  it("leaves a statement with nothing of its own behind", async () => {
    const id = await top();
    const [mid, low] = await tree(id);
    await ok(put(mid, null));
    await ok(put(low, id));
    expect(
      sql(`SELECT count(*) FROM app.page WHERE leaves_restriction IS NOT NULL`),
    ).toBe("0");
  });
});

describe("another place", () => {
  it("takes the page with its list, which counts for whoever edits there", async () => {
    const { id } = await create("Umzug");
    await share(id, "guest");
    await restrict(id, {
      accounts: ["member", "guest", "colleague", "friend"],
    });
    const low = (await create("Unterseite", "x", { parentId: id })).id;
    setRole("colleague", "project_viewer", team.project);
    try {
      await refused(move(id));
      await ok(move(id, "friend"));
      expect(protectionOf(id)).toBe("restricted");
      expect(listOf(id).split(",")).toHaveLength(4);
      expect(await get(low)).toMatchObject({ protection: "none" });
      // The share has ended with the place, and the list is none.
      await refused(appendShared(id, "guest"), 404, "not_found");
      await refused(append(id, "guest"), 404, "not_found");
      await refused(append(id, "colleague"), 403, "forbidden");
      await ok(append(id));
      expect((await seenBy(id))!.restriction!.hiddenEditors).toBe(1);
      // Whoever manages that place decides from now on.
      await restrict(id, { accounts: ["friend"] });
      await refused(append(id));
      await ok(append(id, "friend"));
    } finally {
      setRole("colleague", "project_editor", team.project);
    }
  });

  it("does not free a page that only one above restricted", async () => {
    const top = await restricted("Bleibt hier", {
      accounts: ["member", "friend"],
      subpages: true,
    });
    const child = (await create("Geht", "x", { parentId: top })).id;
    const mate = (await create("Geht mit", "x", { parentId: top })).id;
    const together = (who: Name) =>
      call(who, "POST", "/pages/move", {
        pages: [{ id: mate, version: versionOf(mate) }],
        projectId: team.project,
      });
    await refused(move(child, "colleague"));
    await refused(move(child));
    await refused(together("member"));
    await ok(move(child, "friend"));
    await ok(together("friend"));
    for (const id of [child, mate]) {
      expect([protectionOf(id), listOf(id)]).toEqual([
        "restricted+",
        listOf(top),
      ]);
      await refused(append(id, "colleague"));
    }
  });

  it("gets nobody rid of a list who is only on it", async () => {
    // In their own place they would manage it, but only who manages this one takes a page there.
    const { id: area } = await ok(
      call("member", "PUT", `/workspaces/${ws.own}/personal-area`),
    );
    const own = await restricted("Zu mir");
    const under = (await create("Darüber")).id;
    const low = (await create("Darin", "x", { parentId: under })).id;
    const side = (await create("Daneben", "x", { parentId: under })).id;
    await restrict(low);
    const covering = await restricted("Oberhalb", {
      accounts: ["member"],
      subpages: true,
    });
    const child = (await create("Unterhalb", "x", { parentId: covering })).id;
    const before = [own, under, low, covering, child].map(stateOf);
    const home = { projectId: undefined, personalId: area };
    for (const id of [own, under, covering, child]) {
      const pages = [{ id, version: versionOf(id) }];
      for (const send of [
        () => move(id, "member", home),
        () =>
          call(
            "member",
            "GET",
            `/pages/${id}/place/preview?personalId=${area}`,
          ),
        () =>
          call("member", "POST", "/pages/move", { pages, personalId: area }),
        () =>
          call("member", "POST", "/pages/move/preview", {
            pages: [id],
            personalId: area,
          }),
      ]) {
        const { message, next } = await refused(send(), 403, "copy_only");
        expect(message).toContain("manages the place");
        expect(next).not.toMatch(/Zu mir|Darin|Konto/);
      }
    }
    const to = (what: string, ...pages: string[]) =>
      `UPDATE page SET place_id = '${area}'${what} WHERE id IN (${pages.map((id) => `'${id}'`).join(",")});`;
    for (const way of [
      to("", own),
      to("", under, low, side),
      to(", parent_id = NULL", child),
      to("", covering, child),
      // Out of what covers it first.
      `UPDATE page SET parent_id = NULL WHERE id = '${child}';\n${to("", child)}`,
    ]) {
      expect(acting("member", way), way).toContain("the page is restricted");
    }
    // Nor by leaving the page above behind, where nobody asks for it.
    for (const who of ["member", "colleague"] as const) {
      const way = `SET CONSTRAINTS ALL DEFERRED;\n${to("", child)}`;
      expect(
        acting(
          who,
          way.replaceAll(area, who === "member" ? area : team.project),
        ),
        who,
      ).toContain("page_parent_fkey");
    }
    expect([own, under, low, covering, child].map(stateOf)).toEqual(before);

    // Who manages the place and is on no list does not either, and with both it goes.
    await refused(move(under, "friend"));
    await restrict(low, { accounts: ["friend"] });
    await ok(move(under, "friend"));
    expect([protectionOf(low), listOf(low)]).toEqual([
      "restricted",
      ids.friend,
    ]);
    // For whoever manages both places and is on the list it goes home.
    setRole("member", "project_manager");
    try {
      await ok(move(own, "member", home));
    } finally {
      setRole("member", "project_editor");
    }
  });

  it("goes with its place, whoever is on the list", async () => {
    const id = await restricted("Am Ort");
    const archive = (at: string) =>
      admin(
        `UPDATE app.teamspace SET archived_at = ${at} WHERE id = '${team.teamspace}';`,
      );
    archive("now()");
    try {
      expect((await get(id)).protection).toBe("restricted");
    } finally {
      archive("NULL");
    }
    expect(listOf(id)).toBe(ids.member);
  });

  it("belongs to its owner in a personal area", async () => {
    const { id: area } = await ok(
      call("member", "PUT", `/workspaces/${ws.own}/personal-area`),
    );
    admin(
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${area}', '${ws.own}', 'personal', '${ids.colleague}', ${role("project_editor")}),
  ('${area}', '${ws.own}', 'personal', '${ids.guest}', ${role("project_editor")});`,
    );
    const { id } = await ok<Page>(
      call(
        "member",
        "POST",
        `/personal-areas/${area}/pages`,
        newPage("Privat", "x"),
      ),
      201,
    );
    expect((await restrictTo(id, {}, "colleague")).status).toBe("forbidden");
    for (const who of ["owner", "friend", "outsider"] as const) {
      expect((await restrictTo(id, {}, who)).status).toBe("not_found");
    }
    await restrict(id, { accounts: ["colleague"] }, "member");
    await ok(append(id, "colleague"));
    await refused(append(id, "guest"));
    await refused(append(id, "member"));
    await restrict(id, { accounts: ["member"] }, "member");
    await ok(append(id, "member"));
  });
});

/** A transaction of the account that has run the statements and waits. */
async function holding(who: Name, statements: string, role?: "postgres") {
  const session = psqlConnection(role);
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
  return async (last = "") => {
    const closed = new Promise((done) => session.on("close", done));
    session.stdin!.end(`${last}\nCOMMIT;\n`);
    await closed;
    expect(out).not.toContain("ERROR");
  };
}
/** Until somebody waits for a lock that another transaction holds. */
const somebodyWaits = async (sessions = 1) => {
  const waiting = await waitFor(
    async () =>
      Number(
        sql(
          "SELECT count(*) FROM pg_stat_activity WHERE usename = 'buketz_app' AND wait_event_type = 'Lock'",
        ),
      ),
    (found) => found >= sessions,
    30_000,
    50,
  );
  expect(waiting).toBeGreaterThanOrEqual(sessions);
};

describe("restricting and writing at the same time", () => {
  /** The page itself, or one that gets its restriction from two levels above. */
  const pages = async (title: string) => {
    const top = (await create(title)).id;
    const middle = (await create("Mitte", "x", { parentId: top })).id;
    const low = (await create("Unten", "x", { parentId: middle })).id;
    return [
      { top, page: top, subpages: false },
      { top, page: low, subpages: true },
    ];
  };

  it("lets a change end that has begun, and nothing after it", async () => {
    for (const { top, page, subpages } of await pages("Erst schreiben")) {
      const revision = revisionOf(page);
      const commit = await holding(
        "colleague",
        `UPDATE page_head SET revision = revision + 1 WHERE page_id = '${page}';
INSERT INTO page_change (page_id, workspace_id, revision, yjs_update, blocks, created_by)
  VALUES ('${page}', '${ws.own}', ${revision + 1}, '\\x0000', '{}', app.acting_account());`,
      );
      const restricting = restrict(top, { accounts: ["member"], subpages });
      await somebodyWaits();
      expect(protectionOf(top)).toBe(subpages ? "restricted" : "none");
      await commit();
      await restricting;
      await refused(append(page, "colleague"));
      expect(revisionOf(page)).toBe(revision + 1);
    }
  });

  it("refuses a change that comes while the list is being changed", async () => {
    for (const { top, page, subpages } of await pages("Erst sperren")) {
      const list = `'{${ids.member}}', '{}'`;
      await restrict(top, { accounts: ["member", "colleague"], subpages });
      const revision = revisionOf(page);
      const commit = await holding(
        "friend",
        `SELECT app.restrict_page('${top}', ${subpages}, ${list});`,
      );
      const writing = append(page, "colleague");
      await somebodyWaits();
      await commit();
      await refused(writing);
      expect(revisionOf(page)).toBe(revision);
      await ok(append(page));
    }
  });

  it("puts no page below one that is being restricted", async () => {
    const { id } = await create("Wird geschlossen");
    const { id: other } = await create("Will hinein");
    const commit = await holding(
      "friend",
      `SELECT app.restrict_page('${id}', true, '{${ids.member}}', '{}');`,
    );
    const direct = async () => {
      const session = psqlConnection();
      let out = "";
      session.stdout!.on("data", (chunk) => (out += chunk));
      const closed = new Promise((done) => session.on("close", done));
      session.stdin!.end(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.colleague}', true);
INSERT INTO page (id, workspace_id, place_id, parent_id, position, title, created_by)
  SELECT gen_random_uuid(), workspace_id, place_id, id, 9, 'x', app.acting_account() FROM page WHERE id = '${id}';
COMMIT;\n`);
      await closed;
      return out;
    };
    const answers = [put(other, id, "colleague"), direct()] as const;
    await somebodyWaits();
    await commit();
    await refused(answers[0]);
    expect(await answers[1]).toContain("the page is restricted");
    expect(sql(`SELECT count(*) FROM app.page WHERE parent_id = '${id}'`)).toBe(
      "0",
    );
  });

  it("waits for whoever ends a group on the list, or is waited for", async () => {
    for (const statement of [
      (id: string) =>
        `SELECT app.restrict_page('${id}', false, '{${ids.member}}', '{}');`,
      (id: string) => `SELECT app.unrestrict_page('${id}');`,
    ]) {
      // A role elsewhere ends first, which is recorded, and a share is enough to be named here.
      const group = addGroup("Geht gerade", ["member"]);
      admin(`INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  VALUES ('${team.project}', '${ws.own}', 'project', '${group}', ${role("project_editor")});`);
      const { id } = await create("Liste in Arbeit");
      await sharePageWithGroup(actor("friend"), id, group, {
        roleId: roleId("project_editor"),
        subpages: false,
      });
      await restrict(id, { groups: [group] });
      const commit = await holding("friend", statement(id));
      const ending = deleteGroup(actor("owner"), ws.own, group, 1);
      await somebodyWaits();
      // As every change is recorded at the end.
      await commit(
        `SELECT app.record_change('${ws.own}', '${team.teamspace}', 'page', '${id}', 'upsert', 1) \\g /dev/null`,
      );
      expect((await ending).status).toBe("deleted");
      expect(listOf(id)).not.toContain(group);
    }
  });

  it.each([true, false])(
    "is deleted for good while a group ends that it is shared with, on the list: %s",
    async (listed) => {
      const group = addGroup("Geht auch", ["member"]);
      admin(`INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  VALUES ('${team.project}', '${ws.own}', 'project', '${group}', ${role("project_editor")});`);
      const { id } = await create("Ohne Unterseite");
      await sharePageWithGroup(actor("friend"), id, group, {
        roleId: roleId("project_editor"),
        subpages: false,
      });
      if (listed) await restrict(id, { accounts: ["member"], groups: [group] });
      await ok(remove(id));
      admin(
        `UPDATE app.page SET deleted_at = now() - interval '90 days' WHERE id = '${id}';`,
      );
      // The end of the group has recorded that a role is gone, and comes to the lists only then.
      const commit = await holding(
        "owner",
        `SELECT app.lock_group('${group}') \\g /dev/null
DELETE FROM place_group WHERE group_id = '${group}';
SELECT 1 FROM account_group WHERE id = '${group}' FOR UPDATE;`,
      );
      const purging = purgeTrashedPages();
      await somebodyWaits();
      await commit(`DELETE FROM account_group WHERE id = '${group}';`);
      await purging;
      expect(sql(`SELECT count(*) FROM app.page WHERE id = '${id}'`)).toBe("0");
    },
  );

  it.each(["page_editor", "page_share", "page_share, page_editor"])(
    "is deleted for good while an account is deleted that is in %s",
    async (named) => {
      const lists = named.split(", ");
      const account = randomUUID();
      const { id } = await create("Mit Konto");
      await restrict(id);
      const editor = `INSERT INTO app.page_editor (page_id, workspace_id, user_id) VALUES ('${id}', '${ws.own}', '${account}');`;
      const shared = `INSERT INTO app.page_share (id, page_id, workspace_id, place_id, user_id, role_id)
  VALUES (gen_random_uuid(), '${id}', '${ws.own}', '${team.teamspace}', '${account}', ${role("project_editor")});`;
      admin(`INSERT INTO app.auth_user (id, name, email, email_verified)
  VALUES ('${account}', 'Geht', '${account}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${account}', ${role("member")});
${lists.map((list) => (list === "page_editor" ? editor : shared)).join("\n")}`);
      try {
        await ok(remove(id));
        admin(
          `UPDATE app.page SET deleted_at = now() - interval '90 days' WHERE id = '${id}';`,
        );
        // Stops both at the list that a page takes along first.
        const commit = await holding(
          "owner",
          `SELECT 1 FROM app.${lists[0]} WHERE page_id = '${id}' AND user_id = '${account}' FOR UPDATE;`,
          "postgres",
        );
        const purging = purgeTrashedPages();
        await somebodyWaits();
        const deleting = holding(
          "instance",
          `SELECT app.delete_account('${account}');`,
        );
        await somebodyWaits(2);
        await commit();
        await purging;
        await (
          await deleting
        )();
        expect(sql(`SELECT count(*) FROM app.page WHERE id = '${id}'`)).toBe(
          "0",
        );
        expect(
          sql(
            `SELECT deleted_at IS NOT NULL FROM app.auth_user WHERE id = '${account}'`,
          ),
        ).toBe("t");
      } finally {
        admin(`DELETE FROM app.auth_user WHERE id = '${account}';`);
      }
    },
  );

  it("takes no group along that ends meanwhile", async () => {
    const end = (group: string) =>
      holding("owner", `DELETE FROM account_group WHERE id = '${group}';`);
    const tree = async () => {
      const group = addGroup("Endet", ["member"], "project_editor");
      const top = await restricted("Verlassen", {
        accounts: ["member"],
        groups: [group],
        subpages: true,
      });
      const child = (await create("Kind", "x", { parentId: top })).id;
      return { group, top, child };
    };
    const ways = {
      moved: ({ child }: Record<string, string>) => put(child!, null),
      restored: ({ child }: Record<string, string>) => restore(child!),
    };
    for (const [way, send] of Object.entries(ways)) {
      const found = await tree();
      if (way === "restored") {
        await ok(remove(found.child));
        await ok(remove(found.top));
      }
      const commit = await end(found.group);
      const answer = send(found);
      await somebodyWaits();
      await commit();
      await ok(answer);
      expect([protectionOf(found.child), listOf(found.child)], way).toEqual([
        "restricted+",
        ids.member,
      ]);
    }
    // The worker too, when it deletes for good what is above.
    const { group, top, child } = await tree();
    await ok(remove(child));
    await ok(remove(top));
    admin(
      `UPDATE app.page SET deleted_at = now() - interval '90 days' WHERE id = '${top}';`,
    );
    const commit = await end(group);
    const purging = purgeTrashedPages();
    await somebodyWaits();
    await commit();
    await purging;
    expect(sql(`SELECT count(*) FROM app.page WHERE id = '${top}'`)).toBe("0");
    expect(listOf(child)).toBe(ids.member);
  });

  it("ends in no deadlock with whoever ends a group or moves the page", async () => {
    for (let round = 0; round < 3; round++) {
      const group = addGroup(`Runde ${round}`, ["member"], "project_editor");
      const top = await restricted("Gedränge", {
        accounts: ["member", "friend"],
        groups: [group],
        subpages: true,
      });
      const child = (await create("Kind", "x", { parentId: top })).id;
      const end = async () =>
        admin(`DELETE FROM app.account_group WHERE id = '${group}';`);
      const results = await Promise.all([
        end(),
        move(child, "friend").then(({ status }) => status),
        restrictTo(top, { accounts: ["member", "friend"], subpages: true }),
        ...Array.from({ length: 3 }, () =>
          append(child).then(({ status }) => status),
        ),
      ]);
      expect(results[1]).toBe(200);
      expect(results[2]).toMatchObject({ status: "changed" });
      for (const status of results.slice(3)) {
        expect(status).toBeOneOf([200, 409]);
      }
      expect(protectionOf(child)).toBe("restricted+");
      await refused(append(child, "colleague"));
    }
  });
});

describe("whoever has the page open", () => {
  const session = (who: Name) =>
    sql(
      `SELECT id FROM app.auth_session WHERE user_id = '${ids[who]}' AND expires_at > now() LIMIT 1`,
    );
  const signIn = () =>
    admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${(Object.keys(ids) as Name[]).map((n) => `('${randomUUID()}', now() + interval '1 hour', '${randomBytes(24).toString("hex")}', now(), '${ids[n]}')`).join(",")};`);

  it("writes or reads as the list says for this person", async () => {
    signIn();
    const top = (await create("Baum")).id;
    const id = (await create("Offen", "x", { parentId: top })).id;
    await share(id, "guest");
    const people = [
      "member",
      "colleague",
      "friend",
      "admin",
      "guest",
      "outsider",
    ] as const;
    const live = async () =>
      (
        await checkLiveConnections(
          people.map((n) => ({
            accountId: ids[n],
            sessionId: session(n),
            pageId: id,
          })),
        )
      ).map(({ canView, canEdit, protection }) =>
        canView ? `${canEdit ? "edit" : "view"} ${protection}` : "-",
      );
    const open = "edit none";
    const closed = "view restricted";
    const all = [open, open, open, "view none", open, "-"];
    expect(await live()).toEqual(all);
    await restrict(id);
    const one = ["edit restricted", closed, closed, closed, closed, "-"];
    expect(await live()).toEqual(one);
    await unrestrictPage(actor("friend"), id);
    await restrict(top, { accounts: ["member"], subpages: true });
    expect(await live()).toEqual(one);
    // Nobody writes on a locked page, and only the others hear of the list.
    await ok(protect(id, "locked"));
    expect((await live()).slice(0, 2)).toEqual(["view locked", closed]);
    await ok(protect(id, "none"));
    await unrestrictPage(actor("friend"), top);
    expect(await live()).toEqual(all);
  });

  it("is asked about again after everything that may change that", async () => {
    const top = (await create("Gemeldet")).id;
    const { id } = await create("Drunter", "x", { parentId: top });
    const group = addGroup("Hörer", ["colleague"], "project_editor");
    const told = (who: Name | null, statement: string) => {
      const out = who
        ? acting(who, `LISTEN buketz_access;\n${statement}\nCOMMIT;\nBEGIN;`)
        : admin(`LISTEN buketz_access;\n${statement}\nSELECT 1;`);
      return out.includes('Asynchronous notification "buketz_access"');
    };
    const set = (list: string, groups = "") =>
      `SELECT app.restrict_page('${top}', true, '{${list}}', '{${groups}}');`;
    expect(told("friend", set(ids.member))).toBe(true);
    // The list alone, and then a group on it.
    expect(told("friend", set(`${ids.member},${ids.friend}`))).toBe(true);
    expect(told("friend", set(ids.member, group))).toBe(true);
    expect(told(null, join(group, "guest"))).toBe(true);
    expect(told(null, leave(group, "guest"))).toBe(true);
    expect(
      told("member", `UPDATE page SET parent_id = NULL WHERE id = '${id}';`),
    ).toBe(true);
    expect(told("friend", `SELECT app.unrestrict_page('${top}');`)).toBe(true);
    expect(
      told(null, `DELETE FROM app.account_group WHERE id = '${group}';`),
    ).toBe(true);
  });
});

describe("in a session", () => {
  const sessions = {} as Record<Name, string>;
  let signature: (value: string) => string;
  const clients: TestClient[] = [];
  let told: Record<string, string[]>;
  beforeAll(() => {
    const secret = compose([
      "exec",
      "-T",
      "app",
      "printenv",
      "BETTER_AUTH_SECRET",
    ]).trim();
    signature = (value) =>
      createHmac("sha256", secret).update(value).digest("base64");
    const names = Object.keys(ids) as Name[];
    for (const n of names) sessions[n] = randomBytes(24).toString("hex");
    admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};`);
  });
  beforeEach(() => {
    told = {};
  });
  afterEach(() => {
    for (const client of clients.splice(0)) client.destroy();
  });
  const headersOf = (who: Name) => ({
    Origin: new URL(baseUrl).origin,
    Cookie: `qatlas-one.session_token=${encodeURIComponent(`${sessions[who]}.${signature(sessions[who])}`)}`,
  });
  const inSession = (who: Name, method: string, path: string, body?: object) =>
    fetch(new URL(`/api/v1${path}`, baseUrl), {
      method,
      headers: {
        ...headersOf(who),
        "Idempotency-Key": randomUUID(),
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
  function open(page: string, who: Name) {
    const client = openClient(baseUrl, page, headersOf(who));
    clients.push(client);
    const mine = (told[who] = [] as string[]);
    client.provider.on("stateless", ({ payload }: { payload: string }) => {
      const message = JSON.parse(payload) as CollabMessage;
      if (message.type === "protection") mine.push(message.protection);
    });
    return client;
  }
  async function until(what: string, done: () => boolean) {
    const met = await waitFor(async () => done(), Boolean, 30_000, 25);
    expect(met, what).toBe(true);
  }
  const textIn = ({ provider }: TestClient) =>
    provider.document
      .getXmlFragment(FRAGMENT)
      .toString()
      .replace(/<[^>]*>/g, "");
  const writes = ({ provider }: TestClient) =>
    provider.authorizedScope === "read-write";

  it("the API restricts a page and ends that", async () => {
    const { id } = await create("API");
    const editors = { accounts: [ids.member], subpages: true };
    const send = (who: Name, body: object = editors) =>
      inSession(who, "PUT", `/pages/${id}/editors`, body);
    await refused(send("member"), 403, "forbidden");
    await refused(send("outsider"), 404, "not_found");
    const [unknown, hidden] = [
      await refused(
        send("friend", { accounts: [randomUUID()] }),
        400,
        "invalid_request",
      ),
      await refused(
        send("friend", { accounts: [ids.outsider] }),
        400,
        "invalid_request",
      ),
    ];
    expect(hidden).toEqual(unknown);
    expect(await ok<Page>(send("friend"))).toMatchObject({
      protection: "restricted",
    });
    expect([protectionOf(id), listOf(id)]).toEqual(["restricted+", ids.member]);
    await refused(
      inSession("member", "DELETE", `/pages/${id}/editors`),
      403,
      "forbidden",
    );
    expect(
      await ok<Page>(inSession("friend", "DELETE", `/pages/${id}/editors`)),
    ).toMatchObject({ protection: "none" });
  });

  it("an open page follows the list at once, each person by itself", async () => {
    const top = (await create("Verzeichnis")).id;
    const { id } = await create("Geöffnet", "Start", { parentId: top });
    await share(id, "guest");
    const [member, colleague, guest] = [
      open(id, "member"),
      open(id, "colleague"),
      open(id, "guest"),
    ];
    const all = [member, colleague, guest];
    await until("all have it open", () => all.every((it) => it.isSaved()));
    colleague.text.insert(0, "a");
    await until("the change is there", () => textIn(member) === "aStart");
    const revision = revisionOf(id);

    await restrict(id);
    await until(
      "the others only read",
      () => !writes(colleague) && !writes(guest),
    );
    await until("the member writes", () => writes(member));
    await until("all know why", () =>
      Object.values(told).every((it) => it.at(-1) === "restricted"),
    );
    colleague.text.insert(0, "x");
    guest.text.insert(0, "y");
    await new Promise((done) => setTimeout(done, 1_000));
    expect(colleague.isSaved()).toBe(false);
    expect(guest.isSaved()).toBe(false);
    expect(textIn(member)).toBe("aStart");
    expect(revisionOf(id)).toBe(revision);
    member.text.insert(0, "b");
    await until("the member's change is stored", () => member.isSaved());
    expect(textIn(member)).toBe("baStart");

    // The list, then only the switch of the page above, then the tree.
    await restrict(id, { accounts: ["member", "guest"] });
    await until("the guest writes again", () => writes(guest));
    expect(writes(colleague)).toBe(false);
    await unrestrictPage(actor("friend"), id);
    await until("the colleague too", () => writes(colleague));
    await restrict(top, { accounts: ["colleague"], subpages: true });
    await until("the member reads", () => !writes(member) && !writes(guest));
    expect(writes(colleague)).toBe(true);
    await restrict(top, { accounts: ["colleague"] });
    await until("the member writes once more", () => writes(member));

    const group = addGroup("Runde", ["guest"], "project_editor");
    await restrict(id, { groups: [group] });
    await until("only the group writes", () => !writes(member));
    admin(join(group, "member"));
    await until("who joins it writes", () => writes(member));
    admin(leave(group, "member"));
    await until("who leaves it reads", () => !writes(member));
    expect(all.flatMap(({ closed }) => closed)).toEqual([]);
  });
});
