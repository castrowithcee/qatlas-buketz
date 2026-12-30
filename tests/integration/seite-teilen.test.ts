import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { addGroupMember, removeGroupMember } from "@/lib/groups";
import type { Mail } from "@/lib/mail";
import {
  changeShare,
  endShare,
  findShareCandidate,
  invitePerson,
  listPageShares,
  listSharedWithMe,
  listShareGroupCandidates,
  sharePageWithAccount,
  sharePageWithGroup,
  type PageShare,
} from "@/lib/shares";
import { selectEndingShares } from "@/lib/shares/ending";
import { listMembers } from "@/lib/workspaces/members";
import {
  acting,
  actor,
  admin,
  as,
  call,
  ids,
  newPage,
  ok,
  role,
  roleId,
  setUp,
  sql,
  status,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, psqlSession } from "./stack";

// Shares of single pages: who may manage them, what they open and how they end. The operations run
// against the runtime role through psql-db.ts, pages are made and moved over the API. Friend and
// guest are in no place, member and colleague edit in the places of the team, the admin only reads
// there, and the owner of the workspace manages them.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: (headers: Headers) => ({
    user: { id: headers.get("x-account") },
  }),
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
const VIEW = "project_viewer";
const EDIT = "project_editor";
const roles = {} as Record<string, string>;
let area = "";
/** In that area. */
let project = "";

const create = (title: string, parentId?: string, place?: string) =>
  ok(
    call(
      place ? "member" : "colleague",
      "POST",
      `/${place ?? `teamspaces/${team.teamspace}`}/pages`,
      { ...newPage(title, "Ein Satz."), parentId },
    ),
    201,
  );
const versionOf = (page: string) =>
  Number(sql(`SELECT version FROM app.page WHERE id = '${page}'`));

async function share(
  page: Doc,
  who: Name,
  { key = VIEW, subpages = false, by = "owner" as Name } = {},
): Promise<PageShare> {
  const result = await sharePageWithAccount(actor(by), page.id, ids[who], {
    roleId: roles[key]!,
    subpages,
  });
  if (result.status !== "shared") throw new Error(result.status);
  return result.share;
}

/** The pages of `pages` that the actor reaches through shares, by their titles. */
function reached(
  who: Name,
  pages: Doc[],
  perm = "view",
  token?: string,
): string[] {
  const out = acting(
    who,
    `${token ? `SELECT set_config('buketz.acting_token', '${token}', true) \\g /dev/null` : ""}
SELECT 'page ' || s FROM app.shared_pages('project.${perm}') s;`,
  );
  expect(out).not.toContain("ERROR");
  return pages
    .filter(({ id }) => out.includes(`page ${id}`))
    .map(({ title }) => title as string);
}

const ON =
  "SELECT set_config('buketz.shared_pages', 'on', true) \\g /dev/null\n";
const TABLES = [
  "page",
  "page_head",
  "page_state",
  "page_change",
  "page_content",
  "page_version",
  "page_version_actor",
  "page_reference",
  "page_file_usage",
  "page_share",
  "watch",
];
/** The tables that show the account a row of the page. The worker writes page_content at any time. */
const shownIn = (who: Name, page: string, mode = "") =>
  acting(
    who,
    `${mode}SELECT DISTINCT 'shows ' || t FROM (
  ${TABLES.map((t) => `SELECT '${t}' AS t FROM app.${t} WHERE ${t === "page" ? "id" : "page_id"} = '${page}'`).join(" UNION ALL ")}) x;`,
  )
    .split("\n")
    .filter((line) => line !== "" && line !== "shows page_content")
    .sort();

/** What the service for open pages is told by the statement. */
const told = (statement: string) => {
  const out = psqlSession(
    "postgres",
    `LISTEN buketz_access;\n${statement}\nSELECT 1;`,
  );
  expect(out).not.toMatch(/ERROR|FATAL/);
  return out;
};

const group = (...members: Name[]) => {
  const id = randomUUID();
  admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'Gruppe ${id}');
${members.map((n) => `INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${id}', '${ws.own}', '${ids[n]}');`).join("\n")}`);
  return id;
};
const sharesOf = (page: string) =>
  sql(`SELECT count(*) FROM app.page_share WHERE page_id = '${page}'`);
const move = (page: string, target: object) =>
  ok(
    call("colleague", "PUT", `/pages/${page}/place`, {
      version: versionOf(page),
      ...target,
    }),
  );

beforeAll(async () => {
  setUp();
  for (const key of [VIEW, "project_commenter", EDIT, "project_manager"]) {
    roles[key] = roleId(key);
  }
  area = (
    await ok(call("member", "PUT", `/workspaces/${ws.own}/personal-area`))
  ).id;
  project = (
    await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        name: "Eigenes",
        personal: true,
      }),
      201,
    )
  ).id;
});
afterAll(() => {
  admin(`DELETE FROM app.invitation WHERE email LIKE '%-teilen-${run}@qatlas-one.test';
