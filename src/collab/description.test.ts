import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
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
import type { LiveConnection } from "@/lib/pages";
import {
  COLLAB_CLOSE,
  collabPath,
  collabTaskName,
  collabTaskPath,
  type CollabMessage,
} from "@/lib/pages/collab-protocol";
import type { PageCopy } from "@/lib/pages/collab/copy";
import { FRAGMENT } from "@/lib/pages/collab/state";
import { send, stored, textOf } from "@/lib/pages/collab/test-description";
import type { LiveDescriptionConnection } from "@/lib/tasks";
import { createCollab, type Collab } from "./server";
import { openClient, openTaskClient, type TestClient } from "./test-client";

/**
 * The service with real connections to descriptions of tasks. Sign-in and database are stand-ins,
 * as in server.test.ts.
 */
const ORIGIN = "https://qatlas-one.test";
let task = "";

const db = vi.hoisted(() => ({
  pages: {} as Record<string, Uint8Array[]>,
  tasks: {} as Record<string, Uint8Array[]>,
  /** Tasks in the trash. */
  deleted: new Set<string>(),
  rights: {} as Record<string, "view" | null | undefined>,
  noHistory: new Set<string>(),
  agents: {} as Record<number, string[]>,
}));
type Who = { accountId: string };
const operations = vi.hoisted(() => (kind: "pages" | "tasks") => {
  const right = ({ accountId }: Who) =>
    accountId in db.rights ? db.rights[accountId]! : "edit";
  /** What the actor sees of it. */
  const logFor = (actor: Who, id: string) =>
    right(actor) && !db.deleted.has(id) ? db[kind][id] : undefined;
  return {
    check: async (actor: Who, id: string) =>
      logFor(actor, id) ? right(actor) : null,
    checkAll: async (connections: (Who & { id: string })[]) =>
      connections.map(({ id, ...who }) => {
        const isThere = !db.deleted.has(id);
        return {
          isSignedIn: true,
          workspaceId: "workspace",
          canView: right(who) !== null && id in db[kind],
          canEdit: isThere && right(who) === "edit",
          canSeeHistory: isThere && !db.noHistory.has(who.accountId),
        };
      }),
    agents: async (_id: string, after: number, upTo: number) =>
      Object.entries(db.agents)
        .filter(([revision]) => +revision > after && +revision <= upTo)
        .map(([, blocks]) => ({
          blocks,
          tokenName: "Nachtlauf",
          accountName: "Name anna",
        })),
    read: async (actor: Who, id: string) => {
      const log = logFor(actor, id);
      return log ? { revision: log.length, updates: [...log] } : null;
    },
    changes: async (actor: Who, id: string, revision: number) => {
      const log = logFor(actor, id);
      return log ? { current: log.length, updates: log.slice(revision) } : null;
    },
    store: async (
      actor: Who,
      id: string,
      copy: PageCopy,
      revision: number,
      changes: Uint8Array[],
    ) => {
      const log = logFor(actor, id);
      if (!log) return { status: "not_found" };
      if (right(actor) !== "edit") return { status: "forbidden" };
      const missed = log.slice(revision);
      copy.follow(missed);
      const joined = copy.join(changes);
      if (joined.status !== "ok") return joined;
      if (joined.change) log.push(joined.change.update);
      return { status: "stored", revision: log.length, updates: missed };
    },
  };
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
// No board is opened here.
vi.mock("@/lib/boards", () => ({
  checkLiveBoardAccess: undefined,
  readLiveBoardAgentChanges: undefined,
}));
vi.mock("@/lib/pages", () => {
  const pages = operations("pages");
  return {
    checkLiveAccess: pages.check,
    checkLiveConnections: (all: LiveConnection[]) =>
      pages.checkAll(all.map((it) => ({ ...it, id: it.pageId }))),
    readLiveAgentChanges: pages.agents,
    readLiveContent: pages.read,
    readLiveChanges: pages.changes,
    storeLiveChange: pages.store,
  };
});
vi.mock("@/lib/tasks", () => {
  const tasks = operations("tasks");
  return {
    checkLiveDescription: tasks.check,
    checkLiveDescriptions: (all: LiveDescriptionConnection[]) =>
      tasks.checkAll(all.map((it) => ({ ...it, id: it.taskId }))),
    readLiveDescriptionAgentChanges: tasks.agents,
    readLiveDescription: tasks.read,
    readLiveDescriptionChanges: tasks.changes,
    storeLiveDescription: tasks.store,
  };
});

vi.setConfig({ testTimeout: 20_000 });
const soon = (check: () => void) => vi.waitFor(check, 10_000);
const arrive = () => new Promise((done) => setTimeout(done, 200));

let collab: Collab;
let url: string;
async function start(limits?: Parameters<typeof createCollab>[0]) {
  const collab = createCollab(limits);
  await new Promise<void>((done) => collab.server.listen(0, done));
  const { port } = collab.server.address() as AddressInfo;
  return { collab, url: `http://127.0.0.1:${port}` };
}
beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", ORIGIN);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  ({ collab, url } = await start());
});
afterAll(() => collab.stop());

