// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { COLLAB_CLOSE } from "@/lib/pages/collab-protocol";
import { createTypes, FRAGMENT } from "@/lib/pages/collab/state";
import { hasChanges, readChanges, writeChange } from "../local-changes";
import {
  dismissText,
  forgetAccount,
  hasUnsavedPages,
  losePages,
  useRescuedText,
} from "../open-pages";
import { openPageSession, type PageSession } from "./page-session";
import { TestService } from "./test-service";

vi.setConfig({ testTimeout: 30_000 });
const soon = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 15_000, interval: 10 });

let service: TestService;
let account: string | null;
/** Another one for each test, since the device keeps what was written. */
let pageId: string;
let sessions: PageSession[] = [];
let count = 0;

beforeEach(() => {
  service = new TestService();
  const text = [{ type: "text", text: "Anfang" }];
  service.doc
    .getXmlFragment(FRAGMENT)
    .insert(0, createTypes([{ type: "paragraph", content: text }]));
  account = "anna";
  pageId = `page-${++count}`;
});
afterEach(async () => {
  while (rescued()) dismissText();
  sessions.forEach((session) => session.release());
  sessions = [];
  // Ends those that would go on until everything is confirmed.
  await Promise.all([forgetAccount("anna"), forgetAccount("bert")]);
});

function open(accountId = "anna") {
  const session = openPageSession({
    accountId,
    pageId,
    placeId: "place",
    whoAmI: async () => account,
    origin: "http://service.test",
    WebSocketPolyfill: service.WebSocket,
  });
  sessions.push(session);
  return session;
}
const rescued = () => renderHook(() => useRescuedText()).result.current;

const textIn = (doc: Y.Doc) => {
  const block = doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
  return block.get(0) as unknown as Y.XmlText;
};
const write = (session: PageSession, text: string) => {
  const shared = textIn(session.getState().doc!);
  shared.insert(shared.length, text);
};
const read = (doc: Y.Doc) => textIn(doc).toString();
const opened = async (session: PageSession) => {
  await soon(() => expect(session.getState().doc).not.toBeNull());
  return session;
};
const saved = (session: PageSession) =>
  soon(async () => {
    expect(session.getState().save).toBe("confirmed");
    expect(await readChanges("anna", pageId)).toEqual([]);
  });
const kept = (text: string, accountId = "anna") =>
  soon(async () => {
    const changes = await readChanges(accountId, pageId);
    expect(changes.map((it) => it.text)).toContain(text);
  });

