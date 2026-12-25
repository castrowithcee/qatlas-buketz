import { randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  movePagesToPlace,
  previewPageMove,
  previewPagesMove,
  previewPageRestoration,
  publicReturnOf,
} from "@/lib/pages";
import { deletePlace, restorePlace } from "@/lib/places/trash";
import {
  allowPublicShares,
  changePublicShare,
  endPublicShare,
  getPublication,
  getPublicSettings,
  previewPublication,
  publicThrough,
  publish,
  readPublicMarks,
  type PublicShare,
  type PublicTarget,
} from "@/lib/shares";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  setUp,
  sql,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, psqlSession } from "./stack";

// Public shares: who may manage them, how they end and what the owners of a workspace decide. The
// operations run against the runtime role through psql-db.ts, pages are made and moved over the API.
// Member and colleague edit in the places of the team, the admin only reads there, and the owner of
// the workspace manages them. What a link shows and what it does not is in oeffentlich-lesewege.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const owner = actor("owner");
const other = { teamspace: randomUUID(), project: randomUUID() };
const refusedActors: [Actor, string][] = [];

const create = (title: string, parentId?: string, place = "") =>
  ok(
    call(
      place ? "member" : "colleague",
      "POST",
      `/${place || `teamspaces/${team.teamspace}`}/pages`,
      { ...newPage(title, "Ein Satz."), parentId },
    ),
    201,
  );
const versionOf = (page: string) =>
  Number(sql(`SELECT version FROM app.page WHERE id = '${page}'`));
const pageOf = ({ id }: { id: string }): PublicTarget => ({ kind: "page", id });
const space = (id = other.teamspace): PublicTarget => ({
  kind: "teamspace",
  id,
});
async function open(target: PublicTarget): Promise<PublicShare> {
  const result = await publish(owner, target);
  if (result.status !== "published") throw new Error(result.status);
  return result.share;
}
/** From an address of its own, so that no other test has used up its requests. */
const visit = (path: string) =>
  fetch(new URL(path, baseUrl), {
    headers: { "X-Forwarded-For": `10.77.${randomInt(256)}.${randomInt(256)}` },
    redirect: "manual",
  });
const statusOf = async (path: string) => (await visit(path)).status;
const sharesIn = (condition: string) =>
  Number(sql(`SELECT count(*) FROM app.public_share WHERE ${condition}`));
/** Neither read nor there any more. */
async function expectEnded({ id, path }: PublicShare): Promise<void> {
  expect(sharesIn(`id = '${id}'`)).toBe(0);
  expect(await statusOf(path)).toBe(404);
}
const remove = (page: string) =>
  ok(
    call("colleague", "DELETE", `/pages/${page}`, undefined, {
      "If-Match": String(versionOf(page)),
    }),
  );
const restore = (page: string, target: object = {}) =>
  ok(
    call("colleague", "POST", `/pages/${page}/restore`, {
      version: versionOf(page),
      ...target,
    }),
  );
const setting = () =>
  Number(
    sql(
      `SELECT version FROM app.workspace_setting WHERE workspace_id = '${ws.own}'`,
    ),
  );

