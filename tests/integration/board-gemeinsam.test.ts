import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  checkLiveBoardAccess,
  checkLiveBoards,
  readLiveBoard,
  readLiveBoardAgentChanges,
  readLiveBoardChanges,
  rewriteGrownBoard,
  storeLiveBoardChange,
} from "@/lib/boards";
import { prepareWrite, storeWrite } from "@/lib/boards/content-write";
import {
  BoardCopy,
  BoardDocument,
  type BoardElement,
  type Patch,
} from "@/lib/boards/format";
import {
  actor,
  admin,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";

// What the service for open documents uses of boards, against the runtime role through psql-db.ts.
// The member and the colleague edit in the places of the team, the admin only reads there.
vi.mock("@/lib/db", () => import("./psql-db"));

const newBoard = (place = `/projects/${team.project}`) =>
  ok(call("member", "POST", `${place}/boards`, { name: "Offen" }), 201);
const shape = (id: string, more: object = {}): Patch => {
  const element = { id, type: "rectangle", index: "a0", ...more };
  return { id, set: element, whole: element as BoardElement };
};
const change = (id: string, set: object): Patch => ({
  id,
  set: set as Patch["set"],
});

/** Somebody who has the board open: the service holds a copy, the browser makes the changes. */
async function open(board: Doc, who: Name = "member") {
  const content = (await readLiveBoard(actor(who), board.id))!;
  const { revision, generation, updates } = content;
  return {
    at: { revision, generation },
    copy: new BoardCopy(updates),
    editor: BoardDocument.load(updates),
  };
}
const store = (
  board: Doc,
  { at, copy, editor }: Awaited<ReturnType<typeof open>>,
  patches: Patch[],
  who: Name = "member",
) =>
  storeLiveBoardChange(actor(who), board.id, copy, at, [editor.edit(patches)!]);
const contentOf = async (board: Doc) =>
  BoardDocument.load((await readLiveBoard(actor("member"), board.id))!.updates);
const revisionOf = (board: Doc) =>
  sql(
    `SELECT revision || ' ' || generation FROM app.board_head WHERE board_id = '${board.id}'`,
  );

beforeAll(setUp);
afterAll(tearDown);

describe("a change of an open board", () => {
  it("is joined with what an agent has stored in between", async () => {
    const board = await newBoard();
    const first = await store(board, await open(board), [shape("a", { x: 1 })]);
    expect(first).toMatchObject({ status: "stored", revision: 1 });

    const mine = await open(board);
    await ok(
      call("colleague", "POST", `/boards/${board.id}/elements`, {
        change: [{ id: "a", strokeColor: "#f00" }],
        add: [{ type: "ellipse" }],
      }),
    );
    const result = await store(board, mine, [change("a", { x: 9 })]);
    if (result.status !== "stored") throw new Error(result.status);
    expect(result.revision).toBe(3);
    expect(result.updates).toHaveLength(2);
    expect(mine.copy.get("a")).toMatchObject({ x: 9, strokeColor: "#f00" });
    expect((await contentOf(board)).all()).toHaveLength(2);
    expect((await contentOf(board)).get("a")).toEqual(mine.copy.get("a"));

    // What is there already is no revision.
    const same = await open(board);
    const again = same.editor.state();
    expect(
      await storeLiveBoardChange(
        actor("member"),
        board.id,
        same.copy,
        same.at,
        [again],
      ),
    ).toEqual({ status: "stored", revision: 3, updates: [] });

    const since = (await readLiveBoardChanges(actor("admin"), board.id, {
      revision: 1,
      generation: 1,
    }))!;
    expect(since).toMatchObject({ revision: 3, generation: 1 });
    expect(since.updates).toHaveLength(2);
    expect(await readLiveBoardAgentChanges(board.id, 1, 3)).toEqual([
      {
        elements: expect.arrayContaining(["a"]),
        tokenName: "privat",
        accountName: "Konto colleague",
      },
    ]);
  });

  it("is refused without the right, and for a file that is hidden", async () => {
    const board = await newBoard();
    const add = [shape("a")];
    for (const [who, status] of [
      ["admin", "forbidden"],
      ["outsider", "not_found"],
      ["guest", "not_found"],
    ] as const) {
      expect(await store(board, await open(board), add, who)).toEqual({
        status,
      });
      expect(await checkLiveBoardAccess(actor(who), board.id)).toBe(
        who === "admin" ? "view" : null,
      );
    }
    expect(await readLiveBoard(actor("outsider"), board.id)).toBeNull();
    expect(
      await readLiveBoardChanges(actor("guest"), board.id, {
        revision: 0,
        generation: 1,
      }),
    ).toBeNull();

    // It lies in the teamspace.
    const image = shape("i", {
      type: "image",
      customData: { file: team.file },
    });
    expect(await store(board, await open(board), [image])).toEqual({
      status: "unknown_file",
      file: team.file,
    });
    const there = await newBoard(`/teamspaces/${team.teamspace}`);
    expect(await store(there, await open(there), [image])).toMatchObject({
      status: "stored",
    });
    expect(revisionOf(board)).toBe("0 1");
  });

  it("is refused for a file that left the board and was hidden in between", async () => {
    const board = await newBoard(`/teamspaces/${team.teamspace}`);
    const image = (id: string) =>
      shape(id, { type: "image", customData: { file: team.file } });
    const refused = { status: "unknown_file", file: team.file };
    await store(board, await open(board), [image("i"), image("j")]);
    const trash = (at: string) =>
      admin(
        `UPDATE app.file SET deleted_at = ${at} WHERE id = '${team.file}';`,
      );
    const mine = await open(board);
    const moving = await open(board);
    const prepared = await prepareWrite(actor("member"), board.id, {
      checksFiles: true,
      make: () => ({ status: "made", patches: [image("k")] }),
    });
    if (prepared.status !== "prepared") throw new Error(prepared.status);
    try {
      trash("now()");
      await store(board, await open(board), [{ id: "i", set: null }]);
      // An element that is still there may change, whatever has become of its file.
      expect(await store(board, moving, [change("j", { x: 5 })])).toMatchObject(
        { status: "stored" },
      );
      await store(board, await open(board), [{ id: "j", set: null }]);
      const before = revisionOf(board);
      expect(await store(board, mine, [image("k")])).toEqual(refused);
      expect(await storeWrite(actor("member"), board.id, prepared)).toEqual(
        refused,
      );
      expect(revisionOf(board)).toBe(before);
    } finally {
      trash("NULL");
    }
  });

  it("ends with the archive of the place and the trash", async () => {
    const place = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${ws.own}', 'Archiv');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place}', '${ws.own}', 'project', '${ids.member}', ${role("project_manager")});`);
    const session = randomUUID();
    admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${session}', now() + interval '1 hour', '${session}', now(), '${ids.member}');`);
    const board = await newBoard(`/projects/${place}`);
    const access = async () => {
      const [found] = await checkLiveBoards([
        { accountId: ids.member, sessionId: session, boardId: board.id },
      ]);
      const { canView, canEdit } = found!;
      return [canView, canEdit];
    };
    expect(await access()).toEqual([true, true]);
    expect(await checkLiveBoardAccess(actor("member"), board.id)).toBe("edit");
    const mine = await open(board);
    sql(`UPDATE app.project SET archived_at = now() WHERE id = '${place}'`);
    expect(await access()).toEqual([true, false]);
    expect(await checkLiveBoardAccess(actor("member"), board.id)).toBe("view");
    expect(await store(board, mine, [shape("a")])).toEqual({
      status: "archived",
    });
    sql(`UPDATE app.project SET archived_at = NULL WHERE id = '${place}'`);
    await ok(
      call("member", "DELETE", `/boards/${board.id}`, undefined, {
        "If-Match": "1",
      }),
    );
    expect(await access()).toEqual([false, false]);
    expect(await store(board, await openCopy(), [shape("a")])).toEqual({
      status: "not_found",
    });
  });

  /** Of an empty board. */
  const openCopy = async () => ({
    at: { revision: 0, generation: 1 },
    copy: new BoardCopy([BoardDocument.create().state()]),
    editor: BoardDocument.create(),
  });
});

