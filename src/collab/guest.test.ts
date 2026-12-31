import { randomBytes, randomUUID } from "node:crypto";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import * as encoding from "lib0/encoding";
import { writeSyncStep1, writeUpdate } from "y-protocols/sync";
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
import * as Y from "yjs";
import type { LiveBoardConnection, Position } from "@/lib/boards";
import {
  BoardDocument,
  type BoardCopy,
  type BoardElement,
  type Patch,
} from "@/lib/boards/format";
import { slowUpdate } from "@/lib/boards/format/test-board";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import {
  COLLAB_CLOSE,
  collabBoardName,
  collabTaskName,
  collabGuestPath,
  type CollabBoardPresence,
} from "@/lib/pages/collab-protocol";
import { isFullFor, type Guest } from "./guests";
import { createCollab, type Collab } from "./server";
import {
  openBoardClient,
  openGuestClient,
  type BoardClient,
  type GuestClient,
} from "./test-client";

/**
 * The service with real connections of guests beside members. Sign-in and database are stand-ins, as
 * in board.test.ts.
 */
const ORIGIN = "https://qatlas-one.test";
const ANNA = "11111111-aaaa-4aaa-8aaa-111111111111";
const board = { id: "", link: "" };

type Session = {
  id: string;
  linkId: string;
  boardId: string;
  workspaceId: string;
  name: string;
  canDraw: boolean;
  expiresAt: string;
};
const db = vi.hoisted(() => ({
  state: new Uint8Array() as Uint8Array,
  log: [] as Uint8Array[],
  generation: 1,
  /** Under which client IDs guests have drawn in this generation. */
  clients: [] as { client: number; guestId: string }[],
  /** How often reading the board fails from now on. */
  failures: 0,
  refusals: {} as Record<string, number>,
  /** What trying out a change of a guest takes longer. */
  busyMs: 0,
  guests: {} as Record<string, Session>,
  /** Files that are not for this guest. */
  hidden: new Set<string>(),
  isSilent: false,
}));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: async (headers: Headers) => {
    const account = /account=([\w-]+)/.exec(headers.get("cookie") ?? "")?.[1];
    return account
      ? {
          user: {
            id: account,
            name: "Anna Adler",
            email: "mail-of-anna",
            image: "/bild-von-anna",
          },
          session: { id: account },
        }
      : null;
  },
}));
vi.mock("@/lib/boards", async () => {
  const { GUEST_LIMITS } = await import("@/lib/boards/guest-rules");
  const content = () => ({
    revision: db.log.length,
    generation: db.generation,
    updates: [db.state, ...db.log],
  });
  const read = () => {
    if (db.failures === 0) return content();
    db.failures--;
    throw new Error("no answer");
  };
  const since = ({ revision, generation }: Position) =>
    generation === db.generation
      ? { ...content(), updates: db.log.slice(revision) }
      : content();
  const store = (
    copy: BoardCopy,
    { revision, generation }: Position,
    joined: ReturnType<BoardCopy["join"]>,
  ) => {
    if (joined.status !== "ok") return { status: joined.status };
    if (generation !== db.generation) return { status: "outdated_generation" };
    const { change } = joined;
    const file = change?.newFiles.find((it) => db.hidden.has(it));
    if (file) return { status: "unknown_file", file };
    const missed = db.log.slice(revision);
    copy.follow(missed);
    if (change) db.log.push(change.update);
    const updates = change ? [...missed, change.update] : missed;
    return { status: "stored", revision: db.log.length, updates };
  };
  const open = (session: string) => {
    const guest = db.guests[session];
    return guest && Date.parse(guest.expiresAt) > Date.now() ? guest : null;
  };
  return {
    checkLiveBoardAccess: async () => "edit",
    checkLiveBoards: async (all: LiveBoardConnection[]) =>
      all.map(() => ({
        isSignedIn: true,
        workspaceId: "workspace",
        canView: true,
        canEdit: true,
        canSeeHistory: true,
      })),
    readLiveBoardAgentChanges: async () => [
      { elements: ["a"], tokenName: "Nachtlauf", accountName: "Anna Adler" },
    ],
    readLiveBoard: async () => read(),
    readGuestClients: async () => [...db.clients],
    refuseGuest: async (session: string) => {
      db.refusals[session] = (db.refusals[session] ?? 0) + 1;
      if (db.refusals[session] < GUEST_LIMITS.refusals) return false;
      delete db.guests[session];
      return true;
    },
    readLiveBoardChanges: async (_: object, _id: string, at: Position) =>
      since(at),
    storeLiveBoardChange: async (
      _: object,
      _id: string,
      copy: BoardCopy,
      at: Position,
      changes: Uint8Array[],
    ) => store(copy, at, copy.join(...changes)),
    getGuest: async (session: string) => open(session),
    checkLiveGuests: async (sessions: string[]) => {
      if (db.isSilent) await new Promise(() => {});
      return sessions.map(open);
    },
    readGuestBoard: async (session: string) => open(session) && read(),
    readGuestBoardChanges: async (session: string, at: Position) =>
      open(session) && since(at),
    storeGuestBoardChange: async (
      session: string,
      copy: BoardCopy,
      at: Position,
      changes: Uint8Array[],
      mayUse: (client: number) => boolean,
    ) => {
      const isRefused = (link: string) => link.startsWith("/");
      const joined = copy.joinAsGuest(changes, { mayUse, isRefused });
      copy.busyMs += db.busyMs;
      const guest = open(session);
      if (!guest) return { status: "ended" };
      if (!guest.canDraw) return { status: "view_only" };
      const result = store(copy, at, joined);
      if (result.status === "stored" && joined.status === "ok") {
        for (const client of joined.clients) {
          if (db.clients.some((it) => it.client === client)) continue;
          db.clients.push({ client, guestId: guest.id });
        }
      }
      return result;
    },
  };
});