beforeAll(() => {
  setUp();
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true), ('s', 'b', '${ids.admin}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN ('${ids.owner}', '${ids.admin}');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${other.teamspace}', '${ws.own}', 'Hilfe');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${other.project}', '${ws.own}', 'Leeres Projekt');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${other.teamspace}', '${ws.own}', 'teamspace', m.user_id, m.role_id FROM app.place_member m WHERE m.place_id = '${team.teamspace}';`);
  refusedActors.push(
    // Two members who edit there and one who reads.
    [actor("member"), "forbidden"],
    [actor("colleague"), "forbidden"],
    [actor("admin"), "forbidden"],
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
  );
});
afterAll(tearDown);

describe("managing what is public", () => {
  it("says before what everybody will read, and publishes, changes and ends it", async () => {
    const page = await create("Hilfe");
    const below = await create("Bruch", page.id);
    await create("Danach", below.id);
    const target = pageOf(page);
    expect(await previewPublication(owner, target)).toEqual({
      status: "ok",
      pages: 3,
      files: 0,
    });
    expect(await getPublication(owner, target)).toEqual({
      status: "ok",
      share: null,
      inherited: null,
      refused: null,
    });
    const share = await open(target);
    expect(share).toEqual({
      id: expect.any(String),
      version: 1,
      target: { kind: "page", id: page.id, title: "Hilfe" },
      // 192 bits, which nobody guesses.
      path: expect.stringMatching(/^\/s\/[\w-]{32}$/),
      searchable: false,
    });
    expect(await statusOf(share.path)).toBe(200);
    expect(await publish(owner, target)).toEqual({ status: "already_public" });
    // The page below is public through the one above, and may have a link of its own.
    const own = await open(pageOf(below));
    expect(await getPublication(owner, pageOf(below))).toMatchObject({
      share: { id: own.id },
      inherited: { id: share.id },
    });

    expect(
      await changePublicShare(owner, share.id, {
        version: 1,
        searchable: true,
      }),
    ).toEqual({
      status: "changed",
      share: { ...share, version: 2, searchable: true },
    });
    expect(await endPublicShare(owner, share.id, 1)).toEqual({
      status: "version_conflict",
      currentVersion: 2,
    });
    expect(await endPublicShare(owner, share.id, 2)).toEqual({
      status: "ended",
    });
    await expectEnded(share);
    expect(await statusOf(own.path)).toBe(200);
    // Another share has another link, and the former one stays dead.
    const again = await open(target);
    expect(again.path).not.toBe(share.path);
    expect(again.searchable).toBe(false);
    expect(await statusOf(share.path)).toBe(404);
    expect(await endPublicShare(owner, share.id, 2)).toEqual({
      status: "not_found",
    });
  });

  it("is refused to everybody who does not manage the place, and to every token", async () => {
    const page = await create("Nicht für alle");
    const share = await open(pageOf(page));
    const count = sharesIn("true");
    for (const [who, status] of refusedActors) {
      for (const target of [pageOf(page), space(team.teamspace)]) {
        const label = `${JSON.stringify(who)} ${target.kind}`;
        const refused = { status };
        expect(await publish(who, target), label).toEqual(refused);
        expect(await previewPublication(who, target), label).toEqual(refused);
        expect(await getPublication(who, target), label).toEqual(refused);
      }
      expect(
        await changePublicShare(who, share.id, {
          version: 1,
          searchable: true,
        }),
      ).toEqual({ status: "not_found" });
      expect(await endPublicShare(who, share.id, 1)).toEqual({
        status: "not_found",
      });
    }
    expect(sharesIn("true")).toBe(count);

    // The database refuses it as well.
    const insert = (by: Name) =>
      `INSERT INTO app.public_share (id, workspace_id, place_id, page_id, token, created_by) VALUES (gen_random_uuid(), '${ws.own}', '${team.teamspace}', '${team.page}', repeat('x', 32), '${ids[by]}');`;
    for (const n of ["member", "colleague", "friend", "outsider"] as const) {
      expect(acting(n, insert(n)), n).toContain("row-level security");
      expect(
        acting(
          n,
          `SELECT count(*) FROM app.public_share;
SELECT count(*) FROM app.count_publication('${team.teamspace}', NULL);
WITH d AS (DELETE FROM app.public_share RETURNING 1) SELECT count(*) FROM d;
WITH u AS (UPDATE app.public_share SET searchable = true RETURNING 1) SELECT count(*) FROM u;`,
        ),
        n,
      ).toBe("0\n0\n0\n0");
    }
    const asToken = `SELECT set_config('buketz.acting_token', '${refusedActors.at(-1)![0].tokenId}', true) \\g /dev/null\n`;
    expect(acting("owner", asToken + insert("owner"))).toContain(
      "a token publishes nothing",
    );
    expect(
      acting("owner", `${asToken}SELECT count(*) FROM app.public_share;`),
    ).toBe("0");
    // Nor may anybody change what a link opens, or the link.
    for (const column of ["token", "page_id", "place_id"]) {
      expect(
        acting("owner", `UPDATE app.public_share SET ${column} = ${column};`),
      ).toContain("permission denied");
    }
  });

  it("takes pages and whole teamspaces, no other place and nothing personal", async () => {
    const area = (
      await ok(call("member", "PUT", `/workspaces/${ws.own}/personal-area`))
    ).id;
    const own = await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        name: "Eigenes",
        personal: true,
      }),
      201,
    );
    for (const place of [`personal-areas/${area}`, `projects/${own.id}`]) {
      const target = pageOf(await create("Privat", undefined, place));
      const refused = { status: "personal_area" };
      expect(await publish(actor("member"), target), place).toEqual(refused);
      expect(await previewPublication(actor("member"), target)).toEqual(
        refused,
      );
      expect(await getPublication(actor("member"), target)).toMatchObject({
        refused: "personal_area",
      });
      // Its place is hidden from the owner of the workspace.
      expect(await publish(owner, target)).toEqual({ status: "not_found" });
    }
    const insert = (place: string, page: string) =>
      psqlSession(
        "postgres",
        `INSERT INTO app.public_share (id, workspace_id, place_id, page_id, token) VALUES (gen_random_uuid(), '${ws.own}', '${place}', ${page}, repeat('x', 32));`,
      );
    for (const place of [area, own.id]) {
      const page = sql(`SELECT id FROM app.page WHERE place_id = '${place}'`);
      expect(insert(place, `'${page}'`)).toContain(
        "nothing in a personal area is published",
      );
    }
    for (const place of [other.project, team.base]) {
      expect(insert(place, "NULL")).toContain("foreign key");
      expect(await publish(owner, space(place))).toEqual({
        status: "not_found",
      });
    }
    // A page of one place is none of another.
    expect(insert(other.teamspace, `'${team.page}'`)).toContain(
      "no page of the place",
    );
    // One in a project of the team is published like any other.
    const inProject = await ok(
      call(
        "member",
        "POST",
        `/projects/${team.project}/pages`,
        newPage("Aus dem Projekt"),
      ),
      201,
    );
    expect(await statusOf((await open(pageOf(inProject))).path)).toBe(200);
  });
});

describe("the end of a public share", () => {
  it("comes with the trash, also for the pages below, and stays", async () => {
    const page = await create("Oben");
    const below = await create("Unten", page.id);
    const deep = await create("Tief", below.id);
    const shares = [await open(pageOf(page)), await open(pageOf(deep))];
    // Only a part goes: the share above stays without it.
    await remove(below.id);
    await expectEnded(shares[1]!);
    expect(await statusOf(shares[0]!.path)).toBe(200);
    for (const gone of [below, deep]) {
      expect(await statusOf(`${shares[0]!.path}/${gone.id}`)).toBe(404);
    }
    await restore(below.id);
    // Back below the public page, it is part of it again.
    expect(await statusOf(`${shares[0]!.path}/${deep.id}`)).toBe(200);
    await expectEnded(shares[1]!);
    await remove(page.id);
    await restore(page.id);
    await expectEnded(shares[0]!);
    expect(sharesIn(`page_id IN ('${page.id}', '${deep.id}')`)).toBe(0);
  });

  it("comes with another place, also for a page that goes along or is restored there", async () => {
    const page = await create("Zieht um");
    const below = await create("Zieht mit", page.id);
    const shares = [await open(pageOf(page)), await open(pageOf(below))];
    await ok(
      call("colleague", "PUT", `/pages/${page.id}/place`, {
        version: versionOf(page.id),
        teamspaceId: other.teamspace,
      }),
    );
    for (const share of shares) await expectEnded(share);

    const back = await open(pageOf(page));
    await remove(page.id);
    await restore(page.id, { teamspaceId: team.teamspace });
    await expectEnded(back);
  });

  it("does not come with a move within the place, which only changes what is below", async () => {
    const top = await create("Bleibt");
    const inside = await create("Geht heraus", top.id);
    const outside = await create("Kommt hinein");
    const share = await open(pageOf(top));
    const own = await open(pageOf(inside));
    const put = (page: Doc, parentId: string | null) =>
      ok(
        call("colleague", "PUT", `/pages/${page.id}/position`, {
          version: versionOf(page.id),
          parentId,
        }),
      );
    await put(inside, null);
    await put(outside, top.id);
    expect(await statusOf(`${share.path}/${inside.id}`)).toBe(404);
    expect(await statusOf(`${share.path}/${outside.id}`)).toBe(200);
    expect(await statusOf(own.path)).toBe(200);
  });

  it("comes with the trash of its place and stays, archiving changes nothing", async () => {
    const page = await create("Im Teamspace");
    await ok(
      call("colleague", "PUT", `/pages/${page.id}/place`, {
        version: versionOf(page.id),
        teamspaceId: other.teamspace,
      }),
    );
    const shares = [await open(space()), await open(pageOf(page))];
    const readable = async () =>
      Promise.all(shares.map(({ path }) => statusOf(path)));
    const version = () =>
      Number(
        sql(
          `SELECT version FROM app.teamspace WHERE id = '${other.teamspace}'`,
        ),
      );
    const archive = (at: string) =>
      admin(
        `UPDATE app.teamspace SET archived_at = ${at} WHERE id = '${other.teamspace}';`,
      );
    archive("now()");
    expect(await readable()).toEqual([200, 200]);
    archive("NULL");

    expect(
      await deletePlace("teamspace", owner, other.teamspace, version()),
    ).toMatchObject({ status: "deleted" });
    for (const share of shares) await expectEnded(share);
    expect(await publish(owner, space())).toEqual({ status: "not_found" });
    // One that got past every check does not come back with the place either.
    const at = `place_id = '${other.teamspace}'`;
    admin(`SET session_replication_role = replica;
INSERT INTO app.public_share (id, workspace_id, place_id, token) VALUES (gen_random_uuid(), '${ws.own}', '${other.teamspace}', repeat('v', 32));`);
    expect(sharesIn(at)).toBe(1);
    expect(
      await restorePlace("teamspace", owner, other.teamspace, version()),
    ).toMatchObject({ status: "restored" });
    for (const share of shares) await expectEnded(share);
    expect(sharesIn(at)).toBe(0);
  });

  it("comes with the workspace", () => {
    const workspace = randomUUID();
    const teamspace = randomUUID();
    admin(`INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Kurz');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${workspace}', 'Kurz');
