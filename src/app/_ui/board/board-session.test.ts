// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BoardDocument } from "@/lib/boards/format/document";
import { add, shape } from "@/lib/boards/format/test-board";
import {
  COLLAB_CLOSE,
  COLLAB_MESSAGE_MAX_BYTES,
  collabBoardName,
} from "@/lib/pages/collab-protocol";
import { TestService } from "../editor/test-service";
import { hasChanges, readChanges } from "../local-changes";
import { forgetAccount, losePages } from "../open-pages";
import { openBoardSession, type BoardSession } from "./board-session";

vi.setConfig({ testTimeout: 30_000 });
const soon = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 15_000, interval: 10 });

let service: TestService;
let account: string | null;
/** Another one for each test, since the device keeps what was drawn. */
let boardId: string;
let sessions: BoardSession[] = [];
let count = 0;

const start = [shape("a", "a0"), shape("b", "a1")];
const stored = () => new BoardDocument(service.doc);

/** The same board in a new document, as the worker makes it, with what is changed on the way. */
function rewrite(change: Parameters<BoardDocument["edit"]>[0] = []) {
  const elements = stored().all();
  service.doc = new Y.Doc();
  service.generation!++;
  stored().edit([...elements.map(add), ...change]);
}

beforeEach(() => {
  service = new TestService();
  service.generation = 1;
  stored().edit(start.map(add));
  account = "anna";
  boardId = `board-${++count}`;
});
afterEach(async () => {
  sessions.forEach((session) => session.release());
  sessions = [];
  // Ends those that would go on until everything is confirmed.
  await Promise.all([forgetAccount("anna"), forgetAccount("bert")]);
});

function open(accountId = "anna") {
  const session = openBoardSession({
    boardId,
    member: { accountId, placeId: "place", whoAmI: async () => account },
    origin: "http://service.test",
    WebSocketPolyfill: service.WebSocket,
  });
  sessions.push(session);
  return session;
}
const opened = async (session: BoardSession) => {
  await soon(() => expect(session.getState().document).not.toBeNull());
  return session;
};
const shown = (session: BoardSession, id: string) =>
  session.getState().document!.get(id);
const move = (session: BoardSession, id: string, x: number) =>
  session.edit([{ id, set: { x } }]);
const kept = () => readChanges("anna", collabBoardName(boardId));
const saved = (session: BoardSession) =>
  soon(async () => {
    expect(session.getState().save).toBe("confirmed");
    expect(await kept()).toEqual([]);
  });

describe("an open board", () => {
  it("is stored and gone from the device once it is confirmed", async () => {
    const session = await opened(open());
    expect(session.getState()).toMatchObject({
      canEdit: true,
      save: "confirmed",
    });
    expect(service.documents[0]).toBe(
      `/collab/boards/${boardId} ${collabBoardName(boardId)}`,
    );
    service.isStoring = false;
    move(session, "a", 5);
    session.edit([add(shape("n", "a2"))]);
    expect(session.getState().save).toBe("saving");
    await soon(async () => {
      const [record] = await kept();
      expect(record).toMatchObject({
        text: "",
        board: { generation: 1, carried: [] },
      });
      expect(record!.board!.patches.flat().map(({ id }) => id)).toEqual([
        "a",
        "n",
      ]);
    });
    service.isStoring = true;
    service.close(COLLAB_CLOSE.later);
    await saved(session);
    expect(stored().get("a")!.x).toBe(5);
    expect(stored().get("n")).toBeDefined();
    // It says which document it has when it comes back.
    expect(service.tokens).toEqual(["1", "1:1"]);
  });

  it("goes on without a connection and survives a reload", async () => {
    const session = await opened(open());
    service.isReachable = false;
    service.close(COLLAB_CLOSE.restart);
    move(session, "a", 7);
    await soon(() => expect(session.getState().isOffline).toBe(true));
    expect(session.getState().save).toBe("local");
    await soon(async () => expect(await kept()).toHaveLength(1));
    stored().edit([{ id: "a", set: { y: 3 } }]);

    // As after a reload: nothing but the device knows it.
    const next = open();
    service.isReachable = true;
    await opened(next);
    expect(shown(next, "a")).toMatchObject({ x: 7, y: 3 });
    await soon(() => expect(stored().get("a")).toMatchObject({ x: 7, y: 3 }));
  });

  it("sends a large insertion in several messages", async () => {
    const session = await opened(open());
    const before = service.received[0]!.length;
    const points = Array.from({ length: 5_000 }, (_, n) => [n + 0.5, n / 3]);
    session.edit(
      Array.from({ length: 40 }, (_, n) =>
        add(shape(`f${n}`, `a${n + 2}`, { type: "freedraw", points })),
      ),
    );
    await saved(session);
    expect(stored().size).toBe(42);
    const sent = service.received[0]!.slice(before);
    expect(sent.length).toBeGreaterThan(3);
    for (const { length } of sent) {
      expect(length).toBeLessThan(COLLAB_MESSAGE_MAX_BYTES);
    }
    expect(service.tokens).toHaveLength(1);
  });

  it("shows who else is there", async () => {
    const session = await opened(open());
    const { presence } = session.getState();
    presence!.receive(
      JSON.stringify({
        type: "agent",
        elements: ["a"],
        by: { tokenName: "Nachtlauf", name: "Anna" },
      }),
    );
    expect(presence!.getPeople().map(({ name }) => name)).toEqual([
      "Agent ‚Nachtlauf‘ für Anna",
    ]);
  });
});