vi.setConfig({ testTimeout: 20_000 });
const soon = (check: () => void) => vi.waitFor(check, 10_000);
const arrive = () => new Promise((done) => setTimeout(done, 200));

let collab: Collab;
let url: string;
const logged: string[] = [];
beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", ORIGIN);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation((line) => logged.push(line));
  collab = createCollab();
  await new Promise<void>((done) => collab.server.listen(0, done));
  url = `http://127.0.0.1:${(collab.server.address() as AddressInfo).port}`;
});
afterAll(() => collab.stop());

const clients: { destroy: () => void }[] = [];
beforeEach(() => {
  board.id = randomUUID();
  board.link = randomUUID();
  db.state = BoardDocument.create([shape("a").whole!]).state();
  db.log = [];
  db.generation = 1;
  db.clients = [];
  db.failures = 0;
  db.refusals = {};
  db.busyMs = 0;
  db.guests = {};
  db.hidden.clear();
  db.isSilent = false;
});
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  // Neither what a guest signs in with nor what it is called.
  expect(logged.join("\n")).not.toMatch(/qatlas-one-gast|Gast Gustav/);
  for (const session of Object.keys(db.guests)) {
    expect(logged.join("\n")).not.toContain(session);
  }
});

const shape = (id: string, more: object = {}): Patch => {
  const element = { id, type: "rectangle", index: "a0", ...more };
  return { id, set: element, whole: element as BoardElement };
};
const stored = () => BoardDocument.load([db.state, ...db.log]);
const cookieOf = (session: string) => `qatlas-one-gast=${session}`;

/** Somebody who came through the link, as the routes below /g/ make it. */
function enter(more: Partial<Session> = {}) {
  const session = randomBytes(32).toString("base64url");
  db.guests[session] = {
    id: randomUUID(),
    linkId: board.link,
    boardId: board.id,
    workspaceId: "workspace",
    name: "Gast Gustav",
    canDraw: true,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...more,
  };
  return session;
}
function openAsGuest(
  Cookie: string,
  at = { boardId: board.id, linkId: board.link },
  token?: string,
) {
  const client = openGuestClient(url, at, { Cookie, Origin: ORIGIN }, token);
  clients.push(client);
  return client;
}
function openAsMember(Cookie = `account=${ANNA}`) {
  const headers = { Cookie, Origin: ORIGIN };
  const client = openBoardClient(url, board.id, headers);
  clients.push(client);
  return client;
}
async function ready<T extends BoardClient>(client: T) {
  await soon(() => expect(client.isSaved()).toBe(true));
  return client;
}
const drawing = (session = enter()): Promise<GuestClient> =>
  ready(openAsGuest(cookieOf(session)));
