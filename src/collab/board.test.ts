import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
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
import type { LiveBoardConnection, Position } from "@/lib/boards";
import {
  BoardDocument,
  MAX_COORDINATE,
  type BoardCopy,
  type BoardElement,
  type Patch,
} from "@/lib/boards/format";
import {
  COLLAB_CLOSE,
  COLLAB_SELECTION_MAX,
  collabBoardToken,
  type CollabBoardPresence,
} from "@/lib/pages/collab-protocol";
import { createCollab, type Collab } from "./server";
import { openBoardClient, type BoardClient } from "./test-client";

/**
 * The service with real connections to boards. Sign-in and database are stand-ins, as in
 * server.test.ts.
 */
const ORIGIN = "https://qatlas-one.test";
let board = "";

type StoredBoard = { generation: number; state: Uint8Array; log: Uint8Array[] };
type Who = { accountId: string };
const db = vi.hoisted(() => ({
  boards: {} as Record<string, StoredBoard>,
  /** How often a whole board was read. */
  reads: 0,
  archived: new Set<string>(),
  /** Files nobody sees. */
  hidden: new Set<string>(),
  rights: {} as Record<string, "view" | null | undefined>,
  noHistory: new Set<string>(),
  agents: {} as Record<number, string[]>,
  /** Runs before a change is stored. */
  before: async () => {},
}));
const rightOf = vi.hoisted(() => ({ accountId }: Who, id: string) => {
  const right = accountId in db.rights ? db.rights[accountId]! : "edit";
  return right === "edit" && db.archived.has(id) ? "view" : right;
});
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: async (headers: Headers) => {
    const account = /^account=(\w+)$/.exec(headers.get("cookie") ?? "")![1]!;
    return {
      user: { id: account, name: `Name ${account}` },
      session: { id: account },
    };
  },
}));
vi.mock("@/lib/boards", () => {
  const all = ({ state, log, generation }: StoredBoard) => ({
    revision: log.length,
    generation,
    updates: [state, ...log],
  });
  return {
    checkLiveBoardAccess: async (actor: Who, id: string) => rightOf(actor, id),
    checkLiveBoards: async (connections: LiveBoardConnection[]) =>
      connections.map((it) => ({
        isSignedIn: true,
        workspaceId: "workspace",
        canView: rightOf(it, it.boardId) !== null,
        canEdit: rightOf(it, it.boardId) === "edit",
        canSeeHistory: !db.noHistory.has(it.accountId),
      })),
    readLiveBoardAgentChanges: async (
      _id: string,
      after: number,
      upTo: number,
    ) =>
      Object.entries(db.agents)
        .filter(([revision]) => +revision > after && +revision <= upTo)
        .map(([, elements]) => ({
          elements,
          tokenName: "Nachtlauf",
          accountName: "Name anna",
        })),
    readGuestClients: async () => [],
    readLiveBoard: async (_actor: Who, id: string) => {
      db.reads++;
      return all(db.boards[id]!);
    },
    readLiveBoardChanges: async (_actor: Who, id: string, since: Position) => {
      const stored = db.boards[id]!;
      const { log, generation } = stored;
      return generation === since.generation
        ? {
            revision: log.length,
            generation,
            updates: log.slice(since.revision),
          }
        : all(stored);
    },
    storeLiveBoardChange: async (
      actor: Who,
      id: string,
      copy: BoardCopy,
      at: Position,
      changes: Uint8Array[],
    ) => {
      const joined = copy.join(...changes);
      if (joined.status !== "ok") return { status: joined.status };
      await db.before();
      if (db.archived.has(id)) return { status: "archived" };
      if (rightOf(actor, id) !== "edit") return { status: "forbidden" };
      const { change } = joined;
      const file = change?.newFiles.find((it) => db.hidden.has(it));
      if (file) return { status: "unknown_file", file };
      const { log, generation } = db.boards[id]!;
      if (at.generation !== generation) {
        return { status: "outdated_generation" };
      }
      const missed = log.slice(at.revision);
      copy.follow(missed);
      if (change) log.push(change.update);
      return {
        status: "stored",
        revision: log.length,
        updates: change ? [...missed, change.update] : missed,
      };
    },
  };
});

vi.setConfig({ testTimeout: 20_000 });
const soon = (check: () => void) => vi.waitFor(check, 10_000);
const arrive = () => new Promise((done) => setTimeout(done, 200));

let collab: Collab;
let url: string;
beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", ORIGIN);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  collab = createCollab();
  await new Promise<void>((done) => collab.server.listen(0, done));
  url = `http://127.0.0.1:${(collab.server.address() as AddressInfo).port}`;
});
afterAll(() => collab.stop());

