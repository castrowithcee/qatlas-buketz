import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  openBoardClient,
  openClient,
  type BoardClient,
} from "@/collab/test-client";
import {
  BoardDocument,
  type BoardElement,
  type Patch,
} from "@/lib/boards/format";
import {
  COLLAB_CLOSE,
  collabBoardPath,
  collabBoardToken,
  type CollabBoardPresence,
} from "@/lib/pages/collab-protocol";
import {
  admin,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, waitFor } from "./stack";

// Several people and an agent on the same board: the people over the connections of the service
// collab, the agent over the API with the token of the colleague. Each test has places of its own, so
// a right that ends in one is there in the next.

const origin = new URL(baseUrl).origin;
const cookies = {} as Record<Name | "expired", string>;

type Roles = Partial<Record<Name, "editor" | "viewer">>;
const TEAM: Roles = { member: "editor", colleague: "editor", admin: "viewer" };
/** A project or teamspace with these members. */
function newPlace(
  members: Roles = TEAM,
  kind: "project" | "teamspace" = "project",
) {
  const id = randomUUID();
  admin(`INSERT INTO app.${kind} (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'Verbindung');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${Object.entries(members)
    .map(
      ([who, key]) =>
        `('${id}', '${ws.own}', '${kind}', '${ids[who as Name]}', ${role(`project_${key}`)})`,
    )
    .join(",")};`);
  return { id, path: `/${kind}s/${id}` };
}
const newBoard = ({ path } = newPlace()) =>
  ok(call("member", "POST", `${path}/boards`, { name: "Verbunden" }), 201);
const draw = (board: Doc, drawing: object) =>
  ok(call("colleague", "POST", `/boards/${board.id}/elements`, drawing));
/** What a new reader gets, without the service. */
async function stored(board: Doc, id: string) {
  const { elements } = await ok<{ elements: BoardElement[] }>(
    call("admin", "GET", `/boards/${board.id}/content`),
  );
  return elements.find((it) => it.id === id);
}

const shape = (id: string, more: object = {}): Patch => {
  const element = { id, type: "rectangle", index: "a0", x: 0, y: 0, ...more };
  return { id, set: element, whole: element as BoardElement };
};
const change = (id: string, set: Patch["set"]): Patch => ({ id, set });

const clients: { destroy: () => void }[] = [];
function open(
  board: Doc,
  headers: Record<string, string>,
  token?: string,
): BoardClient {
  const all = { Origin: origin, ...headers };
  const client = openBoardClient(baseUrl, board.id, all, token);
  clients.push(client);
  return client;
}
async function until(what: string, done: () => boolean, seconds = 30) {
  const met = await waitFor(async () => done(), Boolean, seconds * 1_000, 25);
  expect(met, `${what} within ${seconds} seconds`).toBe(true);
}
const saved = (...all: BoardClient[]) =>
  until("everything is saved", () => all.every((it) => it.isSaved()));
async function editing(board: Doc, who: Name) {
  const client = open(board, { Cookie: cookies[who] });
  await until(`${who} has the board open`, client.isSaved);
  return client;
}
/**
 * A change that is stored in the very moment its right ends fails, and the connection with it. The
 * browser then comes back by itself and is told what is left.
 */
const interruptions = ({ closed }: BoardClient) =>
  closed.filter(({ code }) => code === COLLAB_CLOSE.later.code);
const ended = async (client: BoardClient, close: object) => {
  const others = () =>
    client.closed.filter((it) => !interruptions(client).includes(it));
  await until("the connection ends", () => others().length > 0, 3);
  expect(others()).toEqual([close]);
};
const onlyReads = ({ provider }: BoardClient) =>
  until("it only reads", () => provider.authorizedScope === "readonly", 3);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