const endedWith = (client: BoardClient, close: object) =>
  soon(() => expect(client.closed).toEqual([close]));
const presenceOf = ({ provider }: BoardClient) =>
  [...provider.awareness!.getStates()]
    .filter(([id]) => id !== provider.document.clientID)
    .map(([, state]) => state as CollabBoardPresence);
const namesIn = ({ messages }: BoardClient) =>
  Object.assign(
    {},
    ...messages.map((it) => (it.type === "names" ? it.names : {})),
  ) as Record<string, string>;

describe("a guest beside a member", () => {
  it("draws on the same board", async () => {
    const [member, guest] = [await ready(openAsMember()), await drawing()];
    guest.edit(shape("g"));
    member.edit(shape("m"));
    await soon(() => {
      expect(member.isSaved() && guest.isSaved()).toBe(true);
      for (const client of [member, guest]) {
        expect(client.ids()).toEqual(["a", "g", "m"]);
      }
    });
    expect([...stored().ids()].toSorted()).toEqual(["a", "g", "m"]);
  });

  it("goes on without one, also with what others store elsewhere", async () => {
    const guest = await drawing();
    db.log.push(stored().edit([shape("api")])!);
    collab.boardChanged(board.id, 1, 1);
    await soon(() => expect(guest.ids()).toEqual(["a", "api"]));
  });

  it("is told apart by the service, and gets of others only their name", async () => {
    const [member, guest] = [await ready(openAsMember()), await drawing()];
    const forged = {
      user: { key: "forged", color: "red", kind: "account", name: "Chefin" },
      pointer: { x: 1, y: 2 },
      selection: ["a"],
      name: "Chefin",
      image: "/bild",
    };
    for (const client of [member, guest]) {
      client.provider.awareness!.setLocalState(forged);
    }
    const state = (kind: string) => ({
      user: {
        key: expect.stringMatching(/^[\w-]{12}$/),
        color: expect.stringMatching(/^[a-z]+$/),
        kind,
      },
      pointer: { x: 1, y: 2 },
      selection: ["a"],
    });
    await soon(() => {
      expect(presenceOf(member)).toEqual([state("guest")]);
      expect(presenceOf(guest)).toEqual([state("account")]);
    });
    await soon(() => {
      const [of] = presenceOf(member);
      expect(namesIn(member)[of!.user.key]).toBe("Gast Gustav");
    });
    const [of] = presenceOf(guest);
    expect(namesIn(guest)).toEqual({ [of!.user.key]: "Anna Adler" });
    // An agent, but neither which one nor whose.
    db.log.push(stored().edit([{ id: "a", set: { x: 1 } }])!);
    collab.boardChanged(board.id, 1, 1);
    await soon(() =>
      expect(guest.messages.filter(({ type }) => type === "agent")).toEqual([
        { type: "agent", elements: ["a"], by: null },
      ]),
    );
    const { key } = of!.user;
    for (const secret of [
      ANNA,
      "qatlas-one.test",
      "bild",
      "Nachtlauf",
      "Chefin",
    ]) {
      expect(guest.received()).not.toContain(secret);
    }
    expect(guest.received()).toContain("Anna Adler");

    // It counts for one connection.
    member.destroy();
    await soon(() => expect(presenceOf(guest)).toEqual([]));
    const back = await ready(openAsMember());
    back.provider.awareness!.setLocalState(forged);
    await soon(() => expect(presenceOf(guest)).toHaveLength(1));
    expect(presenceOf(guest)[0]!.user.key).not.toBe(key);
  });

  it("passes on nothing that a browser tells the others by itself", async () => {
    const [member, guest] = [await ready(openAsMember()), await drawing()];
    const before = member.messages.length;
    guest.provider.sendStateless(
      JSON.stringify({ type: "names", replace: true, names: {} }),
    );
    await arrive();
    expect(member.messages).toHaveLength(before);
    expect(guest.closed).toEqual([]);
    // Of the protocol: the one for other servers that hands a message to everybody.
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, collabBoardName(board.id));
    encoding.writeVarUint(encoder, 6);
    encoding.writeVarString(encoder, '{"type":"names"}');
    guest.socket.webSocket!.send(encoding.toUint8Array(encoder));
    await soon(() => expect(guest.closed.length).toBeGreaterThan(0));
    await arrive();
    // It comes back by itself, and the service says who that is.
    for (const message of member.messages.slice(before)) {
      expect(message).toMatchObject({ type: "names", replace: false });
    }
  });
});

