import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { get } from "node:http";
import { connect, type AddressInfo } from "node:net";
import * as encoding from "lib0/encoding";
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
import {
  COLLAB_CLOSE,
  COLLAB_SIGN_IN_MAX_BYTES,
  collabPath,
  type CollabMessage,
  type CollabPresence,
} from "@/lib/pages/collab-protocol";
import type { PageCopy } from "@/lib/pages/collab/copy";
import { createRandom } from "@/lib/pages/format/random-page";
import { createTypes, FRAGMENT, loadDoc } from "@/lib/pages/collab/state";
import type { LiveConnection } from "@/lib/pages";
import { SESSION_CHECKS } from "@/lib/rate-limit/clients";
import { createCollab, type Collab } from "./server";
import { PageProvider, PageSocket } from "@/app/_ui/editor/page-provider";
import { openClient, type TestClient } from "./test-client";
import { FORMAT_VERSION } from "@/lib/pages/format/types";

/**
 * The service with real connections. Only sign-in and database are stand-ins: a list of changes per
 * page, stored like storeLiveChange does it.
 */
const ORIGIN = "https://qatlas-one.test";
/** Another one for each test, the service may still have the one before open. */
let page = "";

const stored = vi.hoisted(() => ({
  pages: {} as Record<string, Uint8Array[]>,
  isLocked: false,
  /** Accounts that a restriction keeps from writing. */
  excluded: [] as string[],
  /** Runs before a change is stored. */
  before: async () => {},
  /** What was asked to be stored: by whom, and how many changes together. */
  calls: [] as [account: string, changes: number][],
  /** Runs before it is answered what connections may do. */
  beforeCheck: async () => {},
  /** Accounts that may not do everything. */
  rights: {} as Record<string, "view" | null | undefined>,
  signedOut: new Set<string>(),
  /** Accounts that may not see the history. */
  noHistory: new Set<string>(),
  /** By revision: what an agent changed in it. */
  agents: {} as Record<number, string[]>,
}));
const accessOf = vi.hoisted(() => (account: string): "edit" | "view" | null => {
  const right = stored.rights[account];
  return right === undefined ? "edit" : right;
});
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: async (headers: Headers) => {
    const account = /^account=(\w+)$/.exec(headers.get("cookie") ?? "")?.[1];
    return account && !stored.signedOut.has(account)
      ? {
          user: { id: account, name: `Name ${account}` },
          session: { id: account },
        }
      : null;
  },
}));
vi.mock("@/lib/pages", () => ({
  checkLiveAccess: async ({ accountId }: { accountId: string }) =>
    accessOf(accountId),
  checkLiveConnections: async (connections: LiveConnection[]) => {
    await stored.beforeCheck();
    return connections.map(({ accountId, sessionId }) => ({
      isSignedIn: !stored.signedOut.has(sessionId),
      workspaceId: "workspace",
      canView: accessOf(accountId) !== null,
      canEdit:
        accessOf(accountId) === "edit" &&
        !stored.isLocked &&
        !stored.excluded.includes(accountId),
      canSeeHistory: !stored.noHistory.has(accountId),
      protection: stored.isLocked
        ? "locked"
        : stored.excluded.length > 0
          ? "restricted"
          : "none",
    }));
  },
  readLiveAgentChanges: async (_id: string, after: number, upTo: number) =>
    Object.entries(stored.agents)
      .filter(([revision]) => +revision > after && +revision <= upTo)
      .map(([, blocks]) => ({
        blocks,
        tokenName: "Nachtlauf",
        accountName: "Name anna",
      })),
  readLiveContent: async (_actor: unknown, id: string) => ({
    revision: stored.pages[id]!.length,
    updates: [...stored.pages[id]!],
  }),
  readLiveChanges: async (_actor: unknown, id: string, revision: number) => ({
    current: stored.pages[id]!.length,
    updates: stored.pages[id]!.slice(revision),
  }),
  storeLiveChange: async (
    { accountId }: { accountId: string },
    id: string,
    copy: PageCopy,
    revision: number,
    changes: Uint8Array[],
  ) => {
    stored.calls.push([accountId, changes.length]);
    await stored.before();
    if (stored.isLocked) return { status: "locked" };
    if (stored.excluded.includes(accountId)) return { status: "restricted" };
    const log = stored.pages[id]!;
    const missed = log.slice(revision);
    copy.follow(missed);
    const joined = copy.join(changes);
    if (joined.status !== "ok") return joined;
    if (joined.change) log.push(joined.change.update);
    return {
      status: "stored",
      revision: log.length,
      updates: joined.change ? [...missed, joined.change.update] : missed,
    };
  },
}));

vi.setConfig({ testTimeout: 20_000 });
const soon = (check: () => void) => vi.waitFor(check, 10_000);

let collab: Collab;
let url: string;
beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", ORIGIN);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  ({ collab, url } = await start());
});
afterAll(() => collab.stop());

async function start(limits?: Parameters<typeof createCollab>[0]) {
  const collab = createCollab(limits);
  await new Promise<void>((done) => collab.server.listen(0, done));
  const { port } = collab.server.address() as AddressInfo;
  return { collab, url: `http://127.0.0.1:${port}` };
}