describe("writing", () => {
  it("is sent together and gone from the device once it is confirmed", async () => {
    const session = await opened(open());
    expect(session.getState().save).toBe("confirmed");
    await soon(() => expect(service.received[0]).toHaveLength(1));
    service.isStoring = false;
    for (const letter of " und mehr") write(session, letter);
    expect(session.getState().save).toBe("saving");
    await soon(() => expect(service.received[0]).toHaveLength(2));
    await kept(" und mehr");
    const [change] = await readChanges("anna", pageId);
    // Never the page itself.
    expect(new TextDecoder().decode(change!.updates[0])).not.toContain(
      "Anfang",
    );

    service.isStoring = true;
    service.close(COLLAB_CLOSE.later);
    await saved(session);
    expect(read(service.doc)).toBe("Anfang und mehr");
  });

  it("is not taken for confirmed because of an earlier message", async () => {
    const session = await opened(open());
    await saved(session);
    service.isStoring = false;
    write(session, " eins");
    await soon(() => expect(service.received[0]).toHaveLength(2));
    write(session, " zwei");
    await soon(() => expect(service.received[0]).toHaveLength(3));
    const [socket] = service.sockets;
    socket!.answer((it) => it.writeSyncStatus(true));
    await soon(async () => {
      const [change] = await readChanges("anna", pageId);
      expect(change?.text).toBe(" zwei");
    });
    expect(session.getState().save).toBe("saving");
    socket!.answer((it) => it.writeSyncStatus(false));
    socket!.answer((it) => it.writeSyncStatus(true));
    await saved(session);
  });

  it("goes on without a connection, survives a reload and is joined", async () => {
    const session = await opened(open());
    service.isReachable = false;
    service.close(COLLAB_CLOSE.restart);
    write(session, " offline");
    await soon(() => expect(session.getState().isOffline).toBe(true));
    expect(session.getState().save).toBe("local");
    await kept(" offline");

    const [change] = await readChanges("anna", pageId);
    textIn(service.doc).insert(0, "Der ");
    // As after a reload: nothing but the device knows it.
    const next = open();
    await soon(() => expect(next.getState().save).toBe("local"));
    expect(next.getState().doc).toBeNull();
    service.isReachable = true;
    await opened(next);
    await soon(() => expect(read(service.doc)).toBe("Der Anfang offline"));
    await saved(next);
    await saved(session);
    expect(read(next.getState().doc!)).toBe("Der Anfang offline");
    expect(change).toBeDefined();
  });

  it("still reaches the service when the page is left", async () => {
    const session = await opened(open());
    service.isReachable = false;
    service.close(COLLAB_CLOSE.later);
    write(session, " später");
    session.release();
    service.isReachable = true;
    await soon(() => expect(read(service.doc)).toBe("Anfang später"));
    await soon(async () => expect(await hasChanges("anna")).toBe(false));
    await soon(() => expect(service.sockets.size).toBe(0));
  });

  it("offers a text whose block others removed meanwhile", async () => {
    const session = await opened(open());
    service.isReachable = false;
    service.close(COLLAB_CLOSE.restart);
    write(session, " mein Text");
    await kept(" mein Text");
    service.doc.getXmlFragment(FRAGMENT).delete(0, 1);
    service.isReachable = true;
    await soon(() =>
      expect(rescued()).toEqual({ reason: "removed", text: " mein Text" }),
    );
  });
});

describe("changes that are too large together", () => {
  const PARTS = ["a", "b", "c", "d", "e", "f"].map((it) => it.repeat(400_000));

  /** Writes all of them while there is no connection. */
  async function writeOffline() {
    const session = await opened(open());
    await saved(session);
    service.isReachable = false;
    service.close(COLLAB_CLOSE.restart);
    for (const part of PARTS) write(session, part);
    await kept(PARTS.join(""));
    return session;
  }
  const all = `Anfang${PARTS.join("")}`;

  it("arrive one after the other when the connection is back", async () => {
    const session = await writeOffline();
    service.isReachable = true;
    await saved(session);
    expect(rescued()).toBeUndefined();
    expect(read(service.doc) === all).toBe(true);
    expect(service.sockets.size).toBe(1);
    expect(service.received).toHaveLength(2);
    expect(service.received[1]!.length).toBeGreaterThan(2);

    write(session, " danach");
    await saved(session);
    expect(read(service.doc).endsWith("f danach")).toBe(true);
  });

  it("arrive after a reload, too", async () => {
    await writeOffline();
    const [change] = await readChanges("anna", pageId);
    // Nothing but the device knows it.
    await forgetAccount("anna");
    await writeChange(change!);
    service.isReachable = true;
    const next = await opened(open());
    await saved(next);
    expect(read(service.doc) === all).toBe(true);
    expect(rescued()).toBeUndefined();
    expect(read(next.getState().doc!) === all).toBe(true);
  });

  it("wait for the confirmation of the one before", async () => {
    const session = await writeOffline();
    service.isStoring = false;
    service.isReachable = true;
    await soon(() => expect(service.received[1]).toHaveLength(1));
    write(session, " mehr");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(service.received[1]).toHaveLength(1);
    expect(session.getState().save).toBe("saving");
    // What was not confirmed is still there for the next connection.
    service.isStoring = true;
    service.close(COLLAB_CLOSE.later);
    await saved(session);
    expect(read(service.doc) === `${all} mehr`).toBe(true);
  });

  it("are sent apart when they are written at once", async () => {
    const session = await opened(open());
    await saved(session);
    for (const part of PARTS) write(session, part);
    await saved(session);
    expect(rescued()).toBeUndefined();
    expect(service.received).toHaveLength(1);
    expect(read(service.doc) === all).toBe(true);
  });

  it("offer the text when a single one is too large", async () => {
    const session = await opened(open());
    await saved(session);
    const text = "x".repeat(1_000_001);
    write(session, text);
    write(session, " danach");
    await soon(() => expect(rescued()?.reason).toBe("too_large"));
    expect(rescued()!.text === `${text} danach`).toBe(true);
    await opened(session);
    expect(read(session.getState().doc!)).toBe("Anfang");
  });
});

