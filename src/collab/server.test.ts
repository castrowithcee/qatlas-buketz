import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import * as encoding from "lib0/encoding";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { COLLAB_CLOSE, collabPath } from "@/lib/pages/collab-protocol";
import type { PageCopy } from "@/lib/pages/collab/copy";
import { createRandom } from "@/lib/pages/format/random-page";
import { createTypes, FRAGMENT, loadDoc } from "@/lib/pages/collab/state";
import { createCollab, type Collab } from "./server";
import { openClient, type TestClient } from "./test-client";

/**
 * The service with real connections. Only sign-in and database are stand-ins: a list of changes per
 * page, stored like storeLiveChange does it.
 */
const ORIGIN = "https://buketz.test";
/** Another one for each test, the service may still have the one before open. */
let page = "";

const stored = vi.hoisted(() => ({
  pages: {} as Record<string, Uint8Array[]>,
  /** Runs before a change is stored. */
  before: async () => {},
}));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: async (headers: Headers) => {
    const account = /^account=(\w+)$/.exec(headers.get("cookie") ?? "")?.[1];
    return account ? { user: { id: account } } : null;
  },
}));
vi.mock("@/lib/pages", () => ({
  checkLiveAccess: async ({ accountId }: { accountId: string }) =>
    accountId === "outsider" ? null : accountId === "reader" ? "view" : "edit",
  readLiveContent: async (_actor: unknown, id: string) => ({
    revision: stored.pages[id]!.length,
    updates: [...stored.pages[id]!],
  }),
  readLiveChanges: async (_actor: unknown, id: string, revision: number) => ({
    current: stored.pages[id]!.length,
    updates: stored.pages[id]!.slice(revision),
  }),
  storeLiveChange: async (
    _actor: unknown,
    id: string,
    copy: PageCopy,
    revision: number,
    changes: Uint8Array[],
  ) => {
    await stored.before();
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
  collab = createCollab();
  await new Promise<void>((done) => collab.server.listen(0, done));
  const { port } = collab.server.address() as AddressInfo;
  url = `http://127.0.0.1:${port}`;
});
afterAll(() => collab.stop());

const clients: TestClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  stored.before = async () => {};
});

function open(account: string, token?: string) {
  const headers = { Cookie: `account=${account}`, Origin: ORIGIN };
  const client = openClient(url, page, headers, token);
  clients.push(client);
  return client;
}
async function editing(account: string) {
  const client = open(account);
  await soon(() => expect(client.isSaved()).toBe(true));
  return client;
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
  const writers = await Promise.all(["anna", "ben", "cara"].map(editing));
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
  ["nobody signed in", "", "1", COLLAB_CLOSE.unauthenticated],
  ["nobody who sees the page", "outsider", "1", COLLAB_CLOSE.notFound],
  ["another format", "anna", "0", COLLAB_CLOSE.format],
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
    if (run % 6 > 0) send(2, 0, 1, "1".charCodeAt(0));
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

it("says that it stops, so that everybody comes back", async () => {
  startWith("Start");
  const anna = await editing("anna");
  await collab.stop();
  await soon(() => expect(anna.closed[0]).toEqual(COLLAB_CLOSE.restart));
});