const clients: BoardClient[] = [];
beforeEach(() => {
  db.reads = 0;
  db.archived.clear();
  db.hidden.clear();
  db.rights = { reader: "view", outsider: null };
  db.noHistory = new Set(["reader"]);
  db.agents = {};
  db.before = async () => {};
});
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});

const shape = (id: string, more: object = {}): Patch => {
  const element = { id, type: "rectangle", index: "a0", ...more };
  return { id, set: element, whole: element as BoardElement };
};
const change = (id: string, set: Patch["set"]): Patch => ({ id, set });

function startWith(...elements: Patch[]) {
  board = randomUUID();
  const created = BoardDocument.create(elements.map(({ whole }) => whole!));
  db.boards[board] = { generation: 1, state: created.state(), log: [] };
}
const stored = () => {
  const { state, log } = db.boards[board]!;
  return BoardDocument.load([state, ...log]);
};
const tell = () => {
  const { log, generation } = db.boards[board]!;
  collab.boardChanged(board, log.length, generation);
};
/** As an agent over the API. */
function write(...patches: Patch[]) {
  db.boards[board]!.log.push(stored().edit(patches)!);
  tell();
}
/** As the worker, which nobody hears of until `tell`. */
function rewrite() {
  const { log, generation } = db.boards[board]!;
  const document = stored().rewrite();
  db.boards[board] = {
    generation: generation + 1,
    state: document.state(),
    // Revisions go on.
    log: log.map(() => Uint8Array.of(0, 0)),
  };
}
function open(account: string, token?: string) {
  const headers = { Cookie: `account=${account}`, Origin: ORIGIN };
  const client = openBoardClient(url, board, headers, token);
  clients.push(client);
  return client;
}
async function editing(account: string) {
  const client = open(account);
  await soon(() => expect(client.isSaved()).toBe(true));
  return client;
}

it("joins what two people and an agent change at one element", async () => {
  startWith(shape("a"), shape("b"));
  const [anna, ben, reader] = [
    await editing("anna"),
    await editing("ben"),
    await editing("reader"),
  ];
  for (let n = 1; n <= 20; n++) {
    anna.edit(change("a", { x: n }));
    ben.edit(change("a", { strokeColor: `#0000${n + 10}` }));
    if (n % 5 === 0) write(change("a", { width: n }), shape(`agent${n}`));
    await new Promise((done) => setTimeout(done, 5));
  }
  ben.edit(change("b", null));
  await soon(() => {
    expect(anna.isSaved() && ben.isSaved()).toBe(true);
    for (const { get, ids } of [anna, ben, reader, stored()].map((it) => ({
      get: it.get.bind(it),
      ids: () => [...it.ids()].toSorted(),
    }))) {
      expect(get("a")).toMatchObject({
        x: 20,
        width: 20,
        strokeColor: "#000030",
      });
      expect(ids()).toEqual(["a", "agent10", "agent15", "agent20", "agent5"]);
    }
  });
  expect(db.reads).toBe(1);
});

it("gives back to the author what was removed from a change", async () => {
  startWith(shape("a"));
  const [anna, ben] = [await editing("anna"), await editing("ben")];
  anna.edit(
    change("a", { x: 5, link: "javascript:alert(1)" }),
    shape("b", { link: "javascript:alert(2)" }),
  );
  await soon(() => {
    expect(anna.isSaved()).toBe(true);
    for (const client of [anna, ben, stored()]) {
      expect(client.get("a")).toMatchObject({ x: 5 });
      expect(client.get("a")!.link ?? null).toBeNull();
      expect(client.get("b")).toMatchObject({ type: "rectangle" });
      expect(client.get("b")!.link ?? null).toBeNull();
    }
  });
});