DELETE FROM app.workspace_member WHERE user_id IN (SELECT id FROM app.auth_user WHERE email LIKE '%-teilen-${run}@qatlas-one.test');
DELETE FROM app.auth_user WHERE email LIKE '%-teilen-${run}@qatlas-one.test';`);
  tearDown();
});

describe("managing the shares of a page", () => {
  it("shares, lists, changes and ends one", async () => {
    const page = await create("Angebot");
    const below = await create("Anhang", page.id);
    const given = await share(page, "friend", { subpages: true });
    expect(given).toMatchObject({
      version: 1,
      page: { id: page.id, title: "Angebot" },
      holder: { kind: "account", id: ids.friend, external: false },
      role: { id: roles[VIEW] },
      subpages: true,
    });
    await share(below, "guest", { key: "project_commenter" });

    const listed = await listPageShares(actor("owner"), below.id);
    if (listed.status !== "ok") throw new Error(listed.status);
    // The own ones first, then what comes from above.
    expect(listed.shares.map((s) => [s.page.id, s.holder])).toEqual([
      [below.id, expect.objectContaining({ id: ids.guest, external: true })],
      [page.id, expect.objectContaining({ id: ids.friend })],
    ]);
    expect(listed.roles.map(({ id }) => id)).toEqual([
      roles[VIEW],
      roles.project_commenter,
      roles[EDIT],
    ]);
    expect(listed).toMatchObject({ takesGroups: true, canInvite: true });

    expect(
      await changeShare(actor("owner"), given.id, {
        version: 1,
        roleId: roles[EDIT],
        subpages: false,
      }),
    ).toMatchObject({
      status: "changed",
      share: { version: 2, role: { id: roles[EDIT] }, subpages: false },
    });
    expect(reached("friend", [page, below], "edit")).toEqual(["Angebot"]);
    expect(await endShare(actor("owner"), given.id, 1)).toEqual({
      status: "version_conflict",
      currentVersion: 2,
    });
    expect(await endShare(actor("owner"), given.id, 2)).toEqual({
      status: "ended",
    });
    expect(reached("friend", [page, below])).toEqual([]);
    expect(await endShare(actor("owner"), given.id, 2)).toEqual({
      status: "not_found",
    });
  });

  it("is refused to everybody who does not manage the place", async () => {
    const page = await create("Fremd");
    const given = await share(page, "friend", { key: EDIT });
    const input = { roleId: roles[VIEW]!, subpages: false };
    const refusals: [Actor, string][] = [
      // Two members who edit there and one who reads.
      [actor("member"), "forbidden"],
      [actor("colleague"), "forbidden"],
      [actor("admin"), "forbidden"],
      // To those with a share the page is not there either.
      [actor("friend"), "not_found"],
      [actor("guest"), "not_found"],
      [actor("outsider"), "not_found"],
      [actor("instance"), "not_found"],
      [
        {
          accountId: ids.owner,
          tokenId: sql(
            `SELECT id FROM app.api_token WHERE user_id = '${ids.owner}'`,
          ),
        },
        "forbidden",
      ],
    ];
    for (const [who, expected] of refusals) {
      const refused = { status: expected };
      expect(
        await sharePageWithAccount(who, page.id, ids.guest, input),
      ).toEqual(refused);
      expect(
        await sharePageWithGroup(who, page.id, randomUUID(), input),
      ).toEqual(refused);
      expect(await listPageShares(who, page.id)).toEqual(refused);
      expect(
        await findShareCandidate(
          who,
          page.id,
          `wer-teilen-${run}@qatlas-one.test`,
        ),
      ).toEqual(refused);
      expect(await listShareGroupCandidates(who, page.id)).toBeNull();
      expect(
        await changeShare(who, given.id, { version: 1, subpages: true }),
      ).toEqual({ status: "not_found" });
      expect(await endShare(who, given.id, 1)).toEqual({
        status: "not_found",
      });
      if (!who.tokenId) {
        const headers = new Headers({ "x-account": who.accountId });
        expect(
          await invitePerson(headers, page.id, {
            ...input,
            email: `niemand-teilen-${run}@qatlas-one.test`,
          }),
        ).toEqual(refused);
      }
    }
    // The database refuses it as well.
    const insert = (by: Name) =>
      `INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id, created_by) VALUES (gen_random_uuid(), '${page.id}', '${team.teamspace}', '${ws.own}', '${ids.guest}', '${roles[VIEW]}', '${ids[by]}');`;
    for (const n of ["colleague", "friend", "outsider"] as const) {
      expect(acting(n, insert(n))).toContain("row-level security");
    }
    expect(
      acting(
        "owner",
        `SELECT set_config('buketz.acting_token', '${refusals.at(-1)![0].tokenId}', true) \\g /dev/null
