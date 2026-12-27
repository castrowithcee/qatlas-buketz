import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { pagePath } from "@/lib/auth/routes";
import {
  checkLiveGuests,
  cleanUpBoardGuests,
  getGuest,
  getGuestImage,
  joinBoard,
  listBoardTiles,
  listBoardVersionsForExport,
  readGuestBoard,
  readGuestBoardChanges,
  readGuestClients,
  refuseGuest,
  rewriteGrownBoard,
  saveRestingBoard,
  storeGuestBoardChange,
  storeGuestImage,
} from "@/lib/boards";
import {
  BoardCopy,
  BoardDocument,
  type BoardElement,
  type Patch,
} from "@/lib/boards/format";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import { deletePlace, restorePlace } from "@/lib/places/trash";
import { handOverProjects } from "@/lib/projects";
import {
  allowGuests,
  changeGuestLink,
  countGuestLinks,
  createGuestLink,
  endGuestLink,
  getGuestSettings,
  listGuestLinks,
  type GuestLink,
} from "@/lib/shares";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  ok,
  setUp,
  sql,
  tearDown,
  team,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, psqlConnection, psqlSession, waitFor } from "./stack";

// Boards for people without an account: who lets them in, what they reach and how that ends. The
// operations run against the runtime role through psql-db.ts. The member and the colleague edit in the
// places of the team, the admin only reads there, and the owner of the workspace manages them.
vi.mock("@/lib/db", () => import("./psql-db"));

const storage = mkdtempSync(join(tmpdir(), "gast-"));
const owner = actor("owner");
const other = { teamspace: randomUUID() };
let refusedActors: [Actor, "forbidden" | "not_found"][] = [];

const newBoard = (place = `projects/${team.project}`, name = "Workshop") =>
  ok(call("member", "POST", `/${place}/boards`, { name }), 201);
async function letIn(
  board: { id: string },
  input: { canDraw?: boolean; expiresAt?: Date } = { canDraw: true },
) {
  const result = await createGuestLink(owner, board.id, input);
  if (result.status !== "created") throw new Error(result.status);
  const [, secret] = result.path.split("#");
  return { ...result.link, path: result.path, secret: secret! };
}
type Open = Awaited<ReturnType<typeof letIn>>;
async function enter({ id, secret }: Open, name = "Anna"): Promise<string> {
  const result = await joinBoard(id, secret, name);
  if (result.status !== "joined") throw new Error(result.status);
  return result.session;
}
/** A board with a link and somebody who came through it. */
async function visited(canDraw = true, place?: string) {
  const board = await newBoard(place);
  const link = await letIn(board, { canDraw });
  return { board, link, session: await enter(link) };
}

const shape = (id: string, more: object = {}): Patch => {
  const element = { id, type: "rectangle", index: "a0", ...more };
  return { id, set: element, whole: element as BoardElement };
};
/** What a guest has open: the service holds a copy, the browser makes the changes. */
async function open(session: string) {
  const board = (await readGuestBoard(session))!;
  const { revision, generation, updates } = board;
  return {
    at: { revision, generation },
    copy: new BoardCopy(updates),
    editor: BoardDocument.load(updates),
  };
}
const store = (
  session: string,
  { at, copy, editor }: Awaited<ReturnType<typeof open>>,
  ...patches: Patch[]
) =>
  // Which client IDs are of the guest is for the service to know, see src/collab/guest.test.ts.
  storeGuestBoardChange(session, copy, at, [editor.edit(patches)!], () => true);
const draw = async (session: string, ...patches: Patch[]) =>
  store(session, await open(session), ...patches);
const elementsOf = async (session: string) =>
  BoardDocument.load((await readGuestBoard(session))!.updates).all();
const revisionOf = ({ id }: Doc) =>
  Number(sql(`SELECT revision FROM app.board_head WHERE board_id = '${id}'`));
const versionsOf = ({ id }: Doc) =>
  ok<{
    data: { number: number; reason: string; actors: object[] }[];
  }>(
    call("member", "GET", `/boards/${id}/versions?fields=number,reason,actors`),
  );
const guestActor = (guestName: string) => ({
  type: "guest",
  tokenName: null,
  account: null,
  guestName,
});
const linksTo = ({ id }: { id: string }) =>
  Number(
    sql(`SELECT count(*) FROM app.board_guest_link WHERE board_id = '${id}'`),
  );
const setting = () =>
  Number(
    sql(
      `SELECT version FROM app.workspace_setting WHERE workspace_id = '${ws.own}'`,
    ),
  );
const placeVersion = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
const read = (board: Doc) => ok(call("member", "GET", `/boards/${board.id}`));