const clients: TestClient[] = [];
beforeEach(() => {
  db.deleted.clear();
  db.rights = { reader: "view", outsider: null };
  db.noHistory = new Set(["reader"]);
  db.agents = {};
});
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});

function startWith(text: string) {
  task = randomUUID();
  db.tasks[task] = stored(text).updates;
}
const log = () => db.tasks[task]!;
const storedText = () => textOf({ format: 1, updates: log() });
/** As an agent that sends the whole text over the API. */
function write(change: (text: string) => string) {
  const { source } = send({ format: 1, updates: log() }, change(storedText()));
  db.tasks[task] = source.updates;
  collab.taskChanged(task, log().length);
}
const headersOf = (account: string) => ({
  Cookie: `account=${account}`,
  Origin: ORIGIN,
});
function open(account: string, at = url) {
  const client = openTaskClient(at, task, headersOf(account));
  clients.push(client);
  return client;
}
async function editing(account: string, at = url) {
  const client = open(account, at);
  await soon(() => expect(client.isSaved()).toBe(true));
  return client;
}
const all = ({ provider }: TestClient) =>
  provider.document.getXmlFragment(FRAGMENT).toString();

it("keeps what two people and an agent write at once", async () => {
  startWith("Start\n=====\n\n* Punkt\n");
  const [anna, ben, reader] = [
    await editing("anna"),
    await editing("ben"),
    await editing("reader"),
  ];
  for (let n = 0; n < 10; n++) {
    anna.text.insert(anna.text.length, "a");
    ben.text.insert(0, "b");
    if (n % 3 === 0) write((text) => `${text}* Agent ${n}\n`);
    await new Promise((done) => setTimeout(done, 5));
  }
  await soon(() => {
    expect(anna.isSaved() && ben.isSaved()).toBe(true);
    for (const client of [anna, ben, reader]) {
      expect(client.text.toString()).toBe(
        `${"b".repeat(10)}Start${"a".repeat(10)}`,
      );
      for (const n of [0, 3, 6, 9]) expect(all(client)).toContain(`Agent ${n}`);
    }
  });
  expect(storedText()).toBe(
    `${"b".repeat(10)}Start${"a".repeat(10)}\n=====\n\n* Punkt\n* Agent 0\n* Agent 3\n* Agent 6\n* Agent 9\n`,
  );
});

it("gives nobody the Markdown or what is gone", async () => {
  startWith("GEHEIM eins");
  write((text) => text.replace("GEHEIM", "ANDERS"));
  const received: Uint8Array[] = [];
  const listen = (client: TestClient) =>
    client.provider.on(
      "message",
      ({ message }: { message: { data: Uint8Array } }) =>
        received.push(new Uint8Array(message.data)),
    );
  const anna = await editing("anna");
  anna.text.delete(0, "ANDERS ".length);
  await soon(() => expect(anna.isSaved()).toBe(true));
  const reader = open("reader");
  listen(reader);
  await soon(() => expect(reader.isSaved()).toBe(true));
  write((text) => `${text}\n\nzwei`);
  await soon(() => expect(all(reader)).toContain("zwei"));
  const sent = Buffer.concat(received);
  for (const text of ["GEHEIM", "ANDERS", "markdown"]) {
    expect(sent.includes(text), text).toBe(false);
  }
  expect(sent.includes("zwei")).toBe(true);
  expect([...reader.provider.document.share.keys()]).toEqual([FRAGMENT]);
});

it("ends a connection that writes the Markdown itself, and only that", async () => {
  startWith("Start");
  const [anna, ben] = [await editing("anna"), await editing("ben")];
  anna.provider.document.getMap("markdown").set("text", "falsch");
  await soon(() => expect(anna.closed).toEqual([COLLAB_CLOSE.invalidChange]));
  // What is stored has to be read again after that.
  ben.text.insert(5, "!");
  await soon(() => expect(ben.isSaved()).toBe(true));
  write((text) => `${text}?`);
  await soon(() => expect(ben.text.toString()).toBe("Start!?"));
  expect(ben.closed).toEqual([]);
});