beforeAll(() => {
  setUp();
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const session = (key: keyof typeof cookies, who: Name, ends: string) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(value)
      .digest("base64");
    cookies[key] =
      `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '${ends}', '${value}', now(), '${ids[who]}')`;
  };
  admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${[
    ...(Object.keys(ids) as Name[]).map((who) => session(who, who, "1 hour")),
    session("expired", "member", "-1 minute"),
  ].join(",")};`);
});
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});
afterAll(tearDown);

describe("a board that several have open", () => {
  it("shows at once what an agent changes at the element somebody draws", async () => {
    const board = await newBoard();
    const [member, reader] = await Promise.all([
      editing(board, "member"),
      editing(board, "admin"),
    ]);
    member.edit(shape("a"));
    await saved(member);

    let isDrawing = true;
    const drawing = (async () => {
      for (let n = 1; isDrawing || n < 20; n++) {
        member.edit(change("a", { x: n, y: n }));
        await pause(20);
      }
    })();
    const { added } = await draw(board, {
      change: [{ id: "a", strokeColor: "#ff0000" }],
      add: [{ type: "ellipse", x: 300, y: 0 }],
    });
    const [ellipse] = added as string[];
    await until(
      "the change of the agent arrives",
      () =>
        member.get("a")!.strokeColor === "#ff0000" && !!member.get(ellipse!),
      2,
    );
    isDrawing = false;
    await drawing;
    await saved(member);

    const { x } = member.get("a")!;
    const both = { x, y: x, strokeColor: "#ff0000" };
    await until("the reader has it", () => reader.get("a")!.x === x);
    expect(member.get("a")).toMatchObject(both);
    expect(reader.get("a")).toMatchObject(both);
    expect(await stored(board, "a")).toMatchObject(both);

    // Marked for both, by name only for who may see the history.
    const told = ({ messages }: BoardClient) =>
      messages.filter(({ type }) => type === "agent");
    await until("both are told", () =>
      [member, reader].every((it) => told(it).length > 0),
    );
    const elements = expect.arrayContaining(["a", ellipse]);
    const by = { tokenName: "privat", name: "Konto colleague" };
    expect(told(member)).toEqual([{ type: "agent", elements, by }]);
    expect(told(reader)).toEqual([{ type: "agent", elements, by: null }]);
  });

  it("loses nothing of two people and an agent who were apart", async () => {
    const board = await newBoard();
    const [member, colleague] = await Promise.all([
      editing(board, "member"),
      editing(board, "colleague"),
    ]);
    member.edit(shape("a"), shape("b"));
    await saved(member);
    await until("it arrives", () => colleague.ids().length === 2);

    for (const { socket } of [member, colleague]) socket.disconnect();
    await until("both are apart", () =>
      [member, colleague].every((it) => it.closed.length > 0),
    );
    member.edit(change("a", { x: 50 }), shape("m"));
    colleague.edit(change("a", { width: 70 }), change("b", null), shape("c"));
    await draw(board, { change: [{ id: "a", backgroundColor: "#00ff00" }] });
    for (const { socket } of [member, colleague]) void socket.connect();

    const all = { x: 50, width: 70, backgroundColor: "#00ff00" };
    await until("both have everything", () =>
      [member, colleague].every(
        (it) =>
          it.isSaved() &&
          it.ids().join() === "a,c,m" &&
          it.get("a")!.x === 50 &&
          it.get("a")!.width === 70,
      ),
    );
    for (const it of [member, colleague])
      expect(it.get("a")).toMatchObject(all);
    expect(await stored(board, "a")).toMatchObject(all);
    expect(await stored(board, "b")).toBeUndefined();
  });

  it("gives back to the author what was removed from a change", async () => {
    const board = await newBoard();
    const member = await editing(board, "member");
    member.edit(shape("a", { link: "javascript:alert(1)" }));
    member.edit(shape("b", { link: "https://qatlas-one.test/" }));
    await saved(member);
    await until("the link is gone", () => !member.get("a")!.link, 2);
    expect(member.get("b")!.link).toBe("https://qatlas-one.test/");
    expect((await stored(board, "a"))!.link ?? null).toBeNull();
  });

  it("shows who points where, by name only to who may see the history", async () => {
    const board = await newBoard();
    const [member, colleague, reader] = await Promise.all([
      editing(board, "member"),
      editing(board, "colleague"),
      editing(board, "admin"),
    ]);
    const state = { pointer: { x: 1, y: 2 }, selection: ["a"] };
    member.provider.awareness!.setLocalState({ ...state, name: "Chefin" });
    const seen = ({ provider }: BoardClient) =>
      provider.awareness!.getStates().get(member.provider.document.clientID) as
        CollabBoardPresence | undefined;
    await until("both see it", () =>
      [colleague, reader].every((it) => seen(it) !== undefined),
    );
    expect(seen(reader)).toEqual({ ...state, user: seen(colleague)!.user });
    const { key } = seen(colleague)!.user;
    const names = ({ messages }: BoardClient) =>
      messages.flatMap((it) => (it.type === "names" ? [it.names] : []));
    await until("the colleague knows the name", () =>
      names(colleague).some((it) => it[key] === "Konto member"),
    );
    expect(names(reader)).toEqual([]);
  });

  it("takes nothing from who may only read", async () => {
    const board = await newBoard();
    const [reader, member] = await Promise.all([
      editing(board, "admin"),
      editing(board, "member"),
    ]);
    expect(reader.provider.authorizedScope).toBe("readonly");
    reader.edit(shape("r"));
    member.edit(shape("m"));
    await until("the change arrives", () => !!reader.get("m"));
    // The same once more, as a part of the whole document.
    reader.socket.webSocket!.close();
    await until("the reader is back", () => reader.closed.length > 0);
    await until("it has the board", () => reader.provider.isSynced);
    expect(reader.provider.hasUnsyncedChanges).toBe(true);
    expect(member.ids()).toEqual(["m"]);
    expect(await stored(board, "r")).toBeUndefined();
  });

  it("refuses who does not belong there", async () => {
    const board = await newBoard();
    await draw(board, { add: [{ type: "ellipse" }] });
    const refused = async (
      headers: Record<string, string>,
      close: object,
      token?: string,
      of = board,
    ) => {
      const client = open(of, headers, token);
      await until("it is refused", () => client.closed.length > 0);
      expect(client.closed).toEqual([close]);
      expect(client.ids()).toEqual([]);
      expect(client.messages).toEqual([]);
    };
    // A member and a guest without the place, somebody from another workspace, an instance admin.
    for (const who of ["friend", "guest", "outsider", "instance"] as const) {
      await refused({ Cookie: cookies[who] }, COLLAB_CLOSE.notFound);
    }
    await refused({}, COLLAB_CLOSE.unauthenticated);
    const Expired = { Cookie: cookies.expired };
    await refused(Expired, COLLAB_CLOSE.unauthenticated);
    const { token } = tokens.member;
    const Authorization = `Bearer ${token}`;
    await refused({ Authorization }, COLLAB_CLOSE.unauthenticated);
    const Cookie = cookies.member;
    await refused({ Cookie }, COLLAB_CLOSE.format, token);
    await refused({ Cookie }, COLLAB_CLOSE.format, "0");
    const missing = { ...board, id: randomUUID() };
    await refused({ Cookie }, COLLAB_CLOSE.notFound, undefined, missing);

    // It is no page either.
    const headers = { Cookie, Origin: origin };
    const page = openClient(baseUrl, board.id, headers);
    clients.push(page);
    await until("it is refused", () => page.closed.length > 0);
    expect(page.closed).toEqual([COLLAB_CLOSE.notFound]);

    for (const Origin of ["https://other.test", ""]) {
      const url = baseUrl.replace(/^http/, "ws") + collabBoardPath(board.id);
      const socket = new WebSocket(url, {
        headers: { Cookie, ...(Origin && { Origin }) },
      } as never);
      const answer = await new Promise((done) => {
        socket.onopen = () => done("open");
        socket.onerror = () => done("refused");
      });
      expect(answer, Origin).toBe("refused");
    }
  });
});

describe("a right that ends while somebody draws", () => {
  /** Draws until it is told to stop, whatever becomes of the connection. */
  function drawOn(client: BoardClient) {
    let isDrawing = true;
    const done = (async () => {
      for (let n = 1; isDrawing; n++) {
        client.edit(change("a", { x: n }));
        await pause(20);
      }
    })();
    return () => ((isDrawing = false), done);
  }
  async function two(place = newPlace()) {
    const board = await newBoard(place);
    const [member, colleague] = await Promise.all([
      editing(board, "member"),
      editing(board, "colleague"),
    ]);
    member.edit(shape("a"));
    await saved(member);
    await until("it arrives", () => !!colleague.get("a"));
    return { place, board, member, colleague };
  }

  it("ends the connection without the place, and stores nothing after that", async () => {
    const { place, board, member, colleague } = await two();
    const stop = drawOn(colleague);
    await until("it arrives", () => member.get("a")!.x !== 0);
    sql(
      `DELETE FROM app.place_member WHERE place_id = '${place.id}' AND user_id = '${ids.colleague}'`,
    );
    await ended(colleague, COLLAB_CLOSE.notFound);
    const revision = () =>
      Number(
        sql(
          `SELECT revision FROM app.board_head WHERE board_id = '${board.id}'`,
        ),
      );
    await pause(200);
    const last = revision();
    await pause(200);
    await stop();
    member.edit(shape("m"));
    await saved(member);
    expect(revision()).toBe(last + 1);
    expect(colleague.get("m")).toBeUndefined();
    expect(member.closed).toEqual([]);
  });

  it("leaves reading to who may no longer edit", async () => {
    const { place, board, member, colleague } = await two();
    const stop = drawOn(colleague);
    sql(
      `UPDATE app.place_member SET role_id = ${role("project_viewer")} WHERE place_id = '${place.id}' AND user_id = '${ids.colleague}'`,
    );
    await onlyReads(colleague);
    await stop();
    colleague.edit(shape("c"));
    member.edit(shape("m"));
    await until("it still gets changes", () => !!colleague.get("m"));
    expect(await stored(board, "c")).toBeUndefined();
    expect(member.get("c")).toBeUndefined();
    expect(colleague.closed).toEqual(interruptions(colleague));
  });

  it.each(["project", "teamspace"] as const)(
    "leaves reading when the %s is archived",
    async (kind) => {
      const { place, board, member, colleague } = await two(
        newPlace(TEAM, kind),
      );
      const stop = drawOn(member);
      sql(
        `UPDATE app.${kind} SET archived_at = now() WHERE id = '${place.id}'`,
      );
      await Promise.all([onlyReads(member), onlyReads(colleague)]);
      await stop();
      member.edit(shape("m"));
      await pause(200);
      expect(await stored(board, "m")).toBeUndefined();
      expect(member.isSaved()).toBe(false);
      expect(member.closed).toEqual(interruptions(member));
      const later = await editing(board, "member");
      expect(later.provider.authorizedScope).toBe("readonly");
      expect(later.ids()).toEqual(["a"]);
    },
  );

  it("ends every connection to a board in the trash", async () => {
    const { board, member, colleague } = await two();
    await ok(
      call("member", "DELETE", `/boards/${board.id}`, undefined, {
        "If-Match": "1",
      }),
    );
    for (const it of [member, colleague]) {
      await ended(it, COLLAB_CLOSE.notFound);
    }
  });

  it("goes on only for who sees the place it moves to", async () => {
    const { board, member, colleague } = await two();
    const target = newPlace({ member: "editor", admin: "viewer" });
    await ok(
      call("member", "PUT", `/boards/${board.id}/place`, {
        version: 1,
        projectId: target.id,
      }),
    );
    await ended(colleague, COLLAB_CLOSE.notFound);
    member.edit(change("a", { x: 77 }));
    await saved(member);
    expect(await stored(board, "a")).toMatchObject({ x: 77 });
    expect(colleague.get("a")).toMatchObject({ x: 0 });
    expect(member.closed).toEqual([]);
  });
});

it("takes nothing of the old document once the board is written anew", async () => {
  const board = await newBoard();
  const [away, member, reader] = await Promise.all([
    editing(board, "colleague"),
    editing(board, "member"),
    editing(board, "admin"),
  ]);
  member.edit(shape("a", { x: 1 }));
  await saved(member);
  await until("it arrives", () => !!away.get("a"));
  away.socket.disconnect();
  await until("the colleague is away", () => away.closed.length > 0);
  away.edit(change("a", { x: 9 }), shape("lost"));

  // As the worker does it with a board that rests.
  const fresh = new BoardDocument(member.provider.document).rewrite().state();
  const state = Buffer.from(fresh).toString("hex");
  admin(`BEGIN;
INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
  SELECT board_id, workspace_id, revision, generation + 1, 1, '\\x${state}' FROM app.board_head WHERE board_id = '${board.id}';
UPDATE app.board_head SET state_revision = revision, generation = generation + 1, state_bytes = ${fresh.length}, log_bytes = 0
  WHERE board_id = '${board.id}';
COMMIT;`);
  for (const it of [member, reader]) await ended(it, COLLAB_CLOSE.generation);

  const anew = await editing(board, "member");
  expect(anew.generation()).toBe(2);
  expect(anew.get("a")).toMatchObject({ x: 1 });
  void away.socket.connect();
  await until("the old document is refused", () => away.closed.length > 1);
  expect(away.closed.at(-1)).toEqual(COLLAB_CLOSE.generation);
  expect(away.isSaved()).toBe(false);
  const Cookie = cookies.colleague;
  const forged = open(board, { Cookie }, collabBoardToken(1, 1));
  await until("it is refused", () => forged.closed.length > 0);
  expect(forged.closed).toEqual([COLLAB_CLOSE.generation]);

  // What was not stored is still with its author, who makes it again in the new document.
  const back = await editing(board, "colleague");
  back.edit(change("a", { x: away.get("a")!.x }), shape("lost"));
  await draw(board, { change: [{ id: "a", strokeColor: "#ff0000" }] });
  await saved(back);
  const all = { x: 9, strokeColor: "#ff0000" };
  await until("everything arrives", () => {
    const { x, strokeColor } = anew.get("a")!;
    return x === all.x && strokeColor === all.strokeColor && !!anew.get("lost");
  });
  expect(await stored(board, "a")).toMatchObject(all);
  expect(anew.closed).toEqual([]);
});