describe("a board that was written anew", () => {
  it("leaves behind who has the old document, without its changes", async () => {
    startWith(shape("a", { x: 1 }));
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    expect(anna.messages).toContainEqual({ type: "generation", generation: 1 });
    // Nobody is told, so the first to notice is who changes something.
    rewrite();
    anna.edit(change("a", { x: 2 }));
    await soon(() => {
      for (const client of [anna, ben]) {
        expect(client.closed).toEqual([COLLAB_CLOSE.generation]);
      }
    });
    expect(anna.isSaved()).toBe(false);
    expect(stored().get("a")).toMatchObject({ x: 1 });

    // An empty document at once gets the new one, while the others are still leaving.
    const anew = await editing("anna");
    expect(anew.generation()).toBe(2);
    anew.edit(change("a", { x: 2 }));
    const ben2 = await editing("ben");
    await soon(() => expect(ben2.get("a")).toMatchObject({ x: 2 }));
    expect(stored().get("a")).toMatchObject({ x: 2 });
    expect(anew.closed).toEqual([]);
  });

  it("ends a quiet connection as soon as it is told", async () => {
    startWith(shape("a"));
    const reader = await editing("reader");
    rewrite();
    tell();
    await soon(() => expect(reader.closed).toEqual([COLLAB_CLOSE.generation]));
  });

  it("takes nothing of what waited meanwhile", async () => {
    startWith(shape("a", { x: 1 }));
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    let go = () => {};
    db.before = () => new Promise((done) => (go = done));
    anna.edit(change("a", { x: 2 }));
    await arrive();
    anna.edit(change("a", { x: 3 }));
    ben.edit(change("a", { x: 4 }));
    await arrive();
    rewrite();
    db.before = async () => {};
    go();
    await soon(() => {
      expect(anna.closed).toEqual([COLLAB_CLOSE.generation]);
      expect(ben.closed).toEqual([COLLAB_CLOSE.generation]);
    });
    expect(anna.isSaved() || ben.isSaved()).toBe(false);
    await arrive();
    expect(stored().get("a")).toMatchObject({ x: 1 });
  });

  it("refuses the old document of who comes back, and gives it nothing", async () => {
    startWith(shape("a", { x: 1 }));
    const before = await editing("anna");
    before.socket.disconnect();
    await soon(() => expect(before.closed).toHaveLength(1));
    before.edit(change("a", { x: 9 }));
    rewrite();
    write(shape("new"));

    const ben = await editing("ben");
    void before.socket.connect();
    await soon(() => expect(before.closed).toHaveLength(2));
    expect(before.closed[1]).toEqual(COLLAB_CLOSE.generation);
    expect(before.ids()).toEqual(["a"]);
    expect(before.isSaved()).toBe(false);
    expect(ben.get("a")).toMatchObject({ x: 1 });
    expect(ben.closed).toEqual([]);
  });

  it("joins what was changed offline when it still has the document", async () => {
    startWith(shape("a", { x: 1 }));
    const anna = await editing("anna");
    anna.socket.disconnect();
    await soon(() => expect(anna.closed).toHaveLength(1));
    anna.edit(change("a", { x: 9 }));
    write(change("a", { y: 5 }));
    void anna.socket.connect();
    await soon(() => expect(anna.get("a")).toMatchObject({ x: 9, y: 5 }));
    await soon(() => expect(anna.isSaved()).toBe(true));
    expect(stored().get("a")).toMatchObject({ x: 9, y: 5 });
  });
});

describe("a change that is refused", () => {
  const file = randomUUID();
  it.each([
    [
      "names a file that is hidden",
      shape("i", { type: "image", customData: { file } }),
      COLLAB_CLOSE.unknownFile,
    ],
    [
      "is no element",
      shape("b", { x: MAX_COORDINATE * 2 }),
      COLLAB_CLOSE.invalidChange,
    ],
  ])("ends only the connection of its author when it %s", async (...it) => {
    const [, patch, close] = it;
    startWith(shape("a"));
    db.hidden.add(file);
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    anna.edit(patch);
    await soon(() => expect(anna.closed).toEqual([close]));
    ben.edit(change("a", { x: 3 }));
    await soon(() => expect(ben.isSaved()).toBe(true));
    expect([...stored().ids()]).toEqual(["a"]);
    expect(ben.ids()).toEqual(["a"]);
    expect(ben.closed).toEqual([]);
  });

  it("does not come from a reader", async () => {
    startWith(shape("a"));
    const [reader, anna] = [await editing("reader"), await editing("anna")];
    reader.edit(change("a", { x: 7 }));
    anna.edit(change("a", { y: 2 }));
    await soon(() => expect(reader.get("a")).toMatchObject({ y: 2 }));
    await arrive();
    expect(reader.isSaved()).toBe(false);
    expect(stored().get("a")).not.toHaveProperty("x");
    expect(anna.get("a")).not.toHaveProperty("x");
  });
});

it("leaves reading when the place is archived, even before anybody tells", async () => {
  startWith(shape("a"));
  const [anna, ben] = [await editing("anna"), await editing("ben")];
  expect(anna.provider.authorizedScope).toBe("read-write");
  db.archived.add(board);
  anna.edit(change("a", { x: 7 }));
  await soon(() => expect(anna.provider.authorizedScope).toBe("readonly"));
  expect(anna.closed).toEqual([]);
  expect(anna.isSaved()).toBe(false);
  expect(stored().get("a")).not.toHaveProperty("x");
  collab.accessChanged("workspace");
  await soon(() => expect(ben.provider.authorizedScope).toBe("readonly"));
});