const clients: { destroy: () => void }[] = [];
beforeEach(() => {
  stored.before = async () => {};
  stored.beforeCheck = async () => {};
  stored.isLocked = false;
  stored.excluded = [];
  stored.rights = { reader: "view", outsider: null };
  stored.signedOut.clear();
  stored.noHistory = new Set(["reader"]);
  stored.agents = {};
  stored.calls = [];
});
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});

function open(account: string, token?: string, at = url) {
  const headers = { Cookie: `account=${account}`, Origin: ORIGIN };
  const client = openClient(at, page, headers, token);
  clients.push(client);
  return client;
}
async function editing(account: string, at = url) {
  const client = open(account, undefined, at);
  await soon(() => expect(client.isSaved()).toBe(true));
  return client;
}
/** A connection that says only what it is told to. */
async function openRaw(at = url, account = "") {
  const headers = { Cookie: `account=${account}`, Origin: ORIGIN };
  const address = at.replace("http", "ws") + collabPath(page);
  const socket = new WebSocket(address, { headers } as never);
  socket.binaryType = "arraybuffer";
  clients.push({ destroy: () => socket.close() });
  const closed: number[] = [];
  const received: number[][] = [];
  socket.onclose = ({ code }) => closed.push(code);
  socket.onmessage = ({ data }) => received.push([...new Uint8Array(data)]);
  await new Promise((done) => (socket.onopen = done));
  const send = (bytes: number[], address = page) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, address);
    encoding.writeUint8Array(encoder, Uint8Array.from(bytes));
    socket.send(encoding.toUint8Array(encoder));
  };
  // Of the protocol: sign in, with format 1.
  const signIn = () => send([2, 0, 1, String(FORMAT_VERSION).charCodeAt(0)]);
  return { socket, closed, received, send, signIn };
}
function startWith(text: string) {
  const doc = new Y.Doc();
  const block = {
    type: "paragraph",
    attrs: { id: "aaaaaaaaaaaa" },
    content: [{ type: "text", text }],
  };
  doc.getXmlFragment(FRAGMENT).insert(0, createTypes([block]));
  page = randomUUID();
  stored.pages[page] = [Y.encodeStateAsUpdate(doc)];
}
const log = () => stored.pages[page]!;
const storedText = () => {
  const xml = loadDoc(log()).getXmlFragment(FRAGMENT).toString();
  return xml.replace(/<[^>]*>/g, "");
};
const reads = (client: TestClient, text: string) =>
  soon(() => expect(client.text.toString()).toBe(text));

it("hands out and confirms a change only once it is stored", async () => {
  startWith("Start");
  const [anna, ben] = [await editing("anna"), await editing("ben")];
  let store = () => {};
  stored.before = () => new Promise((done) => (store = done));
  const asked = vi.fn();
  ben.provider.document.on("update", asked);
  anna.text.insert(5, "!");
  await new Promise((done) => setTimeout(done, 100));
  expect(asked).not.toHaveBeenCalled();
  expect(anna.provider.hasUnsyncedChanges).toBe(true);
  store();
  await reads(ben, "Start!");
  await soon(() => expect(anna.provider.hasUnsyncedChanges).toBe(false));
  expect(storedText()).toBe("Start!");
});

it("hands out nothing that could not be stored, and takes it again later", async () => {
  startWith("Start");
  const [anna, ben] = [await editing("anna"), await editing("ben")];
  let failures = 0;
  stored.before = async () => {
    if (failures++ < 3) throw new Error("no database");
  };
  const states: string[] = [];
  ben.provider.document.on("update", () =>
    states.push(`${ben.text.toString()} ${log().length}`),
  );
  anna.text.insert(5, "!");
  await soon(() =>
    expect(anna.closed[0]).toEqual({ code: 1013, reason: "later" }),
  );
  expect(ben.closed).toEqual([]);
  await reads(ben, "Start!");
  // Ben never saw it before the second entry of the log was there.
  expect(states).toEqual(["Start! 2"]);
  await soon(() => expect(anna.provider.hasUnsyncedChanges).toBe(false));
  expect(failures).toBeGreaterThan(3);
});

it("keeps everything when several write at once", async () => {
  startWith("-");
  const writers = await Promise.all(
    ["anna", "ben", "cara"].map((account) => editing(account)),
  );
  for (let round = 0; round < 10; round++) {
    writers.forEach(({ text }, n) => text.insert(text.length, "abc"[n]!));
    // As another writer that only the database knows of.
    const doc = loadDoc(log());
    doc.on("update", (update: Uint8Array) => log().push(update));
    const block = doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
    (block.get(0) as unknown as Y.XmlText).insert(0, "z");
    await new Promise((done) => setTimeout(done, 5));
  }
  collab.catchUp();
  await soon(() => {
    for (const { provider, text } of writers) {
      expect(provider.hasUnsyncedChanges).toBe(false);
      expect(text.toString()).toBe(storedText());
      expect([...text.toString()].toSorted().join("")).toBe(
        `-${"a".repeat(10)}${"b".repeat(10)}${"c".repeat(10)}${"z".repeat(10)}`,
      );
    }
  });
});