describe("who is let in", () => {
  it("is a guest with the cookie for this link alone", async () => {
    const session = enter();
    const elsewhere = { boardId: randomUUID(), linkId: randomUUID() };
    const ofOther = enter(elsewhere);
    const over = enter({ expiresAt: new Date(Date.now() - 1).toISOString() });
    const here = { boardId: board.id, linkId: board.link };
    for (const [cookie, at] of [
      ["", here],
      // Somebody who is signed in to the app.
      [`account=${ANNA}`, here],
      [cookieOf(randomBytes(32).toString("base64url")), here],
      [cookieOf(over), here],
      [cookieOf(ofOther), here],
      [cookieOf(session), elsewhere],
      [cookieOf(session), { ...here, linkId: elsewhere.linkId }],
      [cookieOf(session), { ...here, boardId: elsewhere.boardId }],
    ] as const) {
      const client = openAsGuest(cookie, at);
      await endedWith(client, COLLAB_CLOSE.guestEnded);
      expect(client.ids()).toEqual([]);
      expect(client.messages).toEqual([]);
    }
    const old = openAsGuest(cookieOf(session), here, "0");
    await endedWith(old, COLLAB_CLOSE.format);
  });

  it("is never a guest on the address for members, nor the other way round", async () => {
    const session = enter();
    const asMember = openAsMember(cookieOf(session));
    await endedWith(asMember, COLLAB_CLOSE.unauthenticated);
    // Signed in as well, it is still the guest.
    const guest = await ready(
      openAsGuest(`account=${ANNA}; ${cookieOf(session)}`),
    );
    const member = await ready(openAsMember());
    guest.provider.awareness!.setLocalState({ selection: [] });
    await soon(() =>
      expect(presenceOf(member)).toMatchObject([{ user: { kind: "guest" } }]),
    );
    expect(Object.values(namesIn(member))).toContain("Gast Gustav");
  });

  it.each([
    ["another board", () => collabBoardName(randomUUID())],
    ["a page", () => randomUUID()],
    ["the description of a task", () => collabTaskName(randomUUID())],
  ])("opens nothing for %s on the same connection", async (_, nameOf) => {
    const guest = await drawing();
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, nameOf());
    // Signs in to it.
    for (const byte of [2, 0]) encoding.writeVarUint(encoder, byte);
    encoding.writeVarString(encoder, "1");
    guest.socket.webSocket!.send(encoding.toUint8Array(encoder));
    await endedWith(guest, COLLAB_CLOSE.notFound);
  });

  it("is limited without members losing a place", () => {
    const guest = (more: Partial<Guest> = {}): Guest => ({
      id: "g",
      session: randomUUID(),
      name: "G",
      linkId: "link",
      boardId: "board",
      workspaceId: "w",
      ip: randomUUID(),
      ...more,
    });
    const many = (count: number, make: (n: number) => Partial<Guest>) =>
      Array.from({ length: count }, (_, n) => guest(make(n)));
    const link = many(GUEST_LIMITS.guestsAtOnce, () => ({}));
    expect(isFullFor(guest(), link.slice(1))).toBe(false);
    expect(isFullFor(guest(), link)).toBe(true);
    expect(isFullFor(guest({ linkId: "other" }), link)).toBe(false);
    // Another tab of somebody who is there.
    expect(isFullFor(link[0]!, link)).toBe(false);
    const { sessionConnections, boardConnections, addressConnections } =
      GUEST_LIMITS;
    const tabs = many(sessionConnections, () => ({ session: "s" }));
    expect(isFullFor(guest({ session: "s" }), tabs)).toBe(true);
    expect(isFullFor(guest(), tabs)).toBe(false);
    const apart = (n: number) => ({ linkId: `${n}`, boardId: `${n}` });
    const onBoard = many(boardConnections, (n) => ({ linkId: `${n}` }));
    expect(isFullFor(guest({ linkId: "x" }), onBoard)).toBe(true);
    const office = many(addressConnections, (n) => ({ ...apart(n), ip: "1" }));
    expect(isFullFor(guest({ ip: "1" }), office)).toBe(true);
    expect(isFullFor(guest(), office)).toBe(false);
    // Nobody knows whether they are one.
    const unknown = office.map((it) => ({ ...it, ip: "no-trusted-ip" }));
    expect(isFullFor(guest({ ip: "no-trusted-ip" }), unknown)).toBe(false);
    const all = many(GUEST_LIMITS.connections, apart);
    expect(isFullFor(guest(), all)).toBe(true);
  });
});