describe("accounts", () => {
  it("never get what another one has written on the same device", async () => {
    const session = await opened(open());
    service.isReachable = false;
    service.close(COLLAB_CLOSE.restart);
    write(session, " geheim");
    await kept(" geheim");

    account = "bert";
    service.isReachable = true;
    const other = await opened(open("bert"));
    expect(read(other.getState().doc!)).toBe("Anfang");
    expect(other.getState().save).toBe("confirmed");
    expect(await readChanges("bert", pageId)).toEqual([]);
    // The page of the first account must not send in the name of the second.
    await soon(() => expect(session.getState().end).toBe("signed_out"));
    expect(read(service.doc)).toBe("Anfang");
    expect(await hasUnsavedPages("anna")).toBe(true);
  });

  it("count as unsaved for signing out, even if the device keeps nothing", async () => {
    const session = await opened(open());
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    service.isStoring = false;
    write(session, " nur hier");
    await soon(async () => expect(await hasUnsavedPages("anna")).toBe(true));
    expect(await hasChanges("anna")).toBe(false);
    expect(await hasUnsavedPages("bert")).toBe(false);
    await forgetAccount("anna");
    expect(await hasUnsavedPages("anna")).toBe(false);
    put.mockRestore();
  });

  it("leave nothing behind when they sign out", async () => {
    const session = await opened(open());
    service.isStoring = false;
    write(session, " privat");
    await kept(" privat");
    await forgetAccount("anna");
    expect(await hasChanges("anna")).toBe(false);
    expect(session.getState()).toMatchObject({ doc: null, end: "signed_out" });
    expect(rescued()).toBeUndefined();
  });
});