INSERT INTO app.public_share (id, workspace_id, place_id, token) VALUES (gen_random_uuid(), '${workspace}', '${teamspace}', repeat('k', 32));
DELETE FROM app.workspace WHERE id = '${workspace}';`);
    expect(sharesIn(`workspace_id = '${workspace}'`)).toBe(0);
  });
});

describe("what the owners of a workspace decide", () => {
  const allow = (
    allowed: boolean,
    {
      who = owner,
      confirmed = null as number | null,
      version = setting(),
    } = {},
  ) => allowPublicShares(who, ws.own, { allowed, version, confirmed });

  it("lets every link rest while public shares are off", async () => {
    const page = await create("Ruht");
    const share = await open(pageOf(page));
    const marks = () => readPublicMarks(actor("member"), ws.own);
    expect((await marks()).pages).toContain(page.id);
    expect(await allow(false)).toEqual({ status: "changed" });
    try {
      expect(await statusOf(share.path)).toBe(404);
      expect(await marks()).toEqual({ teamspaces: [], pages: [] });
      const target = pageOf(await create("Zu spät"));
      expect(await publish(owner, target)).toEqual({ status: "switched_off" });
      expect(await previewPublication(owner, target)).toEqual({
        status: "switched_off",
      });
      expect(
        psqlSession(
          "postgres",
          `INSERT INTO app.public_share (id, workspace_id, place_id, page_id, token) VALUES (gen_random_uuid(), '${ws.own}', '${team.teamspace}', '${target.id}', repeat('x', 32));`,
        ),
      ).toContain("allows no public shares");
      // It is still there to be ended.
      expect(await getPublication(owner, pageOf(page))).toMatchObject({
        share: { id: share.id },
        refused: "switched_off",
      });

      const shares = sharesIn(`workspace_id = '${ws.own}'`);
      const asks = { status: "confirmation_required", shares };
      expect(await allow(true)).toEqual(asks);
      expect(await allow(true, { confirmed: shares + 1 })).toEqual(asks);
      expect(await statusOf(share.path)).toBe(404);
      expect(await allow(true, { confirmed: shares, version: 0 })).toEqual({
        status: "version_conflict",
        currentVersion: setting(),
      });
    } finally {
      const shares = sharesIn(`workspace_id = '${ws.own}'`);
      expect(await allow(true, { confirmed: shares })).toEqual({
        status: "changed",
      });
    }
    expect(await statusOf(share.path)).toBe(200);
  });

  it("lists everything that is public, to be ended there", async () => {
    const page = await create("Übersicht");
    const share = await open(pageOf(page));
    const whole = await open(space());
    const settings = await getPublicSettings(owner, ws.own);
    if (settings.status !== "ok") throw new Error(settings.status);
    expect(settings).toMatchObject({ allowed: true, version: setting() });
    expect(settings.shares).toHaveLength(
      sharesIn(`workspace_id = '${ws.own}'`),
    );
    const createdOn = expect.stringMatching(/^\d{4}-\d\d-\d\d$/);
    expect(settings.shares).toContainEqual({
      ...share,
      place: { kind: "teamspace", id: team.teamspace, name: "Handbuch" },
      createdOn,
      bases: 0,
      domain: null,
    });
    expect(settings.shares).toContainEqual({
      ...whole,
      place: { kind: "teamspace", id: other.teamspace, name: "Hilfe" },
      createdOn,
      bases: 0,
      domain: null,
    });
    expect(settings.shares.map(({ place }) => place.name)).toContain("Projekt");
    for (const { id, version } of [share, whole]) {
      expect(await endPublicShare(owner, id, version)).toEqual({
        status: "ended",
      });
    }
  });

  it("is for owners in person alone, with a second factor", async () => {
    const before = setting();
    for (const [who, status] of refusedActors) {
      // To those who are in the workspace it is no secret that it has settings.
      const member =
        who !== refusedActors[5]![0] && who !== refusedActors[6]![0];
      const refused = { status: member ? "forbidden" : "not_found" };
      expect(await getPublicSettings(who, ws.own), status).toEqual(refused);
      expect(await allow(false, { who }), status).toEqual(refused);
    }
    admin(
      `UPDATE app.auth_user SET two_factor_enabled = false WHERE id = '${ids.owner}';`,
    );
    try {
      const refused = { status: "totp_required" };
      expect(await getPublicSettings(owner, ws.own)).toEqual(refused);
      expect(await allow(false)).toEqual(refused);
      expect(
        acting(
          "owner",
          `SELECT app.change_public_shares('${ws.own}', false, ${before}, NULL);`,
        ),
      ).toContain("only an owner");
    } finally {
      admin(
        `UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';`,
      );
    }
    for (const n of ["admin", "member", "outsider"] as const) {
      expect(
        acting(
          n,
          `SELECT app.change_public_shares('${ws.own}', false, ${before}, NULL);`,
        ),
        n,
      ).toContain("only an owner");
      expect(
        acting(n, "UPDATE app.workspace_setting SET public_shares = false;"),
        n,
      ).toContain("permission denied");
    }
    expect(setting()).toBe(before);
  });
});