describe("what a guest may do", () => {
  it("is only looking with such a link, and follows it in both directions", async () => {
    const session = enter({ canDraw: false });
    const [guest, member] = [
      await drawing(session),
      await ready(openAsMember()),
    ];
    expect(guest.provider.authorizedScope).toBe("readonly");
    guest.edit(shape("no"));
    guest.provider.awareness!.setLocalState({
      pointer: { x: 1, y: 1 },
      selection: ["a"],
    });
    await soon(() =>
      expect(presenceOf(member)).toMatchObject([
        { pointer: null, selection: [] },
      ]),
    );
    await arrive();
    expect(guest.isSaved()).toBe(false);
    expect(db.log).toEqual([]);

    const other = await drawing(enter({ canDraw: false }));
    for (const it of Object.values(db.guests)) it.canDraw = true;
    collab.accessChanged("workspace");
    await soon(() => expect(other.provider.authorizedScope).toBe("read-write"));
    other.edit(shape("yes"));
    await ready(other);
    expect(stored().get("yes")).toBeDefined();

    // Nobody tells, so the first to notice is who draws.
    for (const it of Object.values(db.guests)) it.canDraw = false;
    other.edit(shape("late"));
    await soon(() => expect(other.provider.authorizedScope).toBe("readonly"));
    expect(other.closed).toEqual([]);
    expect(other.isSaved()).toBe(false);
    expect(stored().get("late")).toBeUndefined();
  });

  it("ends with a file of somebody else, for its author alone", async () => {
    const file = randomUUID();
    db.hidden.add(file);
    const [guest, member] = [await drawing(), await ready(openAsMember())];
    guest.edit(shape("i", { type: "image", customData: { file } }));
    await endedWith(guest, COLLAB_CLOSE.unknownFile);
    expect(db.log).toEqual([]);
    expect(member.closed).toEqual([]);
  });
});

describe("the end", () => {
  it("comes at once when it is told, and nothing passes after it", async () => {
    const session = enter();
    const [guest, member] = [
      await drawing(session),
      await ready(openAsMember()),
    ];
    guest.provider.awareness!.setLocalState({ selection: ["a"] });
    await soon(() => expect(presenceOf(member)).toHaveLength(1));
    delete db.guests[session];
    collab.accessChanged("workspace");
    member.edit(shape("later"));
    guest.edit(shape("no"));
    await endedWith(guest, COLLAB_CLOSE.guestEnded);
    await ready(member);
    await soon(() => expect(presenceOf(member)).toEqual([]));
    expect(member.ids()).toEqual(["a", "later"]);
    expect(guest.ids()).not.toContain("later");
    expect(guest.received()).not.toContain("later");
    expect(member.closed).toEqual([]);
  });

  it("comes by the clock while the database is silent", async () => {
    const ends = Date.now() + 1_500;
    const session = enter({ expiresAt: new Date(ends).toISOString() });
    const guest = await drawing(session);
    db.isSilent = true;
    await endedWith(guest, COLLAB_CLOSE.guestEnded);
    expect(Date.now() - ends).toBeLessThan(1_000);
    expect(Date.now()).toBeGreaterThanOrEqual(ends);
  });

  it("is noticed by the change itself when nobody tells", async () => {
    const session = enter();
    const guest = await drawing(session);
    delete db.guests[session];
    guest.edit(shape("no"));
    await endedWith(guest, COLLAB_CLOSE.guestEnded);
    expect(db.log).toEqual([]);
  });
});