describe("a connection that ends", () => {
  async function writing(text = " verloren") {
    const session = await opened(open());
    service.isStoring = false;
    write(session, text);
    await kept(text);
    return session;
  }

  it.each(["restart", "later"] as const)("comes back after %s", async (why) => {
    const session = await writing();
    service.isStoring = true;
    service.close(COLLAB_CLOSE[why]);
    await saved(session);
    expect(service.received.length).toBe(2);
    expect(read(service.doc)).toBe("Anfang verloren");
  });

  it.each([
    ["forbidden", "read_only"],
    ["notFound", "gone"],
  ] as const)(
    "after %s offers the text once and keeps nothing",
    async (why, end) => {
      const session = await writing();
      service.close(COLLAB_CLOSE[why]);
      await soon(() => expect(session.getState().end).toBe(end));
      expect(session.getState().doc).toBeNull();
      expect(rescued()).toEqual({ reason: end, text: " verloren" });
      dismissText();
      expect(rescued()).toBeUndefined();
      await soon(async () => expect(await hasChanges("anna")).toBe(false));
      expect(service.received).toHaveLength(1);
    },
  );

  it("does the same when the right to edit goes while it stays open", async () => {
    const session = await writing();
    service.authorize("readonly");
    await soon(() => expect(session.getState().end).toBe("read_only"));
    expect(rescued()?.text).toBe(" verloren");
    await soon(() => expect(service.sockets.size).toBe(0));

    service.scope = "read-write";
    service.isStoring = true;
    session.retry();
    await opened(session);
    expect(read(session.getState().doc!)).toBe("Anfang");
  });

  it("offers what is on the device when the place is gone before it is read", async () => {
    await writeChange({
      id: "before",
      accountId: "anna",
      pageId,
      updates: [],
      text: "Von gestern",
      round: 1,
    });
    const session = open();
    await losePages("place");
    expect(rescued()).toEqual({ reason: "gone", text: "Von gestern" });
    expect(session.getState().end).toBe("gone");
    expect(await readChanges("anna", pageId)).toEqual([]);
  });

  it("offers the text when the whole place is gone", async () => {
    const session = await writing();
    losePages("elsewhere");
    expect(session.getState().end).toBeNull();
    losePages("place");
    expect(session.getState().end).toBe("gone");
    expect(rescued()?.text).toBe(" verloren");
  });

  it.each([
    [COLLAB_CLOSE.invalidChange, "refused"],
    [COLLAB_CLOSE.unknownTarget, "refused"],
    [COLLAB_CLOSE.pageTooLarge, "too_large"],
    [{ code: 1009, reason: "" }, "too_large"],
  ] as const)(
    "starts again without what was refused: %j",
    async (why, reason) => {
      const session = await writing();
      const { doc } = session.getState();
      service.isStoring = true;
      service.close(why);
      await soon(() => expect(session.getState().doc).not.toBe(doc));
      await opened(session);
      await soon(() => expect(service.received[1]).toHaveLength(1));
      // Nothing: neither the refused change nor the whole document.
      expect(service.received[1]![0]!.length).toBe(2);
      expect(read(session.getState().doc!)).toBe("Anfang");
      expect(rescued()).toEqual({ reason, text: " verloren" });
      await saved(session);
    },
  );

  it("offers all that was not stored, also what undo has brought back", async () => {
    const session = await opened(open());
    const page = session.getState().doc!.getXmlFragment(FRAGMENT);
    const paragraph = (text: string) =>
      createTypes([{ type: "paragraph", content: [{ type: "text", text }] }]);
    page.insert(1, paragraph("Gespeichert"));
    await saved(session);
    const history = new Y.UndoManager(page, { captureTimeout: 0 });
    page.delete(1, 1);
    await saved(session);

    service.isStoring = false;
    write(session, " geht weiter");
    history.undo();
    history.undo();
    write(session, " geht weiter");
    page.insert(page.length, paragraph("Zum Schluss"));
    await soon(() => expect(service.received[0]!.length).toBeGreaterThan(3));
    service.close(COLLAB_CLOSE.unknownTarget);
    await soon(() => expect(rescued()).toBeDefined());
    expect(rescued()!.text.split("\n")).toEqual([
      " geht weiter",
      "Gespeichert",
      "Zum Schluss",
    ]);
  });

  it.each([
    ["unauthenticated", "signed_out"],
    ["full", "full"],
    ["format", "outdated"],
    ["pageFormat", "newer_page"],
  ] as const)(
    "after %s keeps the text and does not try again",
    async (why, end) => {
      const session = await writing();
      service.close(COLLAB_CLOSE[why]);
      await soon(() => expect(session.getState().end).toBe(end));
      expect(session.getState().save).toBe("local");
      expect(rescued()).toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      expect(service.received).toHaveLength(1);
      await kept(" verloren");

      service.isStoring = true;
      session.retry();
      await saved(session);
      expect(read(service.doc)).toBe("Anfang verloren");
    },
  );

  it("keeps the text on the device when the page is left after that", async () => {
    const session = await writing();
    service.close(COLLAB_CLOSE.full);
    await soon(() => expect(session.getState().end).toBe("full"));
    session.release();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await kept(" verloren");
  });

  it("says so when the page could not be opened at all", async () => {
    service.refusal = COLLAB_CLOSE.full;
    const session = open();
    await soon(() => expect(session.getState().end).toBe("full"));
    expect(session.getState().doc).toBeNull();
    service.refusal = null;
    session.retry();
    await opened(session);
  });
});