${insert("owner")}`,
      ),
    ).toContain("a token shares nothing");
    expect(sharesOf(page.id)).toBe("1");
  });

  it("takes only members, visible groups and roles that do not manage", async () => {
    const page = await create("Auswahl");
    const by = actor("owner");
    const input = { roleId: roles[VIEW]!, subpages: false };
    await share(page, "friend");
    const attempt = (who: string, roleId = input.roleId) =>
      sharePageWithAccount(by, page.id, who, { roleId, subpages: false });
    expect(await attempt(ids.friend)).toEqual({ status: "already_shared" });
    expect(await attempt(ids.owner)).toEqual({ status: "own_account" });
    expect(await attempt(ids.outsider)).toEqual({
      status: "not_workspace_member",
    });
    for (const wrong of [
      roles.project_manager!,
      roleId("member"),
      randomUUID(),
      "x",
    ]) {
      expect(await attempt(ids.guest, wrong)).toEqual({
        status: "invalid_role",
      });
    }
    expect(await sharePageWithGroup(by, page.id, randomUUID(), input)).toEqual({
      status: "unknown_group",
    });
    const address = (n: Name) =>
      sql(`SELECT email FROM app.auth_user WHERE id = '${ids[n]}'`);
    const find = (n: Name) => findShareCandidate(by, page.id, address(n));
    expect(await find("friend")).toEqual({ status: "already_shared" });
    expect(await find("outsider")).toEqual({ status: "not_workspace_member" });
    expect(await find("guest")).toMatchObject({
      status: "ok",
      candidate: { accountId: ids.guest, external: true, seesPlace: false },
    });
    expect(await find("admin")).toMatchObject({
      candidate: { external: false, seesPlace: true },
    });
  });
});

describe("what a share opens", () => {
  it("is nothing on any way that was not made for it", async () => {
    const page = await create("Geheim");
    await share(page, "friend", { key: EDIT, subpages: true });
    admin(
      `INSERT INTO app.watch (account_id, page_id, state) VALUES ('${ids.friend}', '${page.id}', 'watching');`,
    );
    for (const n of ["friend", "guest", "outsider", "instance"] as const) {
      expect(shownIn(n, page.id), n).toEqual([]);
      for (const path of [
        `/pages/${page.id}`,
        `/pages/${page.id}/content`,
        `/pages/${page.id}/versions`,
        `/pages/${team.page}`,
        `/teamspaces/${team.teamspace}`,
        `/teamspaces/${team.teamspace}/pages`,
      ]) {
        expect(await status(call(n, "GET", path)), `${n} ${path}`).toBe(404);
      }
    }
    // With the setting only the page, without its history and what else hangs on it.
    expect(shownIn("friend", page.id, ON)).toEqual([
      "shows page",
      "shows page_change",
      "shows page_head",
      "shows page_state",
    ]);
    for (const n of ["guest", "outsider", "instance"] as const) {
      expect(shownIn(n, page.id, ON), n).toEqual([]);
    }
    expect(
      acting(
        "friend",
        `${ON}SELECT (SELECT count(*) FROM app.place), (SELECT count(*) FROM app.teamspace), (SELECT count(*) FROM app.page), (SELECT count(*) FROM app.page_share);`,
      ),
    ).toMatch(/^0\|0\|\d+\|0$/);
  });

  it("follows the tree, and never leads above or beside", async () => {
    const above = await create("Oben");
    const page = await create("Mitte", above.id);
    const beside = await create("Daneben", above.id);
    const below = await create("Unten", page.id);
    const deep = await create("Tief", below.id);
    const all = [above, page, beside, below, deep];
    const given = await share(page, "friend");
    expect(reached("friend", all)).toEqual(["Mitte"]);
    await changeShare(actor("owner"), given.id, { version: 1, subpages: true });
    expect(reached("friend", all)).toEqual(["Mitte", "Unten", "Tief"]);
    // One that comes later belongs to it, one that is taken out does not any more.
    const later = await create("Später", below.id);
    expect(reached("friend", [later])).toEqual(["Später"]);
    expect(
      told(
        `UPDATE app.page SET parent_id = NULL, position = 1000 WHERE id = '${below.id}';`,
      ),
    ).toContain(ws.own);
    expect(reached("friend", [...all, later])).toEqual(["Mitte"]);
    // Several shares add up, page by page.
    await share(below, "friend", { key: EDIT });
    expect(reached("friend", all, "edit")).toEqual(["Unten"]);
    for (const perm of ["history", "manage"]) {
      expect(reached("friend", all, perm), perm).toEqual([]);
    }
  });

  it("lets editors change title and content alone, and readers nothing", async () => {
    const page = await create("Schreiben");
    const other = await create("Ziel");
    await share(page, "friend", { key: EDIT });
    await share(page, "guest", { key: "project_commenter" });
    const retitle = `UPDATE app.page SET title = 'Neu', version = version + 1 WHERE id = '${page.id}' RETURNING title;`;
    const entry = (n: Name) =>
      `INSERT INTO app.page_version (page_id, workspace_id, number, title, created_by) SELECT id, workspace_id, app.next_page_version(id), 'Neu', '${ids[n]}' FROM app.page WHERE id = '${page.id}';`;
    const change = (n: Name) =>
      `INSERT INTO app.page_change (page_id, workspace_id, revision, yjs_update, blocks, created_by) VALUES ('${page.id}', '${ws.own}', 99, '\\x0000', '{}', '${ids[n]}');`;
    const save = `SELECT 'saved' FROM app.save_page_version('${page.id}', NULL, NULL, 'requested', 'Stand');`;

    expect(
      acting(
        "friend",
        `${ON}${entry("friend")}\n${retitle}\n${change("friend")}\n${save}`,
      ),
    ).toBe("Neu\nsaved");
    for (const [column, value] of [
      ["parent_id", `'${other.id}'`],
      ["place_id", `'${team.project}'`],
      ["position", "5000"],
      ["deleted_at", "now()"],
      ["type_id", "gen_random_uuid()"],
      ["protection", "'locked'"],
    ]) {
      expect(
        acting(
          "friend",
          `${ON}UPDATE app.page SET ${column} = ${value} WHERE id = '${page.id}';`,
        ),
        column,
      ).toContain("a share changes nothing but title and content");
    }
    expect(acting("friend", `${ON}${change("member")}`)).toContain(
      "row-level security",
    );
    // Without the setting there is no page to change.
    expect(acting("friend", retitle)).toBe("");
    expect(acting("friend", change("friend"))).toContain("row-level security");
    expect(acting("friend", save)).toContain("the page cannot be edited");

    expect(acting("guest", `${ON}${retitle}`)).toBe("");
    expect(acting("guest", `${ON}${entry("guest")}`)).toContain(
      "row-level security",
    );
    expect(acting("guest", `${ON}${change("guest")}`)).toContain(
      "row-level security",
    );
    expect(acting("guest", `${ON}${save}`)).toContain(
      "the page cannot be edited",
    );
  });

  it("depends on the token", async () => {
    const page = await create("Für Agenten");
    await share(page, "friend", { key: EDIT });
    const token = (columns = "", values = "") => {
      const id = randomUUID();
      admin(
        `INSERT INTO app.api_token (id, user_id, name, token_hash, prefix${columns}) VALUES ('${id}', '${ids.friend}', 'teilen', '${id}', 'x'${values});`,
      );
      return id;
    };
    const scope = ", workspace_ids, project_ids";
    const reads = (id: string, perm = "view") =>
      reached("friend", [page], perm, id).length === 1;
    const free = token();
    expect([reads(free), reads(free, "edit")]).toEqual([true, true]);
    const here = token(scope, `, ARRAY['${ws.own}']::uuid[], '{}'`);
    expect(reads(here)).toBe(true);
    const readOnly = token(", read_only", ", true");
    expect([reads(readOnly), reads(readOnly, "edit")]).toEqual([true, false]);
    for (const [name, id] of Object.entries({
      place: token(scope, `, '{}', ARRAY['${team.teamspace}']::uuid[]`),
      elsewhere: token(scope, `, ARRAY['${ws.other}']::uuid[], '{}'`),
      personal: token(", excludes_personal", ", true"),
      revoked: token(", revoked_at", ", now()"),
      unknown: randomUUID(),
    })) {
      expect(reads(id), name).toBe(false);
    }
  });

  it("is only read where the place is archived", async () => {
    const page = await create("Abgelegt");
    await share(page, "friend", { key: EDIT });
    const archive = (value: string) =>
      `UPDATE app.teamspace SET archived_at = ${value} WHERE id = '${team.teamspace}';`;
    try {
      expect(told(archive("now()"))).toContain(ws.own);
      expect(reached("friend", [page])).toEqual(["Abgelegt"]);
      expect(reached("friend", [page], "edit")).toEqual([]);
      expect(reached("friend", [page], "comment")).toEqual([]);
    } finally {
      admin(archive("NULL"));
    }
    expect(reached("friend", [page], "edit")).toEqual(["Abgelegt"]);
  });
});

describe("a group", () => {
  it("shares with its members as long as they are in it", async () => {
    const page = await create("Für alle");
    const id = group("friend", "guest");
    expect(
      (await listShareGroupCandidates(actor("owner"), page.id))!.find(
        (it) => it.id === id,
      ),
    ).toMatchObject({ memberCount: 2, externalCount: 1 });
    expect(
      await sharePageWithGroup(actor("owner"), page.id, id, {
        roleId: roles[VIEW]!,
        subpages: false,
      }),
    ).toMatchObject({
      status: "shared",
      share: { holder: { kind: "group", id, memberCount: 2 } },
    });
    expect(
      (await listShareGroupCandidates(actor("owner"), page.id))!.map(
        (it) => it.id,
      ),
    ).not.toContain(id);
    expect(reached("friend", [page])).toEqual(["Für alle"]);
    expect(reached("guest", [page])).toEqual(["Für alle"]);
    expect(reached("outsider", [page])).toEqual([]);
    expect(
      told(
        `DELETE FROM app.account_group_member WHERE group_id = '${id}' AND user_id = '${ids.guest}';`,
      ),
    ).toContain(ids.guest);
    expect(reached("guest", [page])).toEqual([]);
    expect(reached("friend", [page])).toEqual(["Für alle"]);
    expect(told(`DELETE FROM app.account_group WHERE id = '${id}';`)).toContain(
      ws.own,
    );
    expect(reached("friend", [page])).toEqual([]);
    expect(sharesOf(page.id)).toBe("0");
  });
});

describe("filling a group that pages are shared with", () => {
  it("takes the management of their places", async () => {
    const people = [ids.admin, ids.owner].map((id) => `'${id}'`).join(",");
    admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${people});
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${people});`);
    // The admin manages the groups and is in none of these places.
    const [place, beside] = [{ id: randomUUID() }, { id: randomUUID() }];
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${place.id}', '${ws.own}', 'Geheim'), ('${beside.id}', '${ws.own}', 'Daneben');`);
    const newIn = ({ id }: { id: string }, title: string) =>
      ok(
        call("owner", "POST", `/projects/${id}/pages`, newPage(title, "Satz.")),
        201,
      );
    const page = await newIn(place, "Vertraulich");
    const other = await newIn(beside, "Auch vertraulich");
    const id = group("friend");
    const add = (by: Name, n: Name) =>
      addGroupMember(actor(by), ws.own, id, ids[n]);
    const shareWithGroup = async ({ id: shared }: Doc) =>
      expect(
        await sharePageWithGroup(actor("owner"), shared, id, {
          roleId: roles[VIEW]!,
          subpages: false,
        }),
      ).toMatchObject({ status: "shared" });
    const refuses = async () => {
      for (const n of ["admin", "guest"] as const) {
        // Exactly this: nothing about the page, its place or how many there are.
        expect(await add("admin", n)).toEqual({
          status: "group_not_assignable",
        });
        const direct = acting(
          "admin",
          `INSERT INTO app.account_group_member (group_id, workspace_id, user_id)
  VALUES ('${id}', '${ws.own}', '${ids[n]}');`,
        );
        expect(direct).toContain("row-level security");
        expect(direct).not.toContain(place.id);
        expect(direct).not.toContain(page.id);
        expect(reached(n, [page, other])).toEqual([]);
      }
    };

    // As long as nothing is shared with it.
    expect(await add("admin", "colleague")).toEqual({ status: "added" });
    await shareWithGroup(page);
    await refuses();

    // Both may come back.
    await ok(
      call("owner", "DELETE", `/pages/${page.id}`, undefined, {
        "If-Match": String(versionOf(page.id)),
      }),
    );
    await refuses();
    await ok(
      call("owner", "POST", `/pages/${page.id}/restore`, {
        version: versionOf(page.id),
      }),
    );
    admin(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${place.id}', '${ws.own}', 'project');`,
    );
    await refuses();
    admin(`DELETE FROM app.trashed_place WHERE place_id = '${place.id}';`);

    // Reading and editing there is not enough, managing is, and that for every page of the group.
    const become = (key: string, at = place.id) =>
      admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${at}', '${ws.own}', 'project', '${ids.admin}', ${role(key)})
  ON CONFLICT (place_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id;`);
    become(EDIT);
    expect(await add("admin", "guest")).toEqual({
      status: "group_not_assignable",
    });
    become("project_manager");
    expect(await add("admin", "guest")).toEqual({ status: "added" });
    expect(reached("guest", [page])).toEqual(["Vertraulich"]);
    await shareWithGroup(other);
    expect(await add("admin", "member")).toEqual({
      status: "group_not_assignable",
    });
    expect(await add("owner", "member")).toEqual({ status: "added" });

    // Whoever is in it stays, and may be taken out.
    expect(reached("friend", [page, other])).toEqual([
      "Vertraulich",
      "Auch vertraulich",
    ]);
    expect(
      await removeGroupMember(actor("admin"), ws.own, id, ids.member),
    ).toEqual({ status: "removed" });
    // The colleague would still have both pages below.
    admin(`DELETE FROM app.account_group WHERE id = '${id}';`);
  });
});

describe("a share ends", () => {
  it("with a move to another place, which says so before", async () => {
    const root = await create("Stamm");
    const page = await create("Zieht um", root.id);
    const below = await create("Zieht mit", page.id);
    await share(root, "guest", { subpages: true });
    await share(page, "friend");
    await share(below, "guest");
    type Preview = { endingShares: { total: number; shares: Doc[] } };
    // The colleague edits in both places and manages none, and this is a token.
    const preview = await ok<Preview>(
      call(
        "colleague",
        "GET",
        `/pages/${page.id}/place/preview?projectId=${team.project}`,
      ),
    );
    expect(preview.endingShares).toEqual({ total: 3, shares: [] });
    const ending = (n: Name) =>
      withActingAccount(actor(n), (client) =>
        selectEndingShares(client, [page.id], [page.id, below.id]),
      );
    const shown = await ending("owner");
    expect(shown.total).toBe(3);
    expect(new Set(shown.shares.map((s) => s.page.title))).toEqual(
      new Set(["Stamm", "Zieht um", "Zieht mit"]),
    );
    expect(await ending("colleague")).toEqual({ total: 3, shares: [] });
    for (const n of ["friend", "guest", "outsider"] as const) {
      expect(await ending(n), n).toEqual({ total: 0, shares: [] });
    }

    await move(page.id, { projectId: team.project });
    expect(reached("friend", [root, page, below])).toEqual([]);
    expect(reached("guest", [root, page, below])).toEqual(["Stamm"]);
    // Going back brings none of them back.
    await move(page.id, { teamspaceId: team.teamspace });
    expect(reached("friend", [root, page, below])).toEqual([]);
    expect([sharesOf(page.id), sharesOf(below.id)]).toEqual(["0", "0"]);
  });

  it("not with a move within the place", async () => {
    const page = await create("Bleibt");
    const parent = await create("Neue Mutter");
    await share(page, "friend");
    await ok(
      call("colleague", "PUT", `/pages/${page.id}/position`, {
        version: versionOf(page.id),
        parentId: parent.id,
      }),
    );
    expect(reached("friend", [page, parent])).toEqual(["Bleibt"]);
  });

  it("only for a while in the trash, but for good when restored elsewhere", async () => {
    const page = await create("Papier");
    await share(page, "friend");
    const trash = () =>
      ok(
        call("colleague", "DELETE", `/pages/${page.id}`, undefined, {
          "If-Match": String(versionOf(page.id)),
        }),
      );
    const restore = (target: object = {}) =>
      ok(
        call("colleague", "POST", `/pages/${page.id}/restore`, {
          version: versionOf(page.id),
          ...target,
        }),
      );
    await trash();
    expect(reached("friend", [page])).toEqual([]);
    expect(shownIn("friend", page.id, ON)).toEqual([]);
    expect(await listPageShares(actor("owner"), page.id)).toEqual({
      status: "not_found",
    });
    await restore();
    expect(reached("friend", [page])).toEqual(["Papier"]);
    await trash();
    const preview = await ok<{ endingShares: object }>(
      call(
        "colleague",
        "GET",
        `/pages/${page.id}/restore/preview?projectId=${team.project}`,
      ),
    );
    expect(preview.endingShares).toEqual({ total: 1, shares: [] });
    await restore({ projectId: team.project });
    expect(reached("friend", [page])).toEqual([]);
    expect(sharesOf(page.id)).toBe("0");
  });

  it("with the membership in the workspace, also when the account returns", async () => {
    const page = await create("Austritt");
    await share(page, "guest");
    expect(
      told(
        `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.guest}';`,
      ),
    ).toContain(ids.guest);
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids.guest}', ${role("guest")});`,
    );
    expect(reached("guest", [page])).toEqual([]);
    expect(sharesOf(page.id)).toBe("0");
  });

  it("with a notice to the open page, as does a weaker role", async () => {
    const page = await create("Offen");
    const { id } = await share(page, "friend", { key: EDIT });
    expect(
      told(
        `UPDATE app.page_share SET role_id = '${roles[VIEW]}' WHERE id = '${id}';`,
      ),
    ).toContain(ids.friend);
    expect(told(`DELETE FROM app.page_share WHERE id = '${id}';`)).toContain(
      ids.friend,
    );
  });
});