/** As the worker does it, and whoever makes a link. */
function rewrite() {
  const document = stored().rewrite();
  // Revisions go on.
  db.log = db.log.map(() => Uint8Array.of(0, 0));
  db.state = document.state();
  db.generation++;
  db.clients = [];
  collab.boardChanged(board.id, db.log.length, db.generation);
}
const clientOf = ({ provider }: BoardClient) => provider.document.clientID;

describe("drawing goes on", () => {
  it("for a tab that comes back with what is not confirmed, also after the service has started anew", async () => {
    const session = enter();
    const guest = await drawing(session);
    guest.edit(shape("g"));
    await ready(guest);
    guest.socket.disconnect();
    await soon(() => expect(guest.closed).toHaveLength(1));
    guest.edit({ id: "g", set: { x: 5 } });
    // Nobody has the board open, so the service forgets what it knew of it.
    await arrive();
    void guest.socket.connect();
    await soon(() => expect(stored().get("g")).toMatchObject({ x: 5 }));
    await ready(guest);
    guest.edit({ id: "g", set: null }, shape("h"));
    await ready(guest);
    expect(guest.closed).toHaveLength(1);
    expect([...stored().ids()].toSorted()).toEqual(["a", "h"]);
  });

  it("in two tabs of a session, with a whole drawing pasted", async () => {
    const session = enter();
    const [one, two] = [await drawing(session), await drawing(session)];
    one.edit(...Array.from({ length: 500 }, (_, n) => shape(`p${n}`)));
    for (let n = 0; n < 20; n++) {
      one.edit({ id: "a", set: { x: n } });
      two.edit({ id: "a", set: { y: n } });
      await new Promise((done) => setTimeout(done, 5));
    }
    await ready(one);
    await ready(two);
    expect(stored().size).toBe(501);
    expect(stored().get("a")).toMatchObject({ x: 19, y: 19 });
    expect([one.closed, two.closed]).toEqual([[], []]);
    expect(new Set(db.clients.map(({ client }) => client))).toEqual(
      new Set([clientOf(one), clientOf(two)]),
    );
  });

  it("in the new document when the board is written anew", async () => {
    const session = enter();
    const guest = await drawing(session);
    guest.edit(shape("g"));
    await ready(guest);
    rewrite();
    await endedWith(guest, COLLAB_CLOSE.generation);
    const again = await drawing(session);
    again.edit({ id: "g", set: { x: 3 } });
    await ready(again);
    expect(stored().get("g")).toMatchObject({ x: 3 });
  });
});