describe("what readers of a place are told", () => {
  it("is which pages are public and why, never the link", async () => {
    const page = await create("Mit Kugel");
    const below = await create("Darunter", page.id);
    const beside = await create("Daneben");
    const share = await open(pageOf(page));
    const whole = await open(space());
    for (const n of ["member", "admin", "owner"] as const) {
      const marks = await readPublicMarks(actor(n), ws.own);
      expect(marks.teamspaces, n).toEqual([other.teamspace]);
      expect(marks.pages, n).toContain(page.id);
      expect(JSON.stringify(marks)).not.toContain(share.path.slice(3));
      const through = (id: string, ancestorIds: string[], placeId: string) =>
        publicThrough(marks, { id, ancestorIds, placeId });
      expect(through(page.id, [], team.teamspace)).toMatchObject({
        kind: "page",
      });
      expect(through(below.id, [page.id], team.teamspace)).toEqual({
        kind: "above",
        pageId: page.id,
      });
      expect(through(beside.id, [], team.teamspace)).toBeNull();
      expect(through(randomUUID(), [], other.teamspace)).toEqual({
        kind: "teamspace",
      });
    }
    // Two who see no place, one of another workspace and the instance admin.
    for (const n of ["friend", "guest", "outsider", "instance"] as const) {
      expect(await readPublicMarks(actor(n), ws.own), n).toEqual({
        teamspaces: [],
        pages: [],
      });
    }
    await endPublicShare(owner, whole.id, whole.version);
  });
});