it.each([
  ["nobody who sees the board", "outsider", "1", COLLAB_CLOSE.notFound],
  ["another format", "anna", "0", COLLAB_CLOSE.format],
  ["another format of a document", "anna", "2:1", COLLAB_CLOSE.format],
  ["an API token", "anna", "bkz_0123456789", COLLAB_CLOSE.format],
  ["another document", "anna", collabBoardToken(1, 5), COLLAB_CLOSE.generation],
])("does not let in %s", async (_, account, token, close) => {
  startWith(shape("a"));
  const client = open(account, token);
  await soon(() => expect(client.closed).toEqual([close]));
  expect(client.ids()).toEqual([]);
});

it("never opens a damaged board as an empty one", async () => {
  startWith(shape("a"));
  const missing = stored();
  missing.edit([shape("b")]);
  const next = missing.edit([change("b", { x: 1 })])!;
  // It builds on a change that is not there.
  db.boards[board]!.log.push(next);
  const anna = open("anna");
  await soon(() => expect(anna.closed[0]).toEqual(COLLAB_CLOSE.later));
  expect(anna.provider.isSynced).toBe(false);
  expect(anna.ids()).toEqual([]);
});

describe("presence", () => {
  const presenceOf = ({ provider }: BoardClient) =>
    [...provider.awareness!.getStates()]
      .filter(([id]) => id !== provider.document.clientID)
      .map(([, state]) => state as CollabBoardPresence);

  it("passes on only pointer and selection, and only of who may edit", async () => {
    startWith(shape("a"));
    const [anna, ben, reader] = [
      await editing("anna"),
      await editing("ben"),
      await editing("reader"),
    ];
    const share = (client: BoardClient, state: object) =>
      client.provider.awareness!.setLocalState({
        cursor: { anchor: { tname: "default" }, head: { tname: "default" } },
        user: { key: "forged", color: "red", kind: "agent", name: "Chefin" },
        name: "Chefin",
        ...state,
      });
    const many = Array.from({ length: 500 }, (_, n) => `e${n}`);
    share(anna, { pointer: { x: 1.5, y: -2, z: 3 }, selection: many });
    await soon(() => {
      const [first] = presenceOf(ben);
      expect(first).toEqual({
        user: {
          key: expect.not.stringMatching("forged"),
          color: expect.stringMatching(/^[a-z]+$/),
          kind: "account",
        },
        pointer: { x: 1.5, y: -2 },
        selection: many.slice(0, COLLAB_SELECTION_MAX),
      });
    });
    share(anna, {
      pointer: { x: MAX_COORDINATE * 2, y: 0 },
      selection: ["a", "no id", 5, { id: "a" }, "__proto__"],
    });
    share(reader, { pointer: { x: 1, y: 1 }, selection: ["a"] });
    await soon(() => {
      const [first, second] = presenceOf(ben).toSorted(
        (a, b) => b.selection.length - a.selection.length,
      );
      expect(first).toMatchObject({ pointer: null, selection: ["a"] });
      expect(second).toMatchObject({ pointer: null, selection: [] });
    });
    // As many as are passed on fit into a message.
    const long = Array.from({ length: COLLAB_SELECTION_MAX }, (_, n) =>
      `${n}`.padStart(64, "x"),
    );
    anna.provider.awareness!.setLocalState({
      pointer: { x: 1, y: 1 },
      selection: long,
    });
    await soon(() =>
      expect(presenceOf(ben).map((it) => it.selection)).toContainEqual(long),
    );
  });

  it("tells which elements an agent changes, by name only who may see it", async () => {
    startWith(shape("a"));
    const [anna, reader] = [await editing("anna"), await editing("reader")];
    db.agents[1] = ["a"];
    write(change("a", { x: 1 }));
    const told = ({ messages }: BoardClient) =>
      messages.filter(({ type }) => type === "agent");
    const agent = { type: "agent", elements: ["a"] };
    await soon(() => {
      expect(told(anna)).toEqual([
        { ...agent, by: { tokenName: "Nachtlauf", name: "Name anna" } },
      ]);
      expect(told(reader)).toEqual([{ ...agent, by: null }]);
    });
    expect(anna.messages).toContainEqual(
      expect.objectContaining({ type: "names" }),
    );
    expect(reader.messages.map(({ type }) => type)).not.toContain("names");
  });
});

it("ends a connection that sends something else than elements", async () => {
  startWith(shape("a"));
  const anna = await editing("anna");
  anna.provider.document.getMap("other").set("a", "b");
  await soon(() => expect(anna.closed).toEqual([COLLAB_CLOSE.invalidChange]));
});