describe("the client IDs of Yjs", () => {
  /** A browser that has this client ID and says so. */
  function saidBy<T extends BoardClient>(client: T, id: number): T {
    const awareness = client.provider.awareness!;
    client.provider.document.clientID = id;
    awareness.clientID = id;
    // The first state of an awareness is never taken over.
    awareness.setLocalState({});
    awareness.setLocalState({ selection: ["a"] });
    return client;
  }

  it("of a member stay with the member, who was only looking and is away for a moment", async () => {
    const [member, guest] = [await ready(openAsMember()), await drawing()];
    member.provider.awareness!.setLocalState({ selection: [] });
    await soon(() => expect(presenceOf(guest)).toHaveLength(1));
    member.socket.disconnect();
    await soon(() => expect(presenceOf(guest)).toEqual([]));

    const other = saidBy(openAsGuest(cookieOf(enter())), clientOf(member));
    await endedWith(other, COLLAB_CLOSE.generation);
    expect(presenceOf(guest)).toEqual([]);

    member.edit({ id: "a", set: { x: 7 } });
    void member.socket.connect();
    await soon(() => expect(stored().get("a")).toMatchObject({ x: 7 }));
    await soon(() => expect(guest.get("a")).toMatchObject({ x: 7 }));
    expect(guest.closed).toEqual([]);
  });

  it("are not taken for a change either, and trying it ends the session", async () => {
    const member = await ready(openAsMember());
    member.edit(shape("m"));
    await ready(member);
    const session = enter();
    for (let n = 1; n <= GUEST_LIMITS.refusals; n++) {
      const guest = await drawing(session);
      guest.provider.document.clientID = clientOf(member);
      guest.edit({ id: "m", set: { x: n } });
      const isOver = n === GUEST_LIMITS.refusals;
      await endedWith(
        guest,
        isOver ? COLLAB_CLOSE.guestEnded : COLLAB_CLOSE.invalidChange,
      );
    }
    await endedWith(openAsGuest(cookieOf(session)), COLLAB_CLOSE.guestEnded);
    member.edit({ id: "m", set: { x: 40 } });
    await ready(member);
    expect(stored().get("m")).toMatchObject({ x: 40 });
    expect(member.closed).toEqual([]);
  });

  it("send a member who has one of a guest into a new document, with nothing lost", async () => {
    db.clients = [{ client: 4711, guestId: randomUUID() }];
    const member = saidBy(openAsMember(), 4711);
    member.edit(shape("m"));
    await endedWith(member, COLLAB_CLOSE.generation);
    expect(member.isSaved()).toBe(false);
    expect(db.log).toEqual([]);
  });
});

/** Speaks the protocol by itself, and reads only when told to. */
async function openRaw(session = enter(), at = url) {
  const path = collabGuestPath(board.id, board.link);
  const socket = await new Promise<import("node:net").Socket>((done) => {
    const headers = {
      Cookie: cookieOf(session),
      Origin: ORIGIN,
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
    };
    const asking = request(at + path, { headers });
    asking.on("upgrade", (_, socket) => done(socket as never));
    asking.end();
  });
  let bytes = 0;
  let isClosed = false;
  socket.on("data", ({ length }) => (bytes += length));
  socket.on("close", () => (isClosed = true));
  socket.on("error", () => {});
  clients.push({ destroy: () => socket.destroy() });
  function send(write: (encoder: encoding.Encoder) => void) {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, collabBoardName(board.id));
    write(encoder);
    const payload = encoding.toUint8Array(encoder);
    const length = Buffer.alloc(8);
    length.writeUInt32BE(payload.length, 4);
    // A key of zeros leaves the message as it is.
    const head = [0x82, 0x80 | 127, ...length, 0, 0, 0, 0];
    socket.write(Buffer.concat([Uint8Array.from(head), payload]));
  }
  send((encoder) => {
    for (const byte of [2, 0]) encoding.writeVarUint(encoder, byte);
    encoding.writeVarString(encoder, "1");
  });
  await soon(() => expect(bytes).toBeGreaterThan(100));
  return {
    socket,
    send,
    askForAll: () =>
      send((encoder) => {
        encoding.writeVarUint(encoder, 0);
        writeSyncStep1(encoder, new Y.Doc());
      }),
    received: () => bytes,
    isClosed: () => isClosed,
  };
}