describe.each([
  ["a personal area", () => `personal-areas/${area}`, () => area],
  ["a project in one", () => `projects/${project}`, () => project],
])("a page of %s", (_, path, place) => {
  const inArea = (title: string) => create(title, undefined, path());

  it("is shared by its owner alone, with people alone, and nobody else learns of it", async () => {
    const page = await inArea("Privat");
    const given = await share(page, "friend", { key: EDIT, by: "member" });
    expect(reached("friend", [page], "edit")).toEqual(["Privat"]);
    const id = group("friend");
    const input = { roleId: roles[VIEW]!, subpages: false };
    expect(
      await sharePageWithGroup(actor("member"), page.id, id, input),
    ).toEqual({ status: "takes_no_groups" });
    expect(await listShareGroupCandidates(actor("member"), page.id)).toEqual(
      [],
    );
    expect(
      psqlSession(
        "postgres",
        `INSERT INTO app.page_share (id, page_id, place_id, workspace_id, group_id, role_id) VALUES (gen_random_uuid(), '${page.id}', '${place()}', '${ws.own}', '${id}', '${roles[VIEW]}');`,
      ),
    ).toContain("a personal area is not shared with groups");
    expect(await listPageShares(actor("member"), page.id)).toMatchObject({
      status: "ok",
      takesGroups: false,
      canInvite: false,
    });
    for (const n of ["owner", "admin", "instance", "colleague"] as const) {
      expect(await listPageShares(actor(n), page.id), n).toEqual({
        status: "not_found",
      });
      expect(await endShare(actor(n), given.id, 1), n).toEqual({
        status: "not_found",
      });
      expect(shownIn(n, page.id, ON), n).toEqual([]);
      expect(
        acting(
          n,
          `SELECT count(*) FROM app.page_share WHERE id = '${given.id}';`,
        ),
        n,
      ).toBe("0");
    }
    expect(
      sql(
        `SELECT count(*) FROM app.change WHERE workspace_id = '${ws.own}' AND account_id = '${ids.friend}' AND project_id IS NOT NULL`,
      ),
    ).toBe("0");
  });

  it("is only read while its owner may not use the area", async () => {
    const page = await inArea("Nur lesen");
    await share(page, "friend", { key: EDIT, by: "member" });
    const become = (key: string) =>
      `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.member}';`;
    try {
      expect(told(become("guest"))).toContain(ids.friend);
      expect(reached("friend", [page])).toEqual(["Nur lesen"]);
      expect(reached("friend", [page], "edit")).toEqual([]);
    } finally {
      admin(become("member"));
    }
    expect(reached("friend", [page], "edit")).toEqual(["Nur lesen"]);
  });

  it("ends its shares when it goes to the team", async () => {
    const page = await inArea("Ans Team");
    await share(page, "friend", { by: "member" });
    await ok(
      call("member", "PUT", `/pages/${page.id}/place`, {
        version: versionOf(page.id),
        teamspaceId: team.teamspace,
      }),
    );
    expect(reached("friend", [page])).toEqual([]);
  });
});