describe("a page that is locked", () => {
  it("only reads at once and is written again over the same connection", async () => {
    const session = await opened(open());
    await saved(session);
    const { doc } = session.getState();
    service.lock(true);
    await soon(() => expect(session.getState().lock).toBe("locked"));
    expect(session.getState()).toMatchObject({ doc, end: null });
    expect(rescued()).toBeUndefined();

    service.lock(false);
    await soon(() => expect(session.getState().lock).toBeNull());
    expect(session.getState().doc).toBe(doc);
    expect(service.received).toHaveLength(1);
    write(session, " und weiter");
    await saved(session);
    expect(read(service.doc)).toBe("Anfang und weiter");
  });

  it("is known when it is opened, and is not taken for a right that is gone", async () => {
    service.scope = "readonly";
    service.protection = "locked";
    const session = await opened(open());
    expect(session.getState()).toMatchObject({ lock: "locked", end: null });
    expect(read(session.getState().doc!)).toBe("Anfang");
    service.lock(false);
    await soon(() => expect(session.getState().lock).toBeNull());
    service.authorize("readonly");
    await soon(() => expect(session.getState().end).toBe("read_only"));
  });

  it("says that the right is gone when it went while the page was locked", async () => {
    const session = await opened(open());
    service.lock(true);
    await soon(() => expect(session.getState().lock).toBe("locked"));
    service.lock(false);
    service.authorize("readonly");
    await soon(() => expect(session.getState().end).toBe("read_only"));
    expect(session.getState().lock).toBeNull();
  });

  it("gives back what was not stored, once, and never writes it", async () => {
    const session = await opened(open());
    service.isStoring = false;
    write(session, " zu spät");
    await kept(" zu spät");
    service.isStoring = true;
    service.lock(true);
    await soon(() =>
      expect(rescued()).toEqual({ reason: "locked", text: " zu spät" }),
    );
    expect(session.getState()).toMatchObject({ lock: "locked", end: null });
    await soon(() => expect(read(session.getState().doc!)).toBe("Anfang"));
    dismissText();
    expect(rescued()).toBeUndefined();
    await soon(async () => expect(await hasChanges("anna")).toBe(false));

    service.lock(false);
    await soon(() => expect(session.getState().lock).toBeNull());
    write(session, " neu");
    await saved(session);
    expect(read(service.doc)).toBe("Anfang neu");
    // Nor does it after a reload.
    const next = await opened(open());
    await saved(next);
    expect(read(service.doc)).toBe("Anfang neu");
    expect(rescued()).toBeUndefined();
  });

  it("offers only what is missing when the confirmation of the rest got lost", async () => {
    const session = await opened(open());
    service.isStoring = false;
    write(session, " gespeichert");
    await soon(() => expect(service.received[0]).toHaveLength(2));
    Y.applyUpdate(service.doc, service.received[0]![1]!);
    write(session, " verloren");
    await kept(" gespeichert verloren");
    service.lock(true);
    await soon(() => expect(rescued()?.text).toBe(" verloren"));
    await soon(() =>
      expect(read(session.getState().doc!)).toBe("Anfang gespeichert"),
    );
  });

  it.each([
    ["is closed for a change", () => service.close(COLLAB_CLOSE.locked)],
    [
      "was locked while there was no connection",
      () => {
        service.isReachable = false;
        service.close(COLLAB_CLOSE.restart);
        setTimeout(() => (service.isReachable = true), 100);
      },
    ],
  ])("does the same when it %s", async (_, end) => {
    const session = await opened(open());
    service.isStoring = false;
    write(session, " verloren");
    await kept(" verloren");
    service.scope = "readonly";
    service.protection = "locked";
    end();
    await soon(() =>
      expect(rescued()).toEqual({ reason: "locked", text: " verloren" }),
    );
    await soon(() => expect(read(session.getState().doc!)).toBe("Anfang"));
    expect(session.getState()).toMatchObject({ lock: "locked", end: null });
    expect(await hasChanges("anna")).toBe(false);
  });

  it("offers what an earlier visit left on the device, unless it was stored", async () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(service.doc));
    const typed = (text: string) => {
      const before = Y.encodeStateVector(doc);
      textIn(doc).insert(textIn(doc).length, text);
      return Y.encodeStateAsUpdate(doc, before);
    };
    const [stored, lost] = [typed(" da"), typed(" weg")];
    Y.applyUpdate(service.doc, stored);
    for (const [id, text, update] of [
      ["one", " da", stored],
      ["two", " weg", lost],
    ] as const) {
      const record = { id: `${pageId}-${id}`, accountId: "anna", pageId };
      await writeChange({ ...record, updates: [update], text, round: 1 });
    }
    service.scope = "readonly";
    service.protection = "locked";
    const session = await opened(open());
    expect(rescued()).toEqual({ reason: "locked", text: " weg" });
    expect(read(session.getState().doc!)).toBe("Anfang da");
    await soon(async () => expect(await hasChanges("anna")).toBe(false));
  });

  it("gives the text back also when the page was left meanwhile, and then closes", async () => {
    const session = await opened(open());
    service.isStoring = false;
    write(session, " unterwegs");
    session.release();
    await kept(" unterwegs");
    service.lock(true);
    await soon(() => expect(rescued()?.text).toBe(" unterwegs"));
    await soon(() => expect(service.sockets.size).toBe(0));
    expect(await hasChanges("anna")).toBe(false);
  });
});