describe("a connection that asks for more than a browser does", () => {
  const large = () =>
    BoardDocument.create(
      Array.from(
        { length: 100 },
        (_, n) => shape(`s${n}`, { text: "x".repeat(10_000) }).whole!,
      ),
    ).state();

  it("gets the whole board only so often", async () => {
    const raw = await openRaw(enter({ canDraw: false }));
    // More often than a browser ever does.
    for (let n = 0; n < 5; n++) raw.askForAll();
    await arrive();
    expect(raw.isClosed()).toBe(false);
    for (let n = 0; n < 20; n++) raw.askForAll();
    await soon(() => expect(raw.isClosed()).toBe(true));
  });

  it("is ended when it does not take what it asked for", async () => {
    db.state = large();
    const raw = await openRaw(enter({ canDraw: false }));
    raw.socket.pause();
    const member = await ready(openAsMember());
    for (let n = 0; n < 15; n++) raw.askForAll();
    await arrive();
    raw.socket.resume();
    await soon(() => expect(raw.isClosed()).toBe(true));
    expect(raw.received()).toBeLessThan(10 * db.state.length);
    expect(member.closed).toEqual([]);
  });

  it("is ended when others draw more than it takes", async () => {
    const small = createCollab({ unsent: 3_000_000 });
    await new Promise<void>((done) => small.server.listen(0, done));
    const { port } = small.server.address() as AddressInfo;
    try {
      const raw = await openRaw(enter(), `http://127.0.0.1:${port}`);
      raw.socket.pause();
      const headers = { Cookie: `account=${ANNA}`, Origin: ORIGIN };
      const member = await ready(
        openBoardClient(`http://127.0.0.1:${port}`, board.id, headers),
      );
      clients.push(member);
      const count = 60;
      for (let n = 0; n < count; n++) {
        member.edit(shape(`m${n}`, { text: `${n}`.repeat(100_000) }));
        await ready(member);
      }
      raw.socket.resume();
      await soon(() => expect(raw.isClosed()).toBe(true));
      expect(raw.received()).toBeLessThan((count * 200_000) / 2 + 6_000_000);
      expect(member.closed).toEqual([]);
    } finally {
      await small.stop();
    }
  });
});

it("opens the board for members although it failed for a guest who stays", async () => {
  db.failures = 1;
  const session = enter();
  const silent = new WebSocket(
    url.replace("http", "ws") + collabGuestPath(board.id, board.link),
    { headers: { Cookie: cookieOf(session), Origin: ORIGIN } } as never,
  );
  clients.push({ destroy: () => silent.close() });
  let code = 0;
  silent.onclose = (event) => (code = event.code);
  await new Promise((done) => (silent.onopen = done));
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, collabBoardName(board.id));
  for (const byte of [2, 0]) encoding.writeVarUint(encoder, byte);
  encoding.writeVarString(encoder, "1");
  silent.send(encoding.toUint8Array(encoder));
  await soon(() => expect(db.failures).toBe(0));
  await soon(() => expect(code).toBe(COLLAB_CLOSE.later.code));
  const member = await ready(openAsMember());
  expect(member.ids()).toEqual(["a"]);
  expect(member.closed).toEqual([]);
});

it("gives up soon on a change that takes long", async () => {
  const [member, raw] = [await ready(openAsMember()), await openRaw()];
  const update = slowUpdate(db.state, "a");
  const since = performance.now();
  raw.send((encoder) => {
    encoding.writeVarUint(encoder, 0);
    writeUpdate(encoder, update);
  });
  await soon(() => expect(Object.values(db.refusals)).toEqual([1]));
  expect(performance.now() - since).toBeLessThan(3 * GUEST_LIMITS.changeMs);
  member.edit(shape("m"));
  await ready(member);
  expect(stored().get("m")).toBeDefined();
});

it("lets members go first after a change of a guest that took long", async () => {
  const member = await ready(openAsMember());
  const [one, two, three] = [await drawing(), await drawing(), await drawing()];
  db.busyMs = 200;
  const since = performance.now();
  one.edit(shape("one"));
  await ready(one);
  two.edit(shape("two"));
  three.edit(shape("three"));
  member.edit(shape("m"));
  await ready(member);
  expect([...stored().ids()].toSorted()).toEqual(["a", "m", "one"]);
  await ready(two);
  await ready(three);
  // Neither do those who have waited go together.
  expect(performance.now() - since).toBeGreaterThan(
    0.9 * 2 * (db.busyMs / GUEST_LIMITS.busyShare),
  );
  expect([two.closed, three.closed]).toEqual([[], []]);
});