/** Nothing the guest had works any more, on no way. */
async function expectOut(session: string, { id, secret }: Open) {
  expect(await getGuest(session)).toBeNull();
  expect(await checkLiveGuests([session])).toEqual([null]);
  expect(await readGuestBoard(session)).toBeNull();
  expect(
    await readGuestBoardChanges(session, { revision: 0, generation: 1 }),
  ).toBeNull();
  const empty = BoardDocument.create();
  expect(
    await store(
      session,
      {
        at: { revision: 0, generation: 1 },
        copy: new BoardCopy([empty.state()]),
        editor: empty,
      },
      shape("late"),
    ),
  ).toEqual({ status: "ended" });
  expect(await storeGuestImage(session, PNG)).toEqual({ status: "ended" });
  expect(await getGuestImage(session, team.file)).toBeNull();
  expect(await joinBoard(id, secret, "Anna")).toEqual({ status: "not_found" });
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** Until the worker has followed the content. */
async function followed({ id }: Doc) {
  sql(
    `UPDATE app.job SET run_at = 'epoch' WHERE status = 'queued' AND type = 'board_content' AND key = '${id}'`,
  );
  const open = await waitFor(
    async () =>
      sql(`SELECT count(*) FROM app.board_head h WHERE h.board_id = '${id}'
        AND NOT EXISTS (SELECT 1 FROM app.board_content c WHERE c.board_id = h.board_id AND c.revision >= h.revision)`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(open).toBe("0");
}

beforeAll(() => {
  vi.stubEnv("STORAGE_DRIVER", "filesystem");
  vi.stubEnv("STORAGE_PATH", storage);
  vi.stubEnv("VIRUS_SCAN", "1");
  vi.stubEnv("PUBLIC_URL", baseUrl);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true), ('s', 'b', '${ids.admin}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN ('${ids.owner}', '${ids.admin}');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${other.teamspace}', '${ws.own}', 'Werkstatt');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${other.teamspace}', '${ws.own}', 'teamspace', m.user_id, m.role_id FROM app.place_member m WHERE m.place_id = '${team.teamspace}';`);
  refusedActors = [
    // Two members who edit there and one who reads.
    [actor("member"), "forbidden"],
    [actor("colleague"), "forbidden"],
    [actor("admin"), "forbidden"],
    // Of the workspace, of another one, and of none.
    [actor("friend"), "not_found"],
    [actor("guest"), "not_found"],
    [actor("outsider"), "not_found"],
    [actor("instance"), "not_found"],
    [
      {
        accountId: ids.owner,
        tokenId: sql(
          `SELECT id FROM app.api_token WHERE token_hash = '${tokens.owner.hash}'`,
        ),
      },
      "forbidden",
    ],
  ];
});
afterAll(() => {
  tearDown();
  vi.unstubAllEnvs();
  rmSync(storage, { recursive: true });
});

describe("a link for guests", () => {
  it("is made, changed and ended by who manages the place, and shown once", async () => {
    const board = await newBoard();
    const { secret, path, ...link } = await letIn(board, {});
    expect(path).toBe(`/g/${link.id}#${secret}`);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(link).toEqual({
      id: link.id,
      version: 1,
      board: { id: board.id, name: "Workshop" },
      canDraw: false,
      isUsedUp: false,
      expiresAt: expect.any(String),
      isExpired: false,
      createdOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
    });
    const days = (Date.parse(link.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeCloseTo(7, 1);
    // Only its hash is anywhere.
    const stored = sql(
      `SELECT l::text FROM app.board_guest_link l WHERE id = '${link.id}'`,
    );
    expect(stored).not.toContain(secret);
    expect(stored).toContain(createHash("sha256").update(secret).digest("hex"));
    const listed = await listGuestLinks(owner, board.id);
    expect(listed).toEqual({ status: "ok", links: [link], refused: null });
    expect(
      acting("owner", "SELECT secret_hash FROM board_guest_link;"),
    ).toContain("permission denied");

    const changed = await changeGuestLink(owner, link.id, {
      version: 1,
      canDraw: true,
    });
    expect(changed).toEqual({
      status: "changed",
      link: { ...link, version: 2, canDraw: true },
    });
    expect(await endGuestLink(owner, link.id, 1)).toEqual({
      status: "version_conflict",
      currentVersion: 2,
    });
    expect(await endGuestLink(owner, link.id, 2)).toEqual({ status: "ended" });
    expect(await joinBoard(link.id, secret, "Anna")).toEqual({
      status: "not_found",
    });
  });

  it("is refused to everybody else, and to every token", async () => {
    const board = await newBoard();
    const link = await letIn(board);
    const place = { kind: "project" as const, id: team.project };
    const canShare = async (who: Actor) =>
      (await listBoardTiles(who, place))?.find(({ id }) => id === board.id)
        ?.canShare ?? false;
    expect(await countGuestLinks(owner, team.project)).toBeGreaterThan(0);
    expect(await canShare(owner)).toBe(true);
    for (const [who, status] of refusedActors) {
      expect(await countGuestLinks(who, team.project), status).toBe(0);
      if (!who.tokenId) expect(await canShare(who), status).toBe(false);
      expect(await createGuestLink(who, board.id), status).toEqual({ status });
      expect(await listGuestLinks(who, board.id), status).toEqual({ status });
      const gone = { status: "not_found" };
      const change = { version: 1, canDraw: false };
      expect(await changeGuestLink(who, link.id, change)).toEqual(gone);
      expect(await endGuestLink(who, link.id, 1)).toEqual(gone);
    }
    for (const n of ["member", "colleague", "admin", "outsider"] as const) {
      expect(
        acting(
          n,
          `INSERT INTO board_guest_link (workspace_id, place_id, board_id, secret_hash, created_by)
  VALUES ('${ws.own}', '${team.project}', '${board.id}', repeat('a', 64), '${ids[n]}');
SELECT 'seen ' || count(*) FROM board_guest_link;`,
        ),
        n,
      ).toMatch(/row-level security/);
      expect(
        acting(n, "SELECT 'seen ' || count(*) FROM board_guest_link;"),
        n,
      ).toContain("seen 0");
    }
    expect(linksTo(board)).toBe(1);
  });

  it("lasts 90 days at most, and there are only so many", async () => {
    const board = await newBoard();
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);
    for (const expiresAt of [inDays(-1), inDays(91), new Date(NaN)]) {
      expect(await createGuestLink(owner, board.id, { expiresAt })).toEqual({
        status: "invalid_expiry",
      });
    }
    const link = await letIn(board, { expiresAt: inDays(89) });
    expect(
      await changeGuestLink(owner, link.id, {
        version: 1,
        expiresAt: inDays(91),
      }),
    ).toEqual({ status: "invalid_expiry" });
    expect(
      acting(
        "owner",
        "UPDATE board_guest_link SET expires_at = now() + interval '91 days';",
      ),
    ).toContain("ends after 90 days");
    for (let n = 1; n < GUEST_LIMITS.linksPerBoard; n++) await letIn(board);
    expect(await createGuestLink(owner, board.id)).toEqual({
      status: "too_many_links",
    });
    // One that has expired does not count, and may be extended.
    sql(
      `UPDATE app.board_guest_link SET expires_at = now() WHERE id = '${link.id}'`,
    );
    expect((await createGuestLink(owner, board.id)).status).toBe("created");
    expect(
      await changeGuestLink(owner, link.id, {
        version: 2,
        expiresAt: inDays(1),
      }),
    ).toMatchObject({ status: "changed", link: { isExpired: false } });
  });

  it("is none for anything personal, whoever asks", async () => {
    const area = await ok(
      call("member", "PUT", `/workspaces/${ws.own}/personal-area`),
    );
    const project = await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        name: "Eigenes",
        personal: true,
      }),
      201,
    );
    const boards = [
      { place: area.id, board: await newBoard(`personal-areas/${area.id}`) },
      { place: project.id, board: await newBoard(`projects/${project.id}`) },
    ];
    const insert = (place: string, board: string) =>
      `INSERT INTO app.board_guest_link (workspace_id, place_id, board_id, secret_hash) VALUES ('${ws.own}', '${place}', '${board}', repeat('b', 64));`;
    for (const { place, board } of boards) {
      expect(await createGuestLink(actor("member"), board.id)).toEqual({
        status: "personal_area",
      });
      expect(await createGuestLink(owner, board.id)).toEqual({
        status: "not_found",
      });
      expect(psqlSession("postgres", insert(place, board.id))).toContain(
        "into a personal area",
      );
    }
    // One that got past every check opens nothing, and ends with the area.
    const { board } = boards[1]!;
    admin(`SET session_replication_role = replica;
${insert(project.id, board.id)}
INSERT INTO app.board_guest (link_id, session_hash, name, expires_at)
  SELECT id, '${createHash("sha256").update("p".repeat(43)).digest("hex")}', 'Anna', now() + interval '1 hour'
    FROM app.board_guest_link WHERE board_id = '${board.id}';`);
    expect(await getGuest("p".repeat(43))).toBeNull();
    expect(
      await handOverProjects(
        actor("member"),
        ws.own,
        [{ id: project.id, version: placeVersion("project", project.id) }],
        { managerIds: [ids.owner] },
      ),
    ).toMatchObject({ status: "handed_over" });
    expect(linksTo(board)).toBe(0);
  });
});