describe("the pages shared with me", () => {
  it("are listed without their place, and not those found there anyway", async () => {
    const parent = await create("Zuoberst");
    const pages = [
      await create("Alpha", parent.id),
      await create("beta"),
      await create("Gamma"),
    ];
    await create("Unter Alpha", pages[0]!.id);
    admin(
      `DELETE FROM app.page_share WHERE user_id IN ('${ids.guest}', '${ids.admin}');`,
    );
    await share(pages[0]!, "guest", { subpages: true });
    await share(pages[1]!, "guest", { key: EDIT });
    await share(pages[2]!, "guest");
    // The admin reads in the place already.
    await share(pages[2]!, "admin", { key: EDIT });
    const list = (
      n: Name,
      limit = 10,
      after: { title: string; id: string } | null = null,
    ) => listSharedWithMe(actor(n), ws.own, { limit, after });
    expect(await list("guest")).toEqual({
      items: [
        { id: pages[0]!.id, title: "Alpha", canEdit: false },
        { id: pages[1]!.id, title: "beta", canEdit: true },
        { id: pages[2]!.id, title: "Gamma", canEdit: false },
      ],
      next: null,
    });
    const first = (await list("guest", 2))!;
    expect(first.next).toEqual({ title: "beta", id: pages[1]!.id });
    expect((await list("guest", 2, first.next))!.items).toEqual([
      { id: pages[2]!.id, title: "Gamma", canEdit: false },
    ]);
    for (const n of ["admin", "owner", "colleague"] as const) {
      expect(await list(n), n).toEqual({ items: [], next: null });
    }
    for (const n of ["outsider", "instance"] as const) {
      expect(await list(n), n).toBeNull();
    }
  });
});