describe("a board in a new document", () => {
  it("gets what was not confirmed as fields, also what is drawn meanwhile", async () => {
    const session = await opened(open());
    const old = session.getState().document;
    service.isStoring = false;
    move(session, "a", 9);
    session.edit([add(shape("n", "a2"))]);
    await soon(() => expect(service.received[0]!.length).toBeGreaterThan(1));
    // Somebody else has changed another field and deleted an element.
    rewrite([
      { id: "a", set: { y: 1 } },
      { id: "b", set: null },
    ]);
    service.isStoring = true;
    service.close(COLLAB_CLOSE.generation);
    move(session, "b", 4);
    session.edit([{ id: "n", set: { x: 2 } }]);
    expect(shown(session, "n")!.x).toBe(2);
    expect(session.getState().document).toBe(old);

    await soon(() => expect(session.getState().document).not.toBe(old));
    await saved(session);
    for (const board of [stored(), session.getState().document!]) {
      expect(board.get("a")).toMatchObject({ x: 9, y: 1 });
      expect(board.get("n")).toMatchObject({ x: 2 });
      // Deleting wins over a change.
      expect(board.get("b")).toBeUndefined();
    }
    // It asks for whatever there is, not for the old one.
    expect(service.tokens).toEqual(["1", "1"]);
  });

  it("gets it from the device after a reload, too", async () => {
    const session = await opened(open());
    service.isReachable = false;
    service.close(COLLAB_CLOSE.restart);
    move(session, "a", 9);
    await soon(async () => expect(await kept()).toHaveLength(1));
    session.release();
    rewrite([{ id: "a", set: { y: 1 } }]);
    const next = open();
    service.isReachable = true;
    await opened(next);
    await saved(next);
    expect(stored().get("a")).toMatchObject({ x: 9, y: 1 });
  });

  it("is found when the connection comes back", async () => {
    const session = await opened(open());
    service.isReachable = false;
    service.close(COLLAB_CLOSE.restart);
    move(session, "a", 9);
    rewrite();
    service.isReachable = true;
    await soon(() => expect(stored().get("a")!.x).toBe(9));
    await saved(session);
    expect(service.tokens).toEqual(["1", "1:1", "1"]);
  });
});