describe("what the owners of a workspace decide", () => {
  const allow = (
    allowed: boolean,
    { who = owner, confirmed = null as number | null } = {},
  ) => allowGuests(who, ws.own, { allowed, version: setting(), confirmed });

  it("lets every link rest and every guest go while guests are off", async () => {
    const { board, link, session } = await visited();
    const mine = await open(session);
    expect(await allow(false)).toEqual({ status: "changed" });
    let links = 0;
    try {
      await expectOut(session, link);
      expect(await store(session, mine, shape("a"))).toEqual({
        status: "ended",
      });
      expect(await createGuestLink(owner, board.id)).toEqual({
        status: "switched_off",
      });
      // Still there to be ended. Public pages have a switch of their own.
      expect(await listGuestLinks(owner, board.id)).toMatchObject({
        links: [{ id: link.id }],
        refused: "switched_off",
      });
      expect(
        sql(
          `SELECT public_shares FROM app.workspace_setting WHERE workspace_id = '${ws.own}'`,
        ),
      ).toBe("t");
      const settings = await getGuestSettings(owner, ws.own);
      if (settings.status !== "ok") throw new Error(settings.status);
      links = settings.links.length;
      expect(await allow(true)).toEqual({
        status: "confirmation_required",
        links,
      });
    } finally {
      expect(await allow(true, { confirmed: links })).toEqual({
        status: "changed",
      });
    }
    expect(await getGuest(session)).toMatchObject({ canDraw: true });
  });

  it("begins with a list of all links, to be ended there", async () => {
    const board = await newBoard(`teamspaces/${other.teamspace}`);
    const link: GuestLink = await letIn(board);
    const expired = await letIn(board);
    sql(
      `UPDATE app.board_guest_link SET expires_at = now() WHERE id = '${expired.id}'`,
    );
    const settings = await getGuestSettings(owner, ws.own);
    if (settings.status !== "ok") throw new Error(settings.status);
    expect(settings).toMatchObject({ allowed: true, version: setting() });
    const found = settings.links.filter((it) => it.board.id === board.id);
    expect(found).toMatchObject([
      {
        id: link.id,
        place: {
          kind: "teamspace",
          id: other.teamspace,
          name: "Werkstatt",
        },
      },
    ]);
    expect(JSON.stringify(settings)).not.toMatch(/secret|hash/i);
  });

  it("is for owners in person alone, with a second factor", async () => {
    const before = setting();
    for (const [who, status] of refusedActors) {
      const refused =
        who.accountId === ids.friend || who.accountId === ids.guest
          ? "forbidden"
          : status;
      expect(await getGuestSettings(who, ws.own)).toEqual({ status: refused });
      expect(await allow(false, { who })).toEqual({ status: refused });
    }
    for (const n of ["admin", "member", "outsider"] as const) {
      expect(
        acting(
          n,
          `SELECT app.change_board_guests('${ws.own}', false, ${before}, NULL);`,
        ),
        n,
      ).toContain("only an owner");
    }
    expect(setting()).toBe(before);
  });
});