it("passes on what was stored elsewhere, without what is gone again", async () => {
  startWith("Start");
  const reader = await editing("reader");
  const received: Uint8Array[] = [];
  reader.provider.document.on("update", (it: Uint8Array) => received.push(it));
  const doc = loadDoc(log());
  doc.on("update", (update: Uint8Array) => log().push(update));
  const text = (doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(
    0,
  ) as unknown as Y.XmlText;
  text.insert(5, "GEHEIM");
  text.delete(5, 6);
  text.insert(5, "!");
  collab.pageChanged(page, log().length);
  await reads(reader, "Start!");
  expect(Buffer.concat(received).includes("GEHEIM")).toBe(false);
  const late = await editing("anna");
  const state = Y.encodeStateAsUpdate(late.provider.document);
  expect(Buffer.from(state).includes("GEHEIM")).toBe(false);
});

it("takes nothing from who may only read", async () => {
  startWith("Start");
  const [reader, anna] = [await editing("reader"), await editing("anna")];
  reader.text.insert(0, "x");
  anna.text.insert(5, "!");
  await soon(() => expect(storedText()).toBe("Start!"));
  await reads(anna, "Start!");
  expect(reader.provider.hasUnsyncedChanges).toBe(true);
  // Coming back with it changes nothing either.
  reader.socket.webSocket!.close();
  await soon(() => expect(reader.closed.length).toBeGreaterThan(0));
  await soon(() => expect(reader.provider.isSynced).toBe(true));
  expect(storedText()).toBe("Start!");
});

it("confirms what was typed before the changes it builds on were sent", async () => {
  startWith("Start");
  const anna = await editing("anna");
  const { socket } = anna;
  socket.disconnect();
  await soon(() => expect(anna.closed.length).toBe(1));
  anna.text.insert(5, " offline");
  socket.on("open", () => queueMicrotask(() => anna.text.insert(13, "!")));
  void socket.connect();
  await soon(() => expect(storedText()).toBe("Start offline!"));
  await soon(() => expect(anna.provider.hasUnsyncedChanges).toBe(false));
});

describe("after an interruption", () => {
  /** Writes before, during and after the new connection, a letter for each time something is stored. */
  async function writeOn(client: {
    text: () => Y.XmlText;
    interrupt: () => Promise<void>;
    resume: () => void;
    onSignedIn: (write: () => void) => void;
  }) {
    let letters = 0;
    const write = () => {
      client.text().insert(client.text().length, "x");
      letters++;
    };
    await client.interrupt();
    for (let n = 0; n < 3; n++) write();
    client.onSignedIn(() => letters === 3 && write());
    stored.before = async () => {
      if (letters < 12) write();
      // Long enough that what was just written is sent, but not stored yet.
      await new Promise((done) => setTimeout(done, 150));
    };
    client.resume();
    await soon(() => expect(storedText()).toBe(`Start${"x".repeat(12)}`));
  }

  it("the test client takes nothing for saved before it is", async () => {
    startWith("Start");
    const anna = await editing("anna");
    const early: string[] = [];
    anna.provider.on("unsyncedChanges", () => {
      const text = anna.text.toString();
      if (anna.isSaved() && storedText() !== text) early.push(text);
    });
    await writeOn({
      text: () => anna.text,
      async interrupt() {
        anna.socket.disconnect();
        await soon(() => expect(anna.closed.length).toBe(1));
      },
      resume: () => void anna.socket.connect(),
      onSignedIn: (write) => anna.provider.on("authenticated", write),
    });
    await soon(() => expect(anna.isSaved()).toBe(true));
    expect(early).toEqual([]);
  });

  it("the editor takes nothing for saved before it is", async () => {
    startWith("Start");
    const headers = { Cookie: "account=anna", Origin: ORIGIN };
    class Socket extends WebSocket {
      constructor(address: string) {
        super(address, { headers } as never);
      }
    }
    const doc = new Y.Doc();
    const text = () => {
      const block = doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
      return block.get(0) as unknown as Y.XmlText;
    };
    const early: string[] = [];
    const socket = new PageSocket(url, collabPath(page), {
      WebSocketPolyfill: Socket,
    });
    const provider: PageProvider = new PageProvider(socket, page, doc, {
      mayConnect: async () => true,
      onChanges() {
        const now = text().toString();
        if (provider.unconfirmed.length === 0 && storedText() !== now) {
          early.push(now);
        }
      },
    });
    clients.push(provider, socket);
    provider.attach();
    await soon(() => expect(provider.isSynced).toBe(true));
    await writeOn({
      text,
      async interrupt() {
        socket.disconnect();
        await soon(() => expect(provider.isSynced).toBe(false));
      },
      resume: () => void socket.connect(),
      onSignedIn: (write) => provider.on("authenticated", write),
    });
    await soon(() => expect(provider.unconfirmed).toEqual([]));
    expect(early).toEqual([]);
  });
});

it("ends a connection that sends something else than a page, and only that", async () => {
  startWith("Start");
  const [anna, ben] = [await editing("anna"), await editing("ben")];
  anna.provider.document.getMap("other").set("a", "b");
  await soon(() => expect(anna.closed).toEqual([COLLAB_CLOSE.invalidChange]));
  ben.text.insert(5, "!");
  await soon(() => expect(storedText()).toBe("Start!"));
  expect(ben.closed).toEqual([]);
  expect(ben.provider.document.share.has("other")).toBe(false);
});

it.each([
  [
    "nobody signed in",
    "",
    String(FORMAT_VERSION),
    COLLAB_CLOSE.unauthenticated,
  ],
  [
    "nobody who sees the page",
    "outsider",
    String(FORMAT_VERSION),
    COLLAB_CLOSE.notFound,
  ],
  ["another format", "anna", "0", COLLAB_CLOSE.format],
  // Its editor would lose what is new.
  [
    "an editor of the format before",
    "anna",
    String(FORMAT_VERSION - 1),
    COLLAB_CLOSE.format,
  ],
  ["an API token", "anna", "bkz_0123456789", COLLAB_CLOSE.format],
])("does not let in %s", async (_, account, token, close) => {
  startWith("Start");
  const client = open(account, token);
  await soon(() => expect(client.closed).toEqual([close]));
  expect(client.provider.document.getXmlFragment(FRAGMENT).length).toBe(0);
});

it("refuses another origin and other addresses", async () => {
  startWith("Start");
  const status = async (path: string, origin?: string) => {
    const response = await new Promise<string>((done) => {
      const socket = new WebSocket(url.replace("http", "ws") + path, {
        headers: origin ? { Origin: origin } : {},
      } as never);
      socket.onopen = () => (socket.close(), done("open"));
      socket.onerror = () => done("refused");
    });
    return response;
  };
  expect(await status(collabPath(page), ORIGIN)).toBe("open");
  expect(await status(collabPath(page), "https://other.test")).toBe("refused");
  expect(await status(collabPath(page))).toBe("refused");
  expect(await status("/collab/x", ORIGIN)).toBe("refused");
});

describe("many changes", () => {
  /** Lets nothing be stored until it is called, but the calls arrive. */
  function block() {
    const { promise, resolve } = Promise.withResolvers<void>();
    stored.before = () => promise;
    return () => {
      stored.before = async () => {};
      resolve();
    };
  }
  /** Confirmations that something is stored. */
  function confirmations({ provider }: TestClient) {
    const counted = { count: 0 };
    provider.on("message", ({ message }: { message: { data: Uint8Array } }) => {
      const bytes = [...new Uint8Array(message.data)];
      if (bytes.at(-2) === 8 && bytes.at(-1) === 1) counted.count++;
    });
    return counted;
  }
  const isCalled = (times: number) =>
    soon(() => expect(stored.calls).toHaveLength(times));
  const arrive = () => new Promise((done) => setTimeout(done, 200));

  it("are stored one by one as long as nothing waits", async () => {
    startWith("Start");
    const anna = await editing("anna");
    stored.calls = [];
    for (let n = 1; n <= 3; n++) {
      anna.text.insert(0, "x");
      await soon(() => expect(anna.isSaved()).toBe(true));
    }
    expect(stored.calls).toEqual(Array(3).fill(["anna", 1]));
  });

  it("are stored together when they wait, and each is confirmed", async () => {
    startWith("Start");
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    const confirmed = confirmations(anna);
    stored.calls = [];
    const go = block();
    anna.text.insert(0, "x");
    await isCalled(1);
    for (let n = 0; n < 250; n++) {
      anna.text.insert(0, "x");
      if (n % 25 === 0) ben.text.insert(ben.text.length, "y");
    }
    await arrive();
    expect(confirmed.count).toBe(0);
    go();
    await soon(() => expect(anna.isSaved() && ben.isSaved()).toBe(true));
    expect(confirmed.count).toBe(251);
    const changesOf = (account: string) =>
      stored.calls.filter(([by]) => by === account).map(([, count]) => count);
    const sum = (counts: number[]) => counts.reduce((a, b) => a + b);
    expect(sum(changesOf("anna"))).toBe(251);
    expect(sum(changesOf("ben"))).toBe(10);
    expect(Math.max(...changesOf("anna"))).toBeLessThanOrEqual(200);
    expect(stored.calls.length).toBeLessThan(20);
    await reads(ben, `${"x".repeat(251)}Start${"y".repeat(10)}`);
  });

  it("confirms nothing after one that is refused, but all before it", async () => {
    startWith("Start");
    const anna = await editing("anna");
    const confirmed = confirmations(anna);
    const go = block();
    anna.text.insert(0, "1");
    await soon(() => expect(stored.calls.at(-1)).toEqual(["anna", 1]));
    anna.text.insert(0, "2");
    anna.text.insert(0, "3");
    anna.provider.document.getMap("other").set("a", "b");
    anna.text.insert(0, "4");
    await arrive();
    go();
    await soon(() => expect(anna.closed).toEqual([COLLAB_CLOSE.invalidChange]));
    expect(storedText()).toBe("321Start");
    expect(confirmed.count).toBe(3);
    expect(anna.provider.hasUnsyncedChanges).toBe(true);
  });

  it("does not store what waited for its turn when the session ended", async () => {
    startWith("Start");
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    stored.calls = [];
    const go = block();
    ben.text.insert(0, "y");
    await isCalled(1);
    anna.text.insert(0, "x");
    await arrive();
    stored.signedOut.add("anna");
    collab.accessChanged("anna");
    await soon(() =>
      expect(anna.closed).toEqual([COLLAB_CLOSE.unauthenticated]),
    );
    go();
    await soon(() => expect(ben.isSaved()).toBe(true));
    await arrive();
    expect(storedText()).toBe("yStart");
    expect(stored.calls).toEqual([["ben", 1]]);
  });

  it("asks what still holds before it is the turn of a change", async () => {
    startWith("Start");
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    stored.calls = [];
    const go = block();
    ben.text.insert(0, "y");
    await isCalled(1);
    anna.text.insert(0, "x");
    await arrive();
    let answer = () => {};
    stored.beforeCheck = () => new Promise((done) => (answer = done));
    collab.accessChanged("anna");
    go();
    await soon(() => expect(ben.isSaved()).toBe(true));
    ben.text.insert(0, "y");
    await soon(() => expect(ben.isSaved()).toBe(true));
    expect(storedText()).toBe("yyStart");
    stored.beforeCheck = async () => {};
    answer();
    await soon(() => expect(anna.isSaved()).toBe(true));
    expect([...storedText()].toSorted().join("")).toBe("Sarttxyy");
  });
});

describe("a right that ends", () => {
  it.each([
    [
      "the session",
      (): void => void stored.signedOut.add("ben"),
      "unauthenticated",
    ],
    ["the page", (): void => void (stored.rights.ben = null), "notFound"],
  ] as const)("ends the connection without %s", async (_, take, close) => {
    startWith("Start");
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    take();
    collab.accessChanged("ben");
    await soon(() => expect(ben.closed).toEqual([COLLAB_CLOSE[close]]));
    expect(anna.closed).toEqual([]);
  });

  it("leaves reading when only editing ended, and gives it back", async () => {
    startWith("Start");
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    const { provider } = ben;
    stored.rights.ben = "view";
    collab.accessChanged("workspace");
    await soon(() => expect(provider.authorizedScope).toBe("readonly"));
    ben.text.insert(0, "x");
    anna.text.insert(5, "!");
    await reads(ben, "xStart!");
    expect(storedText()).toBe("Start!");
    delete stored.rights.ben;
    collab.accessChanged("workspace");
    await soon(() => expect(provider.authorizedScope).toBe("read-write"));
    ben.text.insert(0, "y");
    await reads(anna, "yxStart!");
    expect(ben.closed).toEqual([]);
  });

  it("leaves reading while the page is locked, and says that this is why", async () => {
    startWith("Start");
    const ben = await editing("ben");
    const { provider } = ben;
    const told: string[] = [];
    provider.on("stateless", ({ payload }: { payload: string }) => {
      const message = JSON.parse(payload) as CollabMessage;
      if (message.type === "protection") told.push(message.protection);
    });
    provider.on("authenticated", ({ scope }: { scope: string }) =>
      told.push(scope),
    );
    stored.calls = [];
    stored.isLocked = true;
    collab.accessChanged("workspace");
    await soon(() => expect(told).toEqual(["locked", "readonly"]));
    ben.text.insert(0, "x");
    await new Promise((done) => setTimeout(done, 100));
    expect(ben.isSaved()).toBe(false);
    expect(stored.calls).toEqual([]);
    expect(storedText()).toBe("Start");

    stored.isLocked = false;
    collab.accessChanged("workspace");
    await soon(() =>
      expect(told).toEqual(["locked", "readonly", "none", "read-write"]),
    );
    ben.text.insert(0, "y");
    await soon(() => expect(storedText()).toBe("yxStart"));
    expect(ben.closed).toEqual([]);
  });

  it("lets those on the list of a restricted page write, and tells everybody of it", async () => {
    startWith("Start");
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    const told = [anna, ben].map(({ provider }) => {
      const heard: string[] = [];
      provider.on("stateless", ({ payload }: { payload: string }) => {
        const message = JSON.parse(payload) as CollabMessage;
        if (message.type === "protection") heard.push(message.protection);
      });
      provider.on("authenticated", ({ scope }: { scope: string }) =>
        heard.push(scope),
      );
      return heard;
    });
    stored.excluded = ["ben"];
    // What comes before anybody was told is not confirmed either.
    ben.text.insert(0, "x");
    await soon(() => expect(ben.provider.authorizedScope).toBe("readonly"));
    collab.accessChanged("workspace");
    await soon(() =>
      expect(told).toEqual([
        ["restricted", "read-write"],
        ["restricted", "readonly"],
      ]),
    );
    expect(ben.isSaved()).toBe(false);
    anna.text.insert(0, "y");
    await soon(() => expect(ben.text.toString()).toMatch(/^(xy|yx)Start$/));
    expect(storedText()).toBe("yStart");

    stored.excluded = ["anna"];
    collab.accessChanged("workspace");
    await soon(() => expect(ben.provider.authorizedScope).toBe("read-write"));
    expect(anna.provider.authorizedScope).toBe("readonly");
    expect([...anna.closed, ...ben.closed]).toEqual([]);
  });

  it("says once more that nothing may be edited when the right went while the page was locked", async () => {
    startWith("Start");
    const ben = await editing("ben");
    const told: string[] = [];
    ben.provider.on("stateless", ({ payload }: { payload: string }) => {
      const message = JSON.parse(payload) as CollabMessage;
      if (message.type === "protection") told.push(message.protection);
    });
    ben.provider.on("authenticated", ({ scope }: { scope: string }) =>
      told.push(scope),
    );
    stored.isLocked = true;
    collab.accessChanged("workspace");
    await soon(() => expect(told).toEqual(["locked", "readonly"]));
    stored.rights.ben = "view";
    stored.isLocked = false;
    collab.accessChanged("workspace");
    await soon(() =>
      expect(told).toEqual(["locked", "readonly", "none", "readonly"]),
    );
  });

  it("does not confirm what comes when the page was just locked", async () => {
    startWith("Start");
    const ben = await editing("ben");
    // Nobody has told of it yet.
    stored.isLocked = true;
    ben.text.insert(0, "x");
    await soon(() => expect(ben.provider.authorizedScope).toBe("readonly"));
    expect(ben.isSaved()).toBe(false);
    expect(storedText()).toBe("Start");
    expect(ben.closed).toEqual([]);
  });

  it("lets nothing out to who may have lost it, and nothing in", async () => {
    startWith("Start");
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    const seen = vi.fn();
    ben.provider.document.on("update", seen);
    let answer = () => {};
    stored.beforeCheck = () => new Promise((done) => (answer = done));
    collab.accessChanged("ben");
    anna.text.insert(5, "!");
    await soon(() => expect(anna.isSaved()).toBe(true));
    // Another change of the rights, while the first question has no answer yet.
    collab.accessChanged("ben");
    stored.beforeCheck = async () => {};
    answer();
    await reads(ben, "Start!");

    stored.beforeCheck = () => new Promise((done) => (answer = done));
    collab.accessChanged("ben");
    seen.mockClear();
    anna.text.insert(6, "?");
    await soon(() => expect(anna.isSaved()).toBe(true));
    ben.text.insert(0, "x");
    seen.mockClear();
    await new Promise((done) => setTimeout(done, 100));
    stored.signedOut.add("ben");
    answer();
    await soon(() =>
      expect(ben.closed).toEqual([COLLAB_CLOSE.unauthenticated]),
    );
    expect(seen).not.toHaveBeenCalled();
    expect(storedText()).toBe("Start!?");
  });

  it("is noticed when it ends during the sign-in", async () => {
    startWith("Start");
    await editing("anna");
    // Let in, and only then asked about once more.
    stored.beforeCheck = async () => void stored.signedOut.add("ben");
    const ben = open("ben");
    await soon(() =>
      expect(ben.closed).toEqual([COLLAB_CLOSE.unauthenticated]),
    );
    expect(ben.provider.document.getXmlFragment(FRAGMENT).length).toBe(0);
  });
});

describe("limits", () => {
  const started: Collab[] = [];
  const startLimited = async (limits: Parameters<typeof start>[0]) => {
    const { collab, url } = await start(limits);
    started.push(collab);
    return url;
  };
  afterEach(() => Promise.all(started.splice(0).map((it) => it.stop())));

  it("takes a number of connections, for each page and at all", async () => {
    const at = await startLimited({ connections: 3, connectionsPerPage: 2 });
    startWith("One");
    const first = await editing("anna", at);
    await editing("ben", at);
    const third = open("cara", undefined, at);
    await soon(() => expect(third.closed).toEqual([COLLAB_CLOSE.full]));
    startWith("Two");
    await editing("anna", at);
    const last = open("ben", undefined, at);
    await soon(() => expect(last.closed).toEqual([COLLAB_CLOSE.full]));
    first.destroy();
    await vi.waitFor(() => editing("cara", at), 10_000);
  });

  it("takes a number of attempts, for each session behind one address", async () => {
    const at = await startLimited({});
    startWith("Start");
    /** 101 when it is let in. */
    const attempt = (token: string) =>
      new Promise<number>((done, fail) => {
        const signature = createHmac("sha256", "x".repeat(32))
          .update(token)
          .digest("base64");
        const attempted = get(at + collabPath(page), {
          headers: {
            Origin: ORIGIN,
            Cookie: `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`,
            "X-Forwarded-For": "203.0.113.1",
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
          },
        });
        attempted.on("upgrade", (_, socket) => (socket.destroy(), done(101)));
        attempted.on("response", (response) => {
          response.resume();
          done(response.statusCode!);
        });
        attempted.on("error", fail);
      });
    for (let n = 0; n < SESSION_CHECKS; n++) {
      expect(await attempt("one")).toBe(101);
    }
    // It fills up meanwhile.
    let last = 101;
    for (let n = 0; n < SESSION_CHECKS && last === 101; n++) {
      last = await attempt("one");
    }
    expect(last).toBe(429);
    expect(await attempt("two")).toBe(101);
  });

  it("does not let strangers take the places of others", async () => {
    const at = await startLimited({ strangers: 3, signInMs: 60_000 });
    startWith("Start");
    const strangers: Awaited<ReturnType<typeof openRaw>>[] = [];
    for (let n = 0; n < 4; n++) strangers.push(await openRaw(at));
    await soon(() => expect(strangers[0]!.closed).toEqual([1006]));
    await editing("anna", at);
    const isClosed = strangers.map(({ closed }) => closed.length > 0);
    expect(isClosed).toEqual([true, true, false, false]);
  });

  it("gives a stranger some time to sign in", async () => {
    const at = await startLimited({ signInMs: 300 });
    startWith("Start");
    const anna = await editing("anna", at);
    const stranger = await openRaw(at);
    await soon(() => expect(stranger.closed).toEqual([1013]));
    expect(anna.closed).toEqual([]);
  });

  it("takes less from strangers", async () => {
    startWith("Start");
    const large = await openRaw();
    large.send(Array(COLLAB_SIGN_IN_MAX_BYTES).fill(0));
    await soon(() => expect(large.closed).toEqual([1009]));
    const many = await openRaw();
    for (let n = 0; n < 101; n++) many.send([0, 0, 1, 0]);
    await soon(() => expect(many.closed).toEqual([1013]));

    const anna = await editing("anna");
    anna.text.insert(5, "x".repeat(COLLAB_SIGN_IN_MAX_BYTES));
    await soon(() => expect(anna.isSaved()).toBe(true));
    expect(anna.closed).toEqual([]);
  });

  it("lets only so many changes wait for the database", async () => {
    const at = await startLimited({ queue: { messages: 20, bytes: 1_000 } });
    startWith("Start");
    const anna = await editing("anna", at);
    let answer = () => {};
    stored.before = () => new Promise((done) => (answer = done));
    for (let n = 0; n < 20; n++) anna.text.insert(0, "x");
    await soon(() => expect(anna.closed[0]).toEqual(COLLAB_CLOSE.later));
    stored.before = async () => {};
    answer();
  });

  it("has one document for each connection", async () => {
    startWith("Start");
    const other = randomUUID();
    stored.pages[other] = stored.pages[page]!;
    for (const address of [other, `${page}\0session`]) {
      const raw = await openRaw(url, "anna");
      raw.signIn();
      await soon(() => expect(raw.received.length).toBeGreaterThan(0));
      raw.send([2, 0, 1, String(FORMAT_VERSION).charCodeAt(0)], address);
      await soon(() => expect(raw.closed).toEqual([4404]));
    }
  });

  it("shows that it is there, and drops who is not", async () => {
    const at = await startLimited({ heartbeatMs: 200 });
    startWith("Start");
    const anna = await editing("anna", at);
    const silent = await openRaw(at, "ben");
    silent.signIn();
    // Answers the pings of the WebSocket by itself, but not this one.
    await soon(() => expect(silent.received).toContainEqual([9]));
    await soon(() => expect(silent.closed).toEqual([1013]));

    const { hostname, port } = new URL(at);
    const gone = connect(Number(port), hostname);
    clients.push(gone);
    const isDropped = vi.fn();
    gone.on("close", isDropped).on("error", () => {});
    gone.write(
      `GET ${collabPath(page)} HTTP/1.1\r\nHost: x\r\nOrigin: ${ORIGIN}\r\nConnection: Upgrade\r\n` +
        `Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n\r\n`,
    );
    gone.resume();
    await soon(() => expect(isDropped).toHaveBeenCalled());
    expect(anna.closed).toEqual([]);
  });
});

it("survives any message", async () => {
  startWith("Start");
  const ben = await editing("ben");
  const random = createRandom(3);
  const options = { headers: { Cookie: "account=anna", Origin: ORIGIN } };
  for (let run = 0; run < 60; run++) {
    const address = url.replace("http", "ws") + collabPath(page);
    const socket = new WebSocket(address, options as never);
    await new Promise((done) => (socket.onopen = done));
    const send = (...bytes: number[]) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarString(encoder, page);
      for (const byte of bytes) encoding.writeUint8(encoder, byte);
      socket.send(encoding.toUint8Array(encoder));
    };
    // Signs in with format 1, but for a few.
    if (run % 6 > 0) send(2, 0, 1, String(FORMAT_VERSION).charCodeAt(0));
    for (let n = 0; n < 5; n++) {
      const length = Math.floor(random() * 30);
      const rest = Array.from({ length }, () => Math.floor(random() * 256));
      send(Math.floor(random() * 11), Math.floor(random() * 3), ...rest);
    }
    socket.send(Uint8Array.of(Math.floor(random() * 256)));
    await new Promise((done) => setTimeout(done, 5));
    socket.close();
  }
  ben.text.insert(5, "!");
  await soon(() => expect(ben.isSaved()).toBe(true));
  expect(storedText()).toBe("Start!");
  expect(ben.closed).toEqual([]);
});