describe("a right that ends", () => {
  it("turns the board to reading and back", async () => {
    const session = await opened(open());
    const { document } = session.getState();
    service.authorize("readonly");
    await soon(() => expect(session.getState().canEdit).toBe(false));
    expect(session.getState()).toMatchObject({ document, loss: null });
    move(session, "a", 5);
    expect(shown(session, "a")!.x).toBe(0);
    service.authorize("read-write");
    await soon(() => expect(session.getState().canEdit).toBe(true));
    move(session, "a", 5);
    await saved(session);
    expect(stored().get("a")!.x).toBe(5);
  });

  it.each([
    ["told", () => service.authorize("readonly")],
    [
      "told by the end of the connection",
      () => {
        service.scope = "readonly";
        service.close(COLLAB_CLOSE.forbidden);
      },
    ],
  ])("shows what is stored when something is not, %s", async (_, end) => {
    const session = await opened(open());
    service.isStoring = false;
    // What the drawing surface still holds is lost with it, not kept for later.
    session.onCollect(() => move(session, "b", 8));
    move(session, "a", 5);
    await soon(async () => expect(await kept()).toHaveLength(1));
    end();
    await soon(() => expect(session.getState().loss).toBe("read_only"));
    await soon(() => expect(shown(session, "a")!.x).toBe(0));
    expect(shown(session, "b")!.x).toBe(0);
    await saved(session);
    expect(session.getState()).toMatchObject({ canEdit: false, end: null });
    session.dismissLoss();
    expect(session.getState().loss).toBeNull();
  });

  it("leaves nothing behind when the board can no longer be seen", async () => {
    const session = await opened(open());
    service.isStoring = false;
    move(session, "a", 5);
    await soon(async () => expect(await kept()).toHaveLength(1));
    service.close(COLLAB_CLOSE.notFound);
    await soon(() => expect(session.getState().end).toBe("gone"));
    expect(session.getState()).toMatchObject({
      document: null,
      presence: null,
      canEdit: false,
    });
    await soon(async () => expect(await hasChanges("anna")).toBe(false));
  });

  it("closes the boards of a place that is gone", async () => {
    const session = await opened(open());
    await losePages("other");
    expect(session.getState().end).toBeNull();
    await losePages("place");
    expect(session.getState()).toMatchObject({ document: null, end: "gone" });
  });

  it("never sends what one account drew in the name of another", async () => {
    const session = await opened(open());
    service.isReachable = false;
    service.close(COLLAB_CLOSE.restart);
    move(session, "a", 5);
    account = "bert";
    service.isReachable = true;
    await soon(() => expect(session.getState().end).toBe("signed_out"));
    expect(shown(session, "a")!.x).toBe(5);
    account = "anna";
    session.retry();
    await saved(session);
    expect(stored().get("a")!.x).toBe(5);
  });
});

describe("a guest", () => {
  const PATH = "/collab/boards/x/gast/y";
  async function visit() {
    const session = openBoardSession({
      boardId,
      member: null,
      path: PATH,
      origin: "http://service.test",
      WebSocketPolyfill: service.WebSocket,
    });
    sessions.push(session);
    return opened(session);
  }
  const nothingKept = async () => expect(await hasChanges("anna")).toBe(false);

  it("draws without a trace on the device", async () => {
    const stored = vi.spyOn(IDBObjectStore.prototype, "put");
    const session = await visit();
    expect(service.documents).toEqual([`${PATH} ${collabBoardName(boardId)}`]);
    service.isReachable = false;
    service.close(COLLAB_CLOSE.restart);
    move(session, "a", 5);
    // Only in this window, and that is what it says.
    await soon(() => expect(session.getState().save).toBe("failed"));
    // The board comes in a new document meanwhile.
    rewrite();
    service.isReachable = true;
    await saved(session);
    expect(service.documents.length).toBeGreaterThan(1);
    expect(stored).not.toHaveBeenCalled();
    stored.mockRestore();
  });

  it.each([
    ["the service", () => service.close(COLLAB_CLOSE.guestEnded)],
    ["the page", (session: BoardSession) => session.forget()],
  ])("sees nothing any more once %s says so", async (_, end) => {
    const session = await visit();
    service.isStoring = false;
    move(session, "a", 5);
    end(session);
    await soon(() => expect(session.getState().end).toBe("gone"));
    expect(session.getState()).toMatchObject({
      document: null,
      presence: null,
      canEdit: false,
    });
    expect(service.sockets.size).toBe(0);
    await nothingKept();
  });
});

it("goes on with what is stored after a change that is refused", async () => {
  const session = await opened(open());
  service.isStoring = false;
  move(session, "a", 5);
  await soon(() => expect(service.received[0]!.length).toBeGreaterThan(1));
  service.isStoring = true;
  service.close(COLLAB_CLOSE.boardTooLarge);
  await soon(() => expect(session.getState().loss).toBe("too_large"));
  await soon(() => expect(shown(session, "a")!.x).toBe(0));
  move(session, "a", 6);
  await saved(session);
  expect(stored().get("a")!.x).toBe(6);
});