describe("a guest", () => {
  it("comes in with the secret alone, under a name that is only a name", async () => {
    const board = await newBoard();
    const link = await letIn(board);
    const nobody = { status: "not_found" };
    for (const [id, secret] of [
      [link.id, randomBytes(32).toString("base64url")],
      [link.id, link.secret.toUpperCase()],
      [link.id, link.secret.slice(1)],
      [link.id, ""],
      [randomUUID(), link.secret],
      ["x", link.secret],
      // What is stored is not what opens it.
      [link.id, createHash("sha256").update(link.secret).digest("hex")],
    ] as const) {
      expect(await joinBoard(id, secret, "Anna")).toEqual(nobody);
    }
    expect(await joinBoard(link.id, link.secret, " \u200b ")).toEqual({
      status: "invalid_name",
    });
    // Guessing leaves nothing behind.
    for (let n = 0; n < 20; n++) {
      const guess = randomBytes(32).toString("base64url");
      expect(await joinBoard(link.id, guess, "Anna")).toEqual(nobody);
    }
    const sessions = () =>
      sql(
        `SELECT string_agg(g.name || ' ' || g.session_hash, ',') FROM app.board_guest g WHERE g.link_id = '${link.id}'`,
      );
    expect(sessions()).toBe("");

    const joined = await joinBoard(
      link.id,
      link.secret,
      " Konto\u202e  colleague (Mitglied) ",
    );
    if (joined.status !== "joined") throw new Error(joined.status);
    const { session, guest } = joined;
    expect(guest).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      linkId: link.id,
      boardId: board.id,
      workspaceId: ws.own,
      name: "Konto colleague (Mitglied)",
      canDraw: true,
      expiresAt: expect.any(String),
    });
    const hours = (Date.parse(guest.expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeCloseTo(GUEST_LIMITS.sessionHours, 1);
    expect(sessions()).not.toContain(session);
    expect(await getGuest(session)).toEqual(guest);
    expect(
      await checkLiveGuests(["x", session, "u".repeat(43), session]),
    ).toEqual([null, guest, null, guest]);

    // Never longer than the link, also when that ends sooner than it did then.
    const expiresAt = new Date(Date.now() + 60_000);
    await changeGuestLink(owner, link.id, { version: 1, expiresAt });
    expect((await getGuest(session))!.expiresAt).toBe(expiresAt.toISOString());
    const later = await joinBoard(link.id, link.secret, "Ben");
    expect(later).toMatchObject({
      guest: { expiresAt: expiresAt.toISOString() },
    });
    sql(
      `INSERT INTO app.board_guest (link_id, session_hash, name, expires_at)
       SELECT '${link.id}', encode(sha256(n::text::bytea), 'hex'), 'Menge', now() + interval '1 hour'
         FROM generate_series(1, ${GUEST_LIMITS.sessionsPerHour}) n`,
    );
    expect(await joinBoard(link.id, link.secret, "Carl")).toEqual({
      status: "busy",
    });
    expect(
      await joinBoard(link.id, randomBytes(32).toString("base64url"), "Carl"),
    ).toEqual(nobody);
  });

  it("draws together with members and is told apart from them everywhere", async () => {
    const { board, session } = await visited();
    await ok(
      call("member", "POST", `/boards/${board.id}/elements`, {
        add: [{ type: "ellipse" }],
      }),
    );
    const seen = await readGuestBoard(session);
    expect(seen).toEqual({
      name: "Workshop",
      look: { background: "#ffffff", gridSize: null, gridEnabled: false },
      canDraw: true,
      revision: 1,
      generation: 1,
      updates: expect.any(Array),
    });
    const mine = await open(session);
    await ok(
      call("colleague", "POST", `/boards/${board.id}/elements`, {
        add: [{ type: "diamond" }],
      }),
    );
    // The last version is that of the agent, so nothing would be lost.
    expect(await store(session, mine, shape("g"))).toMatchObject({
      status: "stored",
      revision: 3,
    });
    expect((await elementsOf(session)).map(({ type }) => type).sort()).toEqual([
      "diamond",
      "ellipse",
      "rectangle",
    ]);
    const { data } = await versionsOf(board);
    expect(data.map(({ reason }) => reason)).not.toContain("before_guest");
    const since = await readGuestBoardChanges(session, {
      revision: 1,
      generation: 1,
    });
    expect(since).toMatchObject({ revision: 3, generation: 1 });
    expect(since!.updates).toHaveLength(2);

    const tile = async (n: Name) =>
      (await listBoardTiles(actor(n), {
        kind: "project",
        id: team.project,
      }))!.find(({ id }) => id === board.id)!.lastChange;
    expect((await tile("member")).by).toEqual(guestActor("Anna"));
    // Without the history it is only a day, as for everybody else.
    expect((await tile("admin")).by).toBeNull();
    expect(
      sql(
        `SELECT guest_name || ' ' || num_nonnulls(created_by, created_by_token) FROM app.board_change WHERE board_id = '${board.id}' AND revision = 3`,
      ),
    ).toBe("Anna 0");
  });

  it("leaves the board as it was before in a version, once per session", async () => {
    const { board, link, session } = await visited();
    // Also when there was nothing yet.
    await draw(session, shape("a", { x: 1 }));
    await draw(session, shape("b"));
    const second = await enter(link, "Ben");
    await draw(second, { id: "a", set: { x: 2 } });
    await draw(second, { id: "a", set: null });
    expect((await versionsOf(board)).data).toEqual([
      { number: 1, reason: "before_guest", actors: [] },
      { number: 2, reason: "before_guest", actors: [guestActor("Anna")] },
    ]);
    // It rests, and the worker saves it although nobody it could act for has drawn.
    const job = { boardId: board.id, accountId: null, tokenId: null };
    await saveRestingBoard(job);
    await saveRestingBoard(job);
    const { data } = await versionsOf(board);
    expect(data).toHaveLength(3);
    expect(data[2]).toEqual({
      number: 3,
      reason: "automatic",
      actors: [guestActor("Ben")],
    });
    const { items } = await listBoardVersionsForExport(
      actor("member"),
      [board.id],
      { limit: 10, after: null },
    );
    expect(items.map(({ entry }) => entry.actors)).toEqual(
      data.map(({ actors }) => actors),
    );
    await ok(
      call("member", "POST", `/boards/${board.id}/versions/2/restore`, {}),
    );
    const back = new Map((await elementsOf(session)).map((it) => [it.id, it]));
    expect([...back.keys()].sort()).toEqual(["a", "b"]);
    expect(back.get("a")).toMatchObject({ x: 1 });
    // The name stays when the link ends.
    await endGuestLink(owner, link.id, 1);
    expect((await versionsOf(board)).data[1]!.actors).toEqual([
      guestActor("Anna"),
    ]);
  });

  it("has a grown board written anew, and changes go on", async () => {
    const { board, session } = await visited();
    await draw(session, shape("a"));
    const grown = await open(session);
    for (let n = 0; n < 10_000; n++) {
      grown.editor.edit([{ id: "a", set: { x: n, y: n } }]);
    }
    const state = Buffer.from(grown.editor.state()).toString("hex");
    admin(`BEGIN;
INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
  VALUES ('${board.id}', '${ws.own}', 1, 1, 1, '\\x${state}');
UPDATE app.board_head SET state_revision = 1, state_bytes = ${state.length / 2}, log_bytes = 0 WHERE board_id = '${board.id}';
COMMIT;`);
    const job = { boardId: board.id, accountId: null, tokenId: null };
    const generation = () =>
      sql(
        `SELECT generation FROM app.board_head WHERE board_id = '${board.id}'`,
      );
    await rewriteGrownBoard(job);
    expect(generation()).toBe("1");
    sql(
      `UPDATE app.board_change SET created_at = now() - interval '2 hours' WHERE board_id = '${board.id}'`,
    );
    const old = await open(session);
    await rewriteGrownBoard(job);
    expect(generation()).toBe("2");
    expect(await store(session, old, { id: "a", set: { x: 5 } })).toEqual({
      status: "outdated_generation",
    });
    expect(
      await readGuestBoardChanges(session, { revision: 1, generation: 1 }),
    ).toMatchObject({ revision: 1, generation: 2 });
    expect(await draw(session, { id: "a", set: { x: 5 } })).toMatchObject({
      status: "stored",
      revision: 2,
    });
    expect(await elementsOf(session)).toMatchObject([{ x: 5, y: 9_999 }]);
  });

  it("changes nothing with a link for looking or in an archived place", async () => {
    const { board, link, session } = await visited(false);
    expect((await readGuestBoard(session))!.canDraw).toBe(false);
    expect(await draw(session, shape("a"))).toEqual({ status: "view_only" });
    expect(await storeGuestImage(session, PNG)).toEqual({
      status: "view_only",
    });
    const hash = createHash("sha256").update(session).digest("hex");
    expect(
      psqlSession(
        "buketz_app",
        `SELECT app.draw_as_guest('${hash}', '\\x0000', '{a}', NULL, NULL, '{1}', 9);
SELECT app.save_board_before_guest('${hash}', 0, 1, '[]');`,
      ).match(/may not draw/g),
    ).toHaveLength(2);
    // It counts at once, in both directions.
    await changeGuestLink(owner, link.id, { version: 1, canDraw: true });
    expect(await draw(session, shape("a"))).toMatchObject({
      status: "stored",
    });
    sql(
      `UPDATE app.project SET archived_at = now() WHERE id = '${team.project}'`,
    );
    try {
      expect(await getGuest(session)).toMatchObject({ canDraw: false });
      expect(await draw(session, shape("b"))).toEqual({ status: "view_only" });
      expect(await elementsOf(session)).toHaveLength(1);
    } finally {
      sql(
        `UPDATE app.project SET archived_at = NULL WHERE id = '${team.project}'`,
      );
    }
    expect(revisionOf(board)).toBe(1);
  });

  it("reaches nothing but the one board", async () => {
    const { board, session } = await visited();
    const beside = await visited();
    await draw(beside.session, shape("theirs"));
    await draw(session, shape("mine"));
    expect((await elementsOf(session)).map(({ id }) => id)).toEqual(["mine"]);
    expect(revisionOf(beside.board)).toBe(1);

    // What the connection of a guest gets without going through the functions for guests.
    const hash = createHash("sha256").update(session).digest("hex");
    const tables = [
      ...["board", "board_head", "board_state", "board_change", "file"],
      ...["board_version", "board_guest_link", "page", "place"],
    ];
    const seen = psqlSession(
      "buketz_app",
      `SELECT count(*) FROM board_guest_file;
${tables.map((table) => `SELECT count(*) FROM ${table} WHERE workspace_id = '${ws.own}';`).join("\n")}`,
    );
    expect(seen.split("\n")).toEqual(
      ["board_guest_file", ...tables].map(() => "0"),
    );
    expect(psqlSession("buketz_app", "SELECT * FROM board_guest;")).toContain(
      "permission denied",
    );
    expect(
      psqlSession("buketz_app", "SELECT * FROM board_guest_removed_file;"),
    ).toContain("permission denied");
    expect(
      psqlSession(
        "buketz_app",
        `SELECT app.note_files_of_guest('${hash.replaceAll(/./g, "0")}', '{}', '{${team.file}}');`,
      ),
    ).toContain("may not draw");
    for (const inner of [
      `app.open_board_guest('${hash}')`,
      `app.hold_board_guest('${hash}', false)`,
      `app.hold_board_guest_link('${randomUUID()}', false)`,
      `app.add_board_version('${board.id}', 1, 1, '[]', 'requested', 'x')`,
    ]) {
      expect(psqlSession("buketz_app", `SELECT ${inner};`)).toContain(
        "permission denied",
      );
    }
    // The session itself is stored nowhere and its hash opens nothing in its place.
    expect(await getGuest(hash)).toBeNull();
    expect(await readGuestBoard(hash.slice(0, 43))).toBeNull();
    // Neither a session nor a secret is a token of the API.
    for (const value of [session, beside.link.secret]) {
      const answer = await call({ token: value }, "GET", `/boards/${board.id}`);
      expect(answer.status).toBe(401);
    }
  });

  it("links to nothing of the instance, whatever is typed", async () => {
    const { board, session } = await visited();
    const place = { kind: "teamspace", id: team.teamspace } as const;
    const link = new URL(pagePath(ws.own, place, team.page), baseUrl).href;
    const refused = { status: "invalid_change" };
    for (const it of [link, new URL(link).pathname, baseUrl]) {
      expect(await draw(session, shape("g", { link: it })), it).toEqual(
        refused,
      );
    }
    const outside = shape("g", { link: "https://example.org/" });
    expect(await draw(session, outside)).toMatchObject({ status: "stored" });
    await followed(board);
    const references = () =>
      sql(
        `SELECT COALESCE(string_agg(element_id, ',' ORDER BY element_id), '') FROM app.board_reference WHERE board_id = '${board.id}'`,
      );
    expect(references()).toBe("");
    const { added } = await ok<{ added: string[] }>(
      call("member", "POST", `/boards/${board.id}/elements`, {
        add: [{ type: "rectangle", link }],
      }),
    );
    expect(await draw(session, { id: "g", set: { link } })).toEqual(refused);
    await followed(board);
    // That of the member alone, and a guest who only moves it changes nothing about it.
    expect(references()).toBe(added[0]);
    await draw(session, { id: added[0]!, set: { x: 7 } });
    await followed(board);
    expect(references()).toBe(added[0]);
    // Not even when nobody knows any more who drew what.
    admin(`BEGIN;
DELETE FROM app.board_change WHERE board_id = '${board.id}';
SELECT app.author_sees('${board.id}', 'g', 'page', '${team.page}') AS seen \\gset
\\if :seen
SELECT 1 / 0;
\\endif
ROLLBACK;`);
  });
});