describe("a page that only others may change", () => {
  it("only reads at once with that reason, and is written again once the account is among them", async () => {
    const session = await opened(open());
    await saved(session);
    service.protect("restricted", false);
    await soon(() => expect(session.getState().lock).toBe("restricted"));
    expect(session.getState().end).toBeNull();

    // The page stays restricted, only the right is another one.
    service.authorize("read-write");
    await soon(() => expect(session.getState().lock).toBeNull());
    expect(service.received).toHaveLength(1);
    write(session, " und weiter");
    await saved(session);
    expect(read(service.doc)).toBe("Anfang und weiter");
  });

  it("goes on for who is among them", async () => {
    const session = await opened(open());
    service.protect("restricted", true);
    write(session, " weiter");
    await saved(session);
    expect(session.getState()).toMatchObject({ lock: null, end: null });
    expect(read(service.doc)).toBe("Anfang weiter");
  });

  it("tells one reason from the other when it changes", async () => {
    const session = await opened(open());
    service.protect("locked", false);
    await soon(() => expect(session.getState().lock).toBe("locked"));
    service.protect("restricted", false);
    await soon(() => expect(session.getState().lock).toBe("restricted"));
  });

  it.each([
    ["is told so", () => service.protect("restricted", false)],
    [
      "is closed for a change",
      () => {
        service.scope = "readonly";
        service.protection = "restricted";
        service.close(COLLAB_CLOSE.restricted);
      },
    ],
  ])(
    "gives back what was not stored with that reason when it %s",
    async (_, end) => {
      const session = await opened(open());
      service.isStoring = false;
      write(session, " zu spät");
      await kept(" zu spät");
      end();
      await soon(() =>
        expect(rescued()).toEqual({ reason: "restricted", text: " zu spät" }),
      );
      expect(session.getState()).toMatchObject({
        lock: "restricted",
        end: null,
      });
      await soon(() => expect(read(session.getState().doc!)).toBe("Anfang"));
      expect(await hasChanges("anna")).toBe(false);
    },
  );
});

describe("presence", () => {
  it("knows whether there is a connection", async () => {
    const session = open();
    const isConnected = () => session.getState().presence?.isConnected();
    await soon(() => expect(session.getState().doc).not.toBeNull());
    expect(isConnected()).toBe(true);
    service.close(COLLAB_CLOSE.restart);
    await soon(() => expect(isConnected()).toBe(false));
    await soon(() => expect(isConnected()).toBe(true));
  });

  it("sets itself again after every connect, or the service would not take it", async () => {
    open();
    await soon(() => expect(Math.max(0, ...service.clocks)).toBeGreaterThan(0));
    const before = Math.max(...service.clocks);
    service.close(COLLAB_CLOSE.restart);
    await soon(() =>
      expect(Math.max(...service.clocks)).toBeGreaterThan(before),
    );
  });
});