describe("an invitation by address", () => {
  const address = (name: string) => `${name}-teilen-${run}@qatlas-one.test`;
  const mails: Mail[] = [];
  const deliver = async (mail: Mail) => void mails.push(mail);
  const invite = (
    by: Name,
    page: Doc,
    email: string,
    { key = VIEW, subpages = false } = {},
  ) =>
    invitePerson(
      as(by),
      page.id,
      { email, roleId: roles[key]!, subpages },
      deliver,
    );
  const open = (email: string) =>
    sql(
      `SELECT count(*) FROM app.invitation WHERE email = '${email}' AND accepted_at IS NULL`,
    );

  it("leads to a guest with the shares that waited for it", async () => {
    const email = address("neu");
    const [page, second, moved] = [
      await create("Willkommen"),
      await create("Auch"),
      await create("Umgezogen"),
    ];
    const invited = await invite("owner", page, email, { key: EDIT });
    expect(invited).toMatchObject({
      status: "invited",
      mailed: true,
      share: { holder: { kind: "invitation", email, expired: false } },
    });
    expect(mails).toHaveLength(1);
    // Neither the mail nor the administration of the workspace names the page.
    expect(mails[0]!.text).not.toContain("Willkommen");
    const members = JSON.stringify(await listMembers(as("admin"), ws.own));
    expect(members).toContain(email);
    expect(members).not.toMatch(
      new RegExp(`Willkommen|${page.id}|${team.teamspace}`),
    );

    // The same invitation serves every page.
    expect(await invite("owner", page, email)).toEqual({
      status: "already_shared",
    });
    for (const other of [second, moved]) {
      expect(await invite("owner", other, email)).toMatchObject({
        status: "invited",
        mailed: false,
      });
    }
    expect(mails).toHaveLength(1);
    await move(moved.id, { projectId: team.project });
    expect(sharesOf(moved.id)).toBe("0");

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
    expect(accepted.ok, await accepted.text()).toBe(true);
    const account = sql(
      `SELECT id FROM app.auth_user WHERE email = '${email}'`,
    );
    expect(
      sql(
        `SELECT r.key FROM app.workspace_member m JOIN app.role r ON r.id = m.role_id WHERE m.user_id = '${account}'`,
      ),
    ).toBe("guest");
    expect(
      (await listSharedWithMe({ accountId: account }, ws.own, {
        limit: 10,
        after: null,
      }))!.items.map(({ title, canEdit }) => [title, canEdit]),
    ).toEqual([
      ["Auch", false],
      ["Willkommen", true],
    ]);
  });

  it("is withdrawn with its last share, unless the workspace has issued it", async () => {
    const page = await create("Zurückgezogen");
    const second = await create("Noch eine");
    const email = address("doch-nicht");
    const [a, b] = [
      await invite("owner", page, email),
      await invite("owner", second, email),
    ];
    if (a.status !== "invited" || b.status !== "invited") throw new Error();
    expect(await endShare(actor("owner"), a.share.id, 1)).toEqual({
      status: "ended",
    });
    expect(open(email)).toBe("1");
    expect(await endShare(actor("owner"), b.share.id, 1)).toEqual({
      status: "ended",
    });
    expect(open(email)).toBe("0");

    const issued = address("sowieso");
    admin(`INSERT INTO app.invitation (email, token_hash, expires_at, workspace_id, role_id)
  VALUES ('${issued}', '${randomUUID()}', now() + interval '1 day', '${ws.own}', ${role("member")});`);
    const c = await invite("owner", page, issued);
    if (c.status !== "invited") throw new Error(c.status);
    await endShare(actor("owner"), c.share.id, 1);
    expect(open(issued)).toBe("1");
  });

  it("shares at once with a member, and brings nobody without the right for it", async () => {
    const page = await create("Bekannt");
    const email = sql(
      `SELECT email FROM app.auth_user WHERE id = '${ids.friend}'`,
    );
    expect(await invite("owner", page, email)).toMatchObject({
      status: "shared",
      share: { holder: { id: ids.friend } },
    });
    // The member manages its own area, but no members.
    const own = await create("Eigene", undefined, `personal-areas/${area}`);
    expect(await invite("member", own, address("fremd"))).toEqual({
      status: "may_not_invite",
    });
    expect(open(address("fremd"))).toBe("0");
    expect(await invite("member", own, "keine Adresse")).toEqual({
      status: "invalid_email",
    });
  });
});