describe("what a guest leaves behind", () => {
  const generationOf = ({ id }: Doc) =>
    Number(
      sql(`SELECT generation FROM app.board_head WHERE board_id = '${id}'`),
    );
  /** Everything that somebody gets who opens the board, whether it is shown or not. */
  const bytesOf = async (session: string) =>
    Buffer.from(
      BoardDocument.load((await readGuestBoard(session))!.updates).state(),
    ).toString("latin1");
  const write = (board: Doc, text: string) =>
    ok(
      call("member", "POST", `/boards/${board.id}/elements`, {
        change: [{ id: "note", text }],
      }),
    );
  const job = (board: Doc) => ({
    boardId: board.id,
    accountId: ids.member,
    tokenId: null,
  });
  const letRest = ({ id }: Doc) =>
    sql(
      `UPDATE app.board_change SET created_at = now() - interval '2 hours' WHERE board_id = '${id}'`,
    );
  const isQueued = ({ id }: Doc) =>
    sql(
      `SELECT count(*) FROM app.job WHERE type = 'board_rewrite' AND key = '${id}' AND status = 'queued'`,
    );

  it("does not show what was replaced before the link was made", async () => {
    const { board, link, session } = await visited();
    const note = { type: "text", text: "Entwurf" };
    await draw(session, shape("note", note));
    const old = await open(session);
    await draw(session, { id: "note", set: { text: "Fertig" } });
    expect(generationOf(board)).toBe(1);
    expect(await bytesOf(session)).toContain("Entwurf");

    const next = await enter(await letIn(board));
    expect(generationOf(board)).toBe(2);
    expect(await bytesOf(next)).not.toContain("Entwurf");
    expect(await elementsOf(next)).toMatchObject([{ text: "Fertig" }]);
    // Whoever still has the old document makes the change again in the new one.
    expect(await store(session, old, shape("b"))).toEqual({
      status: "outdated_generation",
    });
    expect(await draw(session, shape("b"))).toMatchObject({
      status: "stored",
      revision: 3,
    });
    // Nothing is replaced since, so another link leaves the document.
    await letIn(board);
    expect(generationOf(board)).toBe(2);

    // Nor when a link that had expired is extended, in an archived place too.
    await draw(session, { id: "note", set: { text: "Endgültig" } });
    sql(
      `UPDATE app.board_guest_link SET expires_at = now() WHERE id = '${link.id}'`,
    );
    sql(
      `UPDATE app.project SET archived_at = now() WHERE id = '${team.project}'`,
    );
    try {
      const expiresAt = new Date(Date.now() + 3_600_000);
      expect(
        await changeGuestLink(owner, link.id, { version: 2, expiresAt }),
      ).toMatchObject({ status: "changed" });
      expect(generationOf(board)).toBe(3);
      expect(await bytesOf(await enter(link))).not.toContain("Fertig");
    } finally {
      sql(
        `UPDATE app.project SET archived_at = NULL WHERE id = '${team.project}'`,
      );
    }
    for (const n of ["member", "outsider"] as const) {
      for (const call of [
        `hold_board_for_guests('${board.id}')`,
        `rewrite_board_for_guests('${board.id}', 4, 3, 1, '\\x0000')`,
      ]) {
        expect(acting(n, `SELECT app.${call};`), n).toContain(
          "only who lets guests in",
        );
      }
    }
  });

  it("loses what members replace as well once the board rests", async () => {
    const { board, link, session } = await visited();
    await draw(session, shape("note", { type: "text", text: "Entwurf" }));
    sql(`DELETE FROM app.job WHERE key = '${board.id}'`);
    await write(board, "Fertig");
    expect(isQueued(board)).toBe("1");
    // Too small to be written anew for its size.
    await rewriteGrownBoard(job(board));
    expect(generationOf(board)).toBe(1);
    letRest(board);
    await rewriteGrownBoard(job(board));
    expect(generationOf(board)).toBe(2);
    expect(await bytesOf(session)).not.toContain("Entwurf");

    // Without a link nobody but members has the document.
    await endGuestLink(owner, link.id, 1);
    sql(`DELETE FROM app.job WHERE key = '${board.id}'`);
    await write(board, "Endgültig");
    expect(isQueued(board)).toBe("0");
    letRest(board);
    await rewriteGrownBoard(job(board));
    expect(generationOf(board)).toBe(2);
  });

  it("has a limit for each session and link, and then the guest only looks", async () => {
    const { link, session } = await visited();
    const ben = await enter(link, "Ben");
    await draw(session, shape("a"));
    const drawn = (table: string) =>
      Number(
        sql(
          `SELECT max(drawn_bytes) FROM app.${table} WHERE ${table === "board_guest" ? "link_id" : "id"} = '${link.id}'`,
        ),
      );
    expect(drawn("board_guest")).toBeGreaterThan(20);
    expect(drawn("board_guest_link")).toBe(drawn("board_guest"));
    sql(
      `UPDATE app.board_guest SET drawn_bytes = ${GUEST_LIMITS.sessionDrawnBytes} WHERE link_id = '${link.id}' AND name = 'Anna'`,
    );
    const only = { status: "view_only" };
    expect(await draw(session, shape("b"))).toEqual(only);
    expect(await getGuest(session)).toMatchObject({ canDraw: false });
    expect(await storeGuestImage(session, PNG)).toEqual(only);
    expect(await elementsOf(session)).toHaveLength(1);
    expect(await draw(ben, shape("b"))).toMatchObject({ status: "stored" });
    sql(
      `UPDATE app.board_guest_link SET drawn_bytes = ${GUEST_LIMITS.linkDrawnBytes} WHERE id = '${link.id}'`,
    );
    const isUsedUp = async () => {
      const listed = await listGuestLinks(owner, link.board.id);
      const settings = await getGuestSettings(owner, ws.own);
      if (listed.status !== "ok" || settings.status !== "ok") throw new Error();
      return [...listed.links, ...settings.links]
        .filter(({ id }) => id === link.id)
        .map((it) => it.isUsedUp);
    };
    expect(await isUsedUp()).toEqual([false, false]);
    expect(await draw(ben, shape("c"))).toEqual(only);
    expect(await getGuest(await enter(link))).toMatchObject({ canDraw: false });
    expect(await isUsedUp()).toEqual([true, true]);
  });

  it("is a version only so often within an hour", async () => {
    const { board, link } = await visited();
    const count = async () => (await versionsOf(board)).data.length;
    for (let n = 0; n < GUEST_LIMITS.versionsPerHour + 2; n++) {
      const session = await enter(link, `Gast ${n}`);
      expect(await draw(session, shape(`g${n}`))).toMatchObject({
        status: "stored",
      });
    }
    expect(await count()).toBe(GUEST_LIMITS.versionsPerHour);
    sql(
      `UPDATE app.board_version SET created_at = now() - interval '61 minutes' WHERE board_id = '${board.id}'`,
    );
    await draw(await enter(link), shape("later"));
    expect(await count()).toBe(GUEST_LIMITS.versionsPerHour + 1);
  });

  it("names the client IDs of Yjs, which stay with the guest until the board has another document", async () => {
    const { board, link, session } = await visited();
    const mine = await open(session);
    const result = await store(session, mine, shape("a"));
    if (result.status !== "stored") throw new Error(result.status);
    const { id: guestId } = (await getGuest(session))!;
    const known = await readGuestClients(board.id);
    expect(known).toEqual([{ client: expect.any(Number), guestId }]);
    const hash = (of: string) => createHash("sha256").update(of).digest("hex");
    const ben = await enter(link, "Ben");
    const drawUnder = (of: string, client: number, most = 9) =>
      psqlSession(
        "buketz_app",
        `SELECT app.draw_as_guest('${hash(of)}', '\\x0000', '{a}', NULL, NULL, '{${client}}', ${most});`,
      );
    const refused = "not of this guest";
    expect(drawUnder(ben, known[0]!.client)).toContain(refused);
    expect(drawUnder(session, 5, 1)).toContain(refused);
    expect(revisionOf(board)).toBe(1);
    expect(drawUnder(session, known[0]!.client)).toBe("2");
    // Nobody gets them from a guest who is gone.
    sql(`DELETE FROM app.board_guest WHERE id = '${guestId}'`);
    expect(drawUnder(ben, known[0]!.client)).toContain(refused);
    expect(await readGuestClients(board.id)).toEqual([
      { ...known[0], guestId: null },
    ]);
    sql(
      `INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
       SELECT board_id, workspace_id, revision, generation + 1, format, state FROM app.board_state WHERE board_id = '${board.id}';
       UPDATE app.board_head SET generation = generation + 1 WHERE board_id = '${board.id}'`,
    );
    expect(await readGuestClients(board.id)).toEqual([]);
  });

  it("ends the session when it is refused too often", async () => {
    const { link, session } = await visited();
    const ben = await enter(link, "Ben");
    for (let n = 1; n < GUEST_LIMITS.refusals; n++) {
      expect(await refuseGuest(session)).toBe(false);
    }
    expect(await getGuest(session)).not.toBeNull();
    expect(await refuseGuest(session)).toBe(true);
    expect(await getGuest(session)).toBeNull();
    expect(await refuseGuest(session)).toBe(false);
    expect(await getGuest(ben)).not.toBeNull();
  });
});