describe("presence", () => {
  const presenceOf = (client: TestClient) =>
    [...client.provider.awareness!.getStates()]
      .filter(([id]) => id !== client.provider.document.clientID)
      .map(([, state]) => state as CollabPresence);
  /** What the service told a client besides the page. */
  function listen(client: TestClient) {
    const messages: CollabMessage[] = [];
    client.provider.on("stateless", ({ payload }: { payload: string }) =>
      messages.push(JSON.parse(payload) as CollabMessage),
    );
    return messages;
  }
  const names = (messages: CollabMessage[]) =>
    messages.reduce<string[]>((known, message) => {
      if (message.type !== "names") return known;
      const added = Object.values(message.names);
      return message.replace ? added : [...known, ...added];
    }, []);
  async function heard(account: string) {
    const client = open(account);
    const messages = listen(client);
    await soon(() => expect(client.isSaved()).toBe(true));
    return { client, messages };
  }
  const position = { type: null, tname: FRAGMENT, item: null, assoc: 0 };

  it("passes on only the cursor, and only of who may edit", async () => {
    startWith("Start");
    const [anna, ben, reader] = [
      await editing("anna"),
      await editing("ben"),
      await editing("reader"),
    ];
    const cursor = { anchor: position, head: { ...position, extra: "x" } };
    anna.provider.awareness!.setLocalState({
      cursor,
      user: { key: "forged", color: "red", kind: "agent", name: "Chefin" },
      name: "Chefin",
    });
    reader.provider.awareness!.setLocalStateField("cursor", cursor);
    await soon(() => {
      const [first, second] = presenceOf(ben).toSorted(
        (a, b) => Number(!a.cursor) - Number(!b.cursor),
      );
      expect(first!.cursor).toEqual({ anchor: position, head: position });
      expect(Object.keys(first!)).toEqual(["user", "cursor"]);
      expect(first!.user).toEqual({
        key: expect.not.stringMatching("forged"),
        color: expect.stringMatching(/^[a-z]+$/),
        kind: "account",
      });
      expect(second!.cursor).toBeNull();
    });
    expect(JSON.stringify(presenceOf(ben))).not.toContain("Chefin");

    anna.destroy();
    await soon(() => expect(presenceOf(ben)).toHaveLength(1));
  });

  it("lets nobody change or remove the presence of another", async () => {
    startWith("Start");
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    // The state a provider starts with is not taken over, only what is set afterwards.
    anna.provider.awareness!.setLocalStateField("cursor", null);
    await soon(() => expect(presenceOf(ben)).toHaveLength(1));
    const before = presenceOf(ben)[0]!.user;
    const id = anna.provider.document.clientID;
    const eve = await openRaw(url, "eve");
    eve.signIn();
    await soon(() => expect(eve.received.length).toBeGreaterThan(0));
    for (const state of ["{}", "null"]) {
      const update = encoding.createEncoder();
      encoding.writeVarUint(update, 1);
      encoding.writeVarUint(update, id);
      encoding.writeVarUint(update, 1_000);
      encoding.writeVarString(update, state);
      const bytes = encoding.toUint8Array(update);
      const message = encoding.createEncoder();
      encoding.writeVarUint8Array(message, bytes);
      eve.send([1, ...encoding.toUint8Array(message)]);
    }
    await new Promise((done) => setTimeout(done, 300));
    expect(presenceOf(ben).map(({ user }) => user)).toContainEqual(before);
  });

  it("gives names only to who may see the history", async () => {
    startWith("Start");
    const anna = await heard("anna");
    const reader = await heard("reader");
    const ben = await heard("ben");
    await soon(() => {
      expect(names(anna.messages).toSorted()).toEqual([
        "Name ben",
        "Name reader",
      ]);
      expect(names(ben.messages).toSorted()).toEqual([
        "Name anna",
        "Name reader",
      ]);
    });
    expect(reader.messages).toEqual([]);

    stored.noHistory.add("ben");
    collab.accessChanged("ben");
    await soon(() => expect(names(ben.messages)).toEqual([]));
    await editing("cara");
    await soon(() => expect(names(anna.messages)).toContain("Name cara"));
    expect(names(ben.messages)).toEqual([]);

    stored.noHistory.delete("reader");
    collab.accessChanged("reader");
    await soon(() => expect(names(reader.messages)).toHaveLength(3));
  });

  it("names nobody to who edits through a share, and ends with that right", async () => {
    startWith("Start");
    stored.noHistory.add("guest");
    const anna = await editing("anna");
    const heardByAnna = listen(anna);
    const guest = await editing("guest");
    const heardByGuest = listen(guest);
    for (const client of [anna, guest]) {
      client.provider.awareness!.setLocalStateField("cursor", null);
    }
    await soon(() => expect(presenceOf(guest)).toHaveLength(1));
    await soon(() => expect(names(heardByAnna)).toEqual(["Name guest"]));
    guest.text.insert(5, "!");
    await reads(anna, "Start!");
    stored.agents = { [log().length + 1]: ["aaaaaaaaaaaa"] };
    anna.text.insert(6, "?");
    await soon(() =>
      expect(heardByGuest).toEqual([
        { type: "agent", blocks: ["aaaaaaaaaaaa"], by: null },
      ]),
    );

    // Whoever may only read through a share has no access here, see app.live_access.
    stored.rights = { guest: null };
    const scopes: string[] = [];
    guest.provider.on("authenticated", ({ scope }: { scope: string }) =>
      scopes.push(scope),
    );
    collab.accessChanged("guest");
    anna.text.insert(7, "Später");
    await soon(() => expect(guest.closed).toEqual([COLLAB_CLOSE.notFound]));
    expect(scopes).toEqual([]);
    expect(guest.text.toString()).toBe("Start!?");
    await soon(() => expect(storedText()).toBe("Start!?Später"));
  });

  it("tells what an agent changes, by name only who may see it", async () => {
    startWith("Start");
    // What was stored before the page was opened is not told.
    stored.agents = { 1: ["old"] };
    const anna = await heard("anna");
    const reader = await heard("reader");
    const doc = loadDoc(log());
    doc.on("update", (update: Uint8Array) => log().push(update));
    const block = doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
    (block.get(0) as unknown as Y.XmlText).insert(0, "!");
    stored.agents[2] = ["aaaaaaaaaaaa"];
    collab.pageChanged(page, log().length);
    const agent = { type: "agent", blocks: ["aaaaaaaaaaaa"] };
    const told = (messages: CollabMessage[]) =>
      messages.filter(({ type }) => type === "agent");
    await soon(() => {
      expect(told(anna.messages)).toEqual([
        { ...agent, by: { tokenName: "Nachtlauf", name: "Name anna" } },
      ]);
      expect(told(reader.messages)).toEqual([{ ...agent, by: null }]);
    });
  });
});

it("says that it stops, so that everybody comes back", async () => {
  startWith("Start");
  const anna = await editing("anna");
  await collab.stop();
  await soon(() => expect(anna.closed[0]).toEqual(COLLAB_CLOSE.restart));
});