describe("the preview of a move", () => {
  const member = actor("member");
  const project = { kind: "project" as const, id: team.project };
  const none = { ending: 0, hidden: false, opened: false };
  const moving = async (
    page: string,
    place: { kind: "teamspace" | "project"; id: string },
    parentId?: string,
    who = member,
  ) => {
    const result = await previewPageMove(who, page, place, parentId);
    return result.status === "ok" ? result.publicChange : result.status;
  };

  it("tells an editor who may not manage what changes for links, never one", async () => {
    const top = await create("Offen");
    const below = await create("Darin", top.id);
    const open_ = await ok(
      call("member", "POST", `/projects/${team.project}/pages`, {
        ...newPage("Ziel", "Ein Satz."),
      }),
      201,
    );
    expect(await moving(below.id, project)).toEqual(none);
    const share = await open(pageOf(top));
    const at = await open(pageOf(open_));
    // Out from below a shared page, its link stays.
    expect(await moving(below.id, project)).toEqual({
      ...none,
      hidden: true,
    });
    // The shared page takes its link with it, which ends.
    expect(await moving(top.id, project)).toEqual({ ...none, ending: 1 });
    const into = await moving(below.id, project, open_.id);
    expect(into).toEqual({ ...none, hidden: true, opened: true });
    for (const n of ["friend", "outsider"] as const) {
      expect(await moving(below.id, project, open_.id, actor(n)), n).toBe(
        "not_found",
      );
    }
    // Into a teamspace that is public as a whole.
    const whole = await open(space());
    expect(
      await moving(below.id, { kind: "teamspace", id: other.teamspace }),
    ).toEqual({ ...none, hidden: true, opened: true });
    await endPublicShare(owner, share.id, share.version);
    await endPublicShare(owner, at.id, at.version);
    await endPublicShare(owner, whole.id, whole.version);
  });

  it("tells the same for several pages that go together", async () => {
    const [first, second] = [await create("Erste"), await create("Zweite")];
    const shares = [await open(pageOf(first)), await open(pageOf(second))];
    const whole = await open(space());
    const pages = [first, second].map(({ id }) => ({
      id,
      version: versionOf(id),
    }));
    const target = { kind: "teamspace" as const, id: other.teamspace };
    expect(await previewPagesMove(member, pages, target)).toMatchObject({
      publicChange: { ending: 2, hidden: false, opened: true },
    });
    expect(await movePagesToPlace(member, pages, target)).toMatchObject({
      status: "moved",
    });
    for (const share of shares) await expectEnded(share);
    expect(await statusOf(`${whole.path}/${first.id}`)).toBe(200);
    await endPublicShare(owner, whole.id, whole.version);
  });

  it("tells before a restoration that everybody will read the page", async () => {
    const top = await create("Wieder offen");
    const below = await create("Zurück", top.id);
    const share = await open(pageOf(top));
    await remove(below.id);
    const back = { kind: "teamspace" as const, id: team.teamspace };
    expect(await publicReturnOf(member, below.id)).toBe(team.teamspace);
    expect(await publicReturnOf(actor("outsider"), below.id)).toBeNull();
    expect(await previewPageRestoration(member, below.id, back)).toMatchObject({
      publicChange: { ...none, opened: true },
    });
    // At the top of another place it is below nothing public.
    expect(
      await previewPageRestoration(member, below.id, project),
    ).toMatchObject({ publicChange: none });
    await endPublicShare(owner, share.id, share.version);
    expect(await publicReturnOf(member, below.id)).toBeNull();
  });
});