describe("the images of a guest", () => {
  const usable = (id: string, state = "clean") =>
    admin(
      `SELECT app.record_file_scan('${id}', 1, '${state}', ${state === "blocked" ? "'Fund'" : "NULL"});`,
    );
  const upload = async (session: string) => {
    const result = await storeGuestImage(session, PNG);
    if (result.status !== "stored") throw new Error(result.status);
    // The worker does not have this content.
    sql(
      `DELETE FROM app.job WHERE type = 'files.scan' AND status = 'queued' AND payload ->> 'fileId' = '${result.fileId}'`,
    );
    return result.fileId;
  };
  const image = (id: string, file: string) =>
    shape(id, { type: "image", customData: { file } });

  it("are only those of the board or of this session, and wait for the virus scan", async () => {
    const { board, link, session } = await visited();
    const file = await upload(session);
    const fileOf = (n: Name) => call(n, "GET", `/files/${file}`);
    expect((await fileOf("member")).status).toBe(404);
    const ben = await enter(link, "Ben");
    const elsewhere = await visited(true, `teamspaces/${team.teamspace}`);
    // Of somebody else, whether it exists, is seen by members or came through the same link.
    for (const [who, id] of [
      [ben, file],
      [elsewhere.session, file],
      [elsewhere.session, team.file],
      [session, team.file],
      [session, randomUUID()],
    ] as const) {
      expect(await draw(who, image("i", id))).toEqual({
        status: "unknown_file",
        file: id,
      });
      expect(await getGuestImage(who, id)).toBeNull();
    }
    expect(await draw(session, image("i", file))).toMatchObject({
      status: "stored",
    });
    await followed(board);
    expect(await getGuestImage(session, file)).toBeNull();
    usable(file);
    for (const who of [session, ben]) {
      const { open: read, ...shown } = (await getGuestImage(who, file))!;
      expect(shown).toEqual({
        contentType: "image/png",
        size: PNG.byteLength,
        sha256: createHash("sha256").update(PNG).digest("hex"),
      });
      const bytes = (await (await read()).toArray()) as Buffer[];
      expect(Buffer.concat(bytes)).toEqual(PNG);
    }
    // Now it is on the board, so everybody may move or copy it there.
    expect(await draw(ben, image("j", file))).toMatchObject({
      status: "stored",
    });
    expect(await getGuestImage(elsewhere.session, file)).toBeNull();
    expect(await draw(elsewhere.session, image("i", file))).toMatchObject({
      status: "unknown_file",
    });

    // The members see whose it is, and those without the history that it is there.
    const names = { createdBy: null, createdByToken: null };
    expect(await ok(fileOf("member"))).toMatchObject({
      ...names,
      name: "Bild.png",
      projectId: team.project,
      createdByGuest: "Anna",
      updatedByGuest: "Anna",
    });
    expect(await ok(fileOf("admin"))).toMatchObject({
      ...names,
      createdByGuest: null,
    });

    for (const id of ["i", "j"]) await draw(session, { id, set: null });
    await followed(board);
    expect(await getGuestImage(session, file)).toBeNull();

    // The name goes with the board.
    admin(`DELETE FROM app.board WHERE id = '${board.id}';`);
    expect(await ok(fileOf("member"))).toMatchObject({
      ...names,
      createdByGuest: "",
    });
  });

  it("come back when the same guest has removed them, and nobody else's do", async () => {
    const { board, link, session } = await visited();
    const ben = await enter(link, "Ben");
    const [byMember, byBen, byCarl] = [
      await upload(session),
      await upload(ben),
      await upload(await enter(link, "Carl")),
    ];
    // As one of a member: this guest has no part in it any more.
    sql(
      `DELETE FROM app.board_guest_file WHERE file_id IN ('${byMember}', '${byCarl}')`,
    );
    for (const id of [byMember, byBen, byCarl]) usable(id);
    const drawAsMember = (body: object) =>
      ok(call("member", "POST", `/boards/${board.id}/elements`, body));
    const put = (file: string) =>
      drawAsMember({ add: [{ type: "image", file, width: 9, height: 9 }] });
    const idOf = async (file: string) =>
      (await elementsOf(session)).find(
        (it) => (it.customData as { file?: string })?.file === file,
      )!.id;
    const stored = { status: "stored" };
    const refused = (file: string) => ({ status: "unknown_file", file });
    await put(byMember);
    await draw(ben, image("ben", byBen));

    // While the same connection goes on, as with the key for undo.
    const mine = await open(session);
    const revisions = () => {
      mine.at.revision = revisionOf(board);
    };
    const first = mine.editor.all();
    for (const { id } of first) {
      expect(await store(session, mine, { id, set: null })).toMatchObject(
        stored,
      );
      revisions();
    }
    // Neither the other guest, nor one who comes again, nor on another board of the place.
    expect(await draw(ben, image("x", byMember))).toEqual(refused(byMember));
    const again = await enter(link);
    expect(await draw(again, image("x", byBen))).toEqual(refused(byBen));
    const beside = await visited();
    expect(await draw(beside.session, image("x", byMember))).toEqual(
      refused(byMember),
    );
    for (const element of first) {
      expect(
        await store(session, mine, {
          id: element.id,
          set: element,
          whole: element,
        }),
      ).toMatchObject(stored);
      revisions();
    }
    expect((await elementsOf(session)).map(({ id }) => id).toSorted()).toEqual(
      first.map(({ id }) => id).toSorted(),
    );

    // What a member has removed stays away, also when the guest had done it before.
    await drawAsMember({ remove: [await idOf(byMember)] });
    expect(await draw(session, image("x", byMember))).toEqual(
      refused(byMember),
    );
    await put(byMember);
    await draw(session, { id: await idOf(byMember), set: null });
    await put(byMember);
    await drawAsMember({ remove: [await idOf(byMember)] });
    expect(await draw(session, image("x", byMember))).toEqual(
      refused(byMember),
    );

    // Also when the guest removed it later but did not know yet.
    await put(byMember);
    const late = await open(session);
    const same = await idOf(byMember);
    await drawAsMember({ remove: [same] });
    expect(await store(session, late, { id: same, set: null })).toMatchObject(
      stored,
    );
    expect(await draw(session, image("x", byMember))).toEqual(
      refused(byMember),
    );
    // While something else that was missed changes nothing.
    await put(byMember);
    const behind = await open(session);
    await drawAsMember({
      add: [{ type: "rectangle", x: 1, y: 1, width: 9, height: 9 }],
    });
    await store(session, behind, { id: await idOf(byMember), set: null });
    expect(await draw(session, image("back", byMember))).toMatchObject(stored);
    await drawAsMember({ remove: ["back"] });
    expect(await draw(session, image("x", byMember))).toEqual(
      refused(byMember),
    );

    // Nor with a change that did not know yet, whether another element names it or the same one again.
    await put(byMember);
    const there = await idOf(byMember);
    const one = await open(session);
    const other = await open(session);
    const known = one.editor.get(there)!;
    await drawAsMember({ remove: [there] });
    expect(await store(session, one, image("x", byMember))).toEqual(
      refused(byMember),
    );
    const redone = [
      other.editor.edit([{ id: there, set: null }])!,
      other.editor.edit([{ id: there, set: known, whole: known }])!,
    ];
    expect(
      await storeGuestBoardChange(
        session,
        other.copy,
        other.at,
        redone,
        () => true,
      ),
    ).toEqual(refused(byMember));
    expect((await elementsOf(session)).some(({ id }) => id === there)).toBe(
      false,
    );
    // Without a file it is joined with what was missed, and so it is with one that is still there.
    await put(byMember);
    const plain = await open(session);
    const copying = await open(session);
    await drawAsMember({
      add: [{ type: "rectangle", x: 1, y: 1, width: 9, height: 9 }],
    });
    expect(await store(session, plain, shape("plain"))).toMatchObject(stored);
    expect(await store(session, copying, image("x", byMember))).toMatchObject(
      stored,
    );
    // The guest who has removed it brings it back, also with a change that did not know yet.
    await drawAsMember({ remove: ["x"] });
    const before = await open(session);
    await draw(session, { id: await idOf(byMember), set: null });
    expect(await store(session, before, image("x", byMember))).toMatchObject(
      stored,
    );
    await drawAsMember({ remove: ["x"] });

    // Nor what has never been on this board.
    expect(await draw(session, image("x", byCarl))).toEqual(refused(byCarl));

    // Another image in the same element.
    await put(byMember);
    const changing = await idOf(byMember);
    const customData = (file: string) => ({
      id: changing,
      set: { customData: { file } },
    });
    const own = await upload(session);
    expect(await draw(session, customData(own))).toMatchObject(stored);
    expect(await draw(session, customData(byMember))).toMatchObject(stored);

    // In the trash by now.
    await draw(session, { id: changing, set: null });
    const trash = (at: string) =>
      admin(`UPDATE app.file SET deleted_at = ${at} WHERE id = '${byMember}';`);
    trash("now()");
    expect(await draw(session, image("x", byMember))).toEqual(
      refused(byMember),
    );
    trash("NULL");
    expect(await draw(session, image("x", byMember))).toMatchObject(stored);

    // Nothing is kept of a session that is over.
    await draw(session, { id: "x", set: null });
    const kept = () =>
      sql(
        `SELECT count(*) FROM app.board_guest_removed_file WHERE board_id = '${board.id}'`,
      );
    expect(kept()).not.toBe("0");
    sql(`DELETE FROM app.board_guest WHERE link_id = '${link.id}'`);
    expect(kept()).toBe("0");
  });

  it("are images and not too many", async () => {
    const { link, session } = await visited();
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>");
    expect(await storeGuestImage(session, svg)).toEqual({
      status: "unsupported_image",
    });
    const large = Buffer.concat([PNG, Buffer.alloc(GUEST_LIMITS.imageBytes)]);
    expect(await storeGuestImage(session, large)).toEqual({
      status: "image_too_large",
    });
    const full = (table: string, set: string, where: string) =>
      sql(`UPDATE app.${table} SET ${set} WHERE ${where}`);
    const refused = { status: "too_many_images" };
    const mine = `link_id = '${link.id}'`;
    full("board_guest", `images = ${GUEST_LIMITS.images}`, mine);
    expect(await storeGuestImage(session, PNG)).toEqual(refused);
    const bytes = GUEST_LIMITS.sessionImageBytes;
    full("board_guest", `images = 0, image_bytes = ${bytes}`, mine);
    expect(await storeGuestImage(session, PNG)).toEqual(refused);
    full("board_guest", "image_bytes = 0", mine);
    full(
      "board_guest_link",
      `image_bytes = ${GUEST_LIMITS.linkImageBytes}`,
      `id = '${link.id}'`,
    );
    expect(await storeGuestImage(session, PNG)).toEqual(refused);
    expect(
      sql(
        `SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe("0");
  });

  it("are not accepted while the workspace takes no more contents, and nothing else is told", async () => {
    const { link, session } = await visited();
    const used = () =>
      sql(
        `SELECT images || ' ' || image_bytes FROM app.board_guest WHERE link_id = '${link.id}'`,
      );
    const limit = (room: string) =>
      sql(
        `INSERT INTO app.workspace_storage_limit (workspace_id, max_bytes)
           SELECT '${ws.own}', COALESCE(sum(bytes), 0) + ${room} FROM app.workspace_storage_change WHERE workspace_id = '${ws.own}'
         ON CONFLICT (workspace_id) DO UPDATE SET max_bytes = excluded.max_bytes`,
      );
    try {
      limit(String(PNG.length - 1));
      expect(await storeGuestImage(session, PNG)).toEqual({
        status: "images_not_accepted",
      });
      // It takes nothing of what the guest may still upload.
      expect(used()).toBe("0 0");
      limit(String(PNG.length));
      await upload(session);
      expect(await storeGuestImage(session, PNG)).toEqual({
        status: "images_not_accepted",
      });
    } finally {
      sql(
        `DELETE FROM app.workspace_storage_limit WHERE workspace_id = '${ws.own}'`,
      );
    }
  });

  it("are gone when the virus scan finds something", async () => {
    const { session } = await visited();
    const file = await upload(session);
    usable(file, "blocked");
    expect(await draw(session, image("i", file))).toMatchObject({
      status: "unknown_file",
    });
    await cleanUpBoardGuests();
    expect(sql(`SELECT count(*) FROM app.file WHERE id = '${file}'`)).toBe("0");
  });

  it("are gone with the session when nobody has used them", async () => {
    const { board, link, session } = await visited();
    const files = {
      unused: await upload(session),
      drawn: await upload(session),
      renamed: await upload(session),
      byMember: await upload(session),
    };
    Object.values(files).forEach((id) => usable(id));
    await draw(session, image("i", files.drawn));
    await draw(session, { id: "i", set: null });
    await ok(
      call("member", "PATCH", `/files/${files.renamed}`, {
        name: "Skizze.png",
        currentName: "Bild.png",
      }),
    );
    await ok(
      call("member", "POST", `/boards/${board.id}/elements`, {
        add: [{ type: "image", file: files.byMember, width: 9, height: 9 }],
      }),
    );
    const left = () =>
      Object.entries(files)
        .filter(
          ([, id]) =>
            sql(`SELECT count(*) FROM app.file WHERE id = '${id}'`) === "1",
        )
        .map(([name]) => name);
    await cleanUpBoardGuests();
    expect(left()).toEqual(Object.keys(files));
    sql(
      `UPDATE app.board_guest SET expires_at = now() WHERE link_id = '${link.id}'`,
    );
    await cleanUpBoardGuests();
    expect(left()).toEqual(["drawn", "renamed", "byMember"]);
  });
});

describe("the end of a link", () => {
  it("comes with the trash of the board, and stays", async () => {
    const { board, link, session } = await visited();
    await draw(session, shape("a"));
    const { version } = await read(board);
    await ok(
      call("member", "DELETE", `/boards/${board.id}`, undefined, {
        "If-Match": `"${version}"`,
      }),
    );
    await expectOut(session, link);
    expect(await createGuestLink(owner, board.id)).toEqual({
      status: "not_found",
    });
    await ok(
      call("member", "POST", `/boards/${board.id}/restore`, {
        version: Number(version) + 1,
      }),
    );
    await expectOut(session, link);
    expect(linksTo(board)).toBe(0);
  });

  it("comes with another place", async () => {
    const { board, link, session } = await visited();
    const { version } = await read(board);
    await ok(
      call("member", "PUT", `/boards/${board.id}/place`, {
        version,
        teamspaceId: team.teamspace,
      }),
    );
    await expectOut(session, link);
    expect(linksTo(board)).toBe(0);
  });

  it("comes with the trash of its place, and stays", async () => {
    const at = `teamspaces/${other.teamspace}`;
    const { board, link, session } = await visited(true, at);
    const version = () => placeVersion("teamspace", other.teamspace);
    expect(
      await deletePlace("teamspace", owner, other.teamspace, version()),
    ).toMatchObject({ status: "deleted" });
    await expectOut(session, link);
    expect(await createGuestLink(owner, board.id)).toEqual({
      status: "not_found",
    });
    // One that got past every check opens nothing there and does not come back with the place.
    admin(`SET session_replication_role = replica;
INSERT INTO app.board_guest_link (id, workspace_id, place_id, board_id, secret_hash)
  VALUES ('${link.id}', '${ws.own}', '${other.teamspace}', '${board.id}', '${createHash("sha256").update(link.secret).digest("hex")}');`);
    await expectOut(session, link);
    expect(
      await restorePlace("teamspace", owner, other.teamspace, version()),
    ).toMatchObject({ status: "restored" });
    await expectOut(session, link);
    expect(linksTo(board)).toBe(0);
  });

  it("comes by the clock, also while somebody draws", async () => {
    const { link, session } = await visited();
    const mine = await open(session);
    sql(
      `UPDATE app.board_guest_link SET expires_at = clock_timestamp() WHERE id = '${link.id}'`,
    );
    expect(await store(session, mine, shape("a"))).toEqual({ status: "ended" });
    await expectOut(session, link);
    expect(await listGuestLinks(owner, link.board.id)).toMatchObject({
      links: [{ isExpired: true }],
    });
    // A session has an end of its own.
    const again = await visited();
    sql(
      `UPDATE app.board_guest SET expires_at = clock_timestamp() WHERE link_id = '${again.link.id}'`,
    );
    expect(await getGuest(again.session)).toBeNull();
    expect(await draw(await enter(again.link), shape("a"))).toMatchObject({
      status: "stored",
    });

    await cleanUpBoardGuests();
    expect(
      sql(`SELECT count(*) FROM app.board_guest WHERE expires_at < now()`),
    ).toBe("0");
    expect(linksTo(link.board)).toBe(1);
    sql(
      `UPDATE app.board_guest_link SET expires_at = now() - interval '8 days' WHERE id = '${link.id}'`,
    );
    await cleanUpBoardGuests();
    expect(linksTo(link.board)).toBe(0);
  });

  /** A second session of the database that has done something and not committed it yet. */
  async function meanwhile(statements: string) {
    const session = psqlConnection("postgres");
    const done = once(session.stdout!, "data");
    session.stdin!.write(
      `SET idle_in_transaction_session_timeout = '60s';\nBEGIN;\n${statements}\nSELECT 'done';\n`,
    );
    await done;
    return async (end: "COMMIT" | "ROLLBACK") => {
      const closed = once(session, "close");
      session.stdin!.end(`${end};\n`);
      await closed;
    };
  }
  /** Until somebody waits for a lock on the link. */
  const isWaited = () =>
    waitFor(
      async () =>
        sql(
          "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ~ 'guest'",
        ),
      (count) => count !== "0",
      20_000,
      100,
    );

  it("lets nothing through that comes at the same time", async () => {
    const { board, link, session } = await visited();
    const mine = await open(session);
    const revoke = await meanwhile(
      `DELETE FROM app.board_guest_link WHERE id = '${link.id}';`,
    );
    const late = store(session, mine, shape("late"));
    await isWaited();
    await revoke("COMMIT");
    expect(await late).toEqual({ status: "ended" });
    expect(revisionOf(board)).toBe(0);
  });

  it("waits for what is being stored, and only then is confirmed", async () => {
    const { board, link, session } = await visited();
    const hash = createHash("sha256").update(session).digest("hex");
    const change = Buffer.from(
      BoardDocument.create().edit([shape("a")])!,
    ).toString("hex");
    const finish = await meanwhile(
      `SELECT app.draw_as_guest('${hash}', '\\x${change}', '{a}', NULL, NULL, '{1}', 9);`,
    );
    let isOver = false;
    const ending = endGuestLink(owner, link.id, 1).then((result) => {
      isOver = true;
      return result;
    });
    await isWaited();
    expect(isOver).toBe(false);
    await finish("COMMIT");
    expect(await ending).toEqual({ status: "ended" });
    expect(revisionOf(board)).toBe(1);
    await expectOut(session, link);
  });
});