it("no change of a document that was written anew is taken or lost in silence", async () => {
  const board = await newBoard();
  const grown = BoardDocument.create([
    { id: "a", type: "rectangle", index: "a0" },
  ]);
  for (let n = 0; n < 10_000; n++) grown.edit([change("a", { x: n, y: n })]);
  await store(board, await open(board), [shape("a", { x: 9_999, y: 9_999 })]);
  const state = Buffer.from(grown.state()).toString("hex");
  // The change becomes the checkpoint of its revision, with all the steps that led there.
  admin(`BEGIN;
INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
  VALUES ('${board.id}', '${ws.own}', 1, 1, 1, '\\x${state}');
UPDATE app.board_head SET state_revision = 1, state_bytes = ${state.length / 2}, log_bytes = 0 WHERE board_id = '${board.id}';
COMMIT;`);
  const job = { boardId: board.id, accountId: ids.member, tokenId: null };

  // Somebody has just worked on it.
  await rewriteGrownBoard(job);
  expect(revisionOf(board)).toBe("1 1");
  const waits = `FROM app.job WHERE type = 'board_rewrite' AND key = '${board.id}' AND status = 'queued'`;
  expect(sql(`SELECT count(*) ${waits}`)).toBe("1");
  sql(
    `UPDATE app.board_change SET created_at = now() - interval '2 hours' WHERE board_id = '${board.id}'`,
  );

  const old = await open(board);
  const before = (await contentOf(board)).all();
  await rewriteGrownBoard(job);
  expect(revisionOf(board)).toBe("1 2");
  expect((await contentOf(board)).all()).toEqual(before);

  expect(await store(board, old, [change("a", { x: 5 })])).toEqual({
    status: "outdated_generation",
  });
  expect(revisionOf(board)).toBe("1 2");

  const now = (await readLiveBoardChanges(actor("admin"), board.id, old.at))!;
  expect(now).toMatchObject({ revision: 1, generation: 2 });
  expect(BoardDocument.load(now.updates).all()).toEqual(before);
  const anew = await open(board);
  expect(await store(board, anew, [change("a", { x: 5 })])).toMatchObject({
    status: "stored",
    revision: 2,
  });
  expect((await contentOf(board)).get("a")).toMatchObject({ x: 5, y: 9_999 });

  // It is as small as it gets.
  await rewriteGrownBoard(job);
  expect(revisionOf(board)).toBe("2 2");
});