describe("pages and tasks", () => {
  it("are never taken for each other", async () => {
    startWith("Aufgabe");
    const asPage = openClient(url, task, headersOf("anna"));
    clients.push(asPage);
    await soon(() => expect(asPage.closed).toEqual([COLLAB_CLOSE.notFound]));
    const page = randomUUID();
    db.pages[page] = db.tasks[task]!;
    const asTask = openTaskClient(url, page, headersOf("anna"));
    clients.push(asTask);
    await soon(() => expect(asTask.closed).toEqual([COLLAB_CLOSE.notFound]));

    // Even with one ID for both, each has a document of its own.
    db.pages[task] = [Y.encodeStateAsUpdate(new Y.Doc())];
    const [own, other] = [
      await editing("anna"),
      openClient(url, task, headersOf("anna")),
    ];
    clients.push(other);
    await soon(() => expect(other.isSaved()).toBe(true));
    expect(all(own)).toContain("Aufgabe");
    expect(all(other)).toBe("");
  });

  it("cannot be changed by a message", async () => {
    startWith("Aufgabe");
    db.pages[task] = db.tasks[task]!;
    for (const [path, name] of [
      [collabTaskPath(task), task],
      [collabPath(task), collabTaskName(task)],
    ]) {
      const socket = new WebSocket(url.replace("http", "ws") + path!, {
        headers: headersOf("anna"),
      } as never);
      const closed = new Promise((done) => {
        socket.onclose = ({ code }) => done(code);
      });
      await new Promise((done) => (socket.onopen = done));
      const encoder = encoding.createEncoder();
      encoding.writeVarString(encoder, name!);
      // Signs in with format 1.
      for (const value of [2, 0]) encoding.writeVarUint(encoder, value);
      encoding.writeVarString(encoder, "1");
      socket.send(encoding.toUint8Array(encoder));
      expect(await closed).toBe(COLLAB_CLOSE.notFound.code);
    }
  });

  it("share the places for connections", async () => {
    const limited = await start({ connections: 2 });
    startWith("Eins");
    const page = randomUUID();
    db.pages[page] = [Y.encodeStateAsUpdate(new Y.Doc())];
    await editing("anna", limited.url);
    const second = openClient(limited.url, page, headersOf("anna"));
    clients.push(second);
    await soon(() => expect(second.isSaved()).toBe(true));
    const third = open("ben", limited.url);
    await soon(() => expect(third.closed).toEqual([COLLAB_CLOSE.full]));
    await limited.collab.stop();
  });
});

describe("a task that goes to the trash", () => {
  it.each([
    ["is told", () => collab.accessChanged("workspace")],
    ["is not told yet", () => {}],
  ])(
    "can only be read by who has it open, when the service %s",
    async (...way) => {
      const [, tell] = way;
      startWith("Start");
      const [anna, reader] = [await editing("anna"), await editing("reader")];
      db.deleted.add(task);
      tell();
      anna.text.insert(5, "!");
      await soon(() => expect(anna.provider.authorizedScope).toBe("readonly"));
      await arrive();
      expect(anna.text.toString()).toBe("Start!");
      expect(anna.provider.hasUnsyncedChanges).toBe(true);
      expect(storedText()).toBe("Start");
      expect([...anna.closed, ...reader.closed]).toEqual([]);
      const late = open("ben");
      await soon(() => expect(late.closed).toEqual([COLLAB_CLOSE.notFound]));

      db.deleted.delete(task);
      collab.accessChanged("workspace");
      await soon(() =>
        expect(anna.provider.authorizedScope).toBe("read-write"),
      );
      expect(reader.provider.authorizedScope).toBe("readonly");
      // Nobody asks for what was refused, the browser has to send it again.
      anna.provider.forceSync();
      await soon(() => expect(anna.isSaved()).toBe(true));
      expect(storedText()).toBe("Start!");
      await soon(() => expect(reader.text.toString()).toBe("Start!"));
    },
  );

  it("ends the connection of who does not see the task any more", async () => {
    startWith("Start");
    const [anna, ben] = [await editing("anna"), await editing("ben")];
    db.rights.anna = null;
    anna.text.insert(5, "!");
    await soon(() => expect(anna.closed).toEqual([COLLAB_CLOSE.notFound]));
    expect(ben.closed).toEqual([]);
    expect(storedText()).toBe("Start");
  });
});

it("gives names of people and agents only to who may see the history", async () => {
  startWith("Start");
  const heard = async (account: string) => {
    const client = open(account);
    const messages: CollabMessage[] = [];
    client.provider.on("stateless", ({ payload }: { payload: string }) =>
      messages.push(JSON.parse(payload) as CollabMessage),
    );
    await soon(() => expect(client.isSaved()).toBe(true));
    return messages;
  };
  const anna = await heard("anna");
  const reader = await heard("reader");
  await soon(() =>
    expect(anna).toContainEqual({
      type: "names",
      replace: false,
      names: { [Object.keys(namesOf(anna))[0]!]: "Name reader" },
    }),
  );
  db.agents = { [log().length + 1]: ["aaaaaaaaaaaa"] };
  write((text) => `${text}!`);
  const agent = { type: "agent", blocks: ["aaaaaaaaaaaa"] };
  await soon(() => {
    expect(anna).toContainEqual({
      ...agent,
      by: { tokenName: "Nachtlauf", name: "Name anna" },
    });
    expect(reader).toEqual([{ ...agent, by: null }]);
  });
});
const namesOf = (messages: CollabMessage[]) =>
  Object.assign(
    {},
    ...messages.map((it) => (it.type === "names" ? it.names : {})),
  ) as Record<string, string>;
