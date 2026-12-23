// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  COLLAB_CLOSE,
  collabTaskName,
  collabTaskPath,
} from "@/lib/pages/collab-protocol";
import { createTypes, FRAGMENT } from "@/lib/pages/collab/state";
import { readChanges } from "../local-changes";
import {
  forgetAccount,
  loseDescription,
  losePages,
  takeRescuedTexts,
} from "../open-pages";
import { openPageSession, type PageSession } from "./page-session";
import { TestService } from "./test-service";

vi.setConfig({ testTimeout: 30_000 });
const soon = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 15_000, interval: 10 });

let service: TestService;
let taskId: string;
let session: PageSession;
let count = 0;

const textIn = (doc: Y.Doc) => {
  const block = doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
  return block.get(0) as unknown as Y.XmlText;
};
const read = (doc = service.doc) => textIn(doc).toString();
const write = (text: string) => {
  const shared = textIn(session.getState().doc!);
  shared.insert(shared.length, text);
};
const kept = async () =>
  (await readChanges("anna", collabTaskName(taskId))).map(({ text }) => text);
const ends = (end: string | null) =>
  soon(() => expect(session.getState().end).toBe(end));
const saved = (text: string) =>
  soon(async () => {
    expect(read()).toBe(text);
    expect(session.getState()).toMatchObject({ save: "confirmed", end: null });
    expect(await kept()).toEqual([]);
  });
function open() {
  session = openPageSession({
    accountId: "anna",
    taskId,
    placeId: "project",
    whoAmI: async () => "anna",
    origin: "http://service.test",
    WebSocketPolyfill: service.WebSocket,
  });
  return soon(() => expect(session.getState().doc).not.toBeNull());
}

beforeEach(async () => {
  service = new TestService();
  const text = [{ type: "text", text: "Anfang" }];
  service.doc
    .getXmlFragment(FRAGMENT)
    .insert(0, createTypes([{ type: "paragraph", content: text }]));
  taskId = `task-${++count}`;
  await open();
});
afterEach(async () => {
  session.release();
  await forgetAccount("anna");
  takeRescuedTexts();
});

describe("the description of a task", () => {
  it("has an address and a name of its own", async () => {
    write(" und mehr");
    await saved("Anfang und mehr");
    expect(service.documents).toEqual([
      `${collabTaskPath(taskId)} ${collabTaskName(taskId)}`,
    ]);
  });

  it("keeps the text while the task is in the trash and stores it afterwards", async () => {
    service.isStoring = false;
    write(" halb fertig");
    await soon(async () => expect(await kept()).toEqual([" halb fertig"]));
    service.authorize("readonly");
    await ends("read_only");
    expect(read(session.getState().doc!)).toBe("Anfang halb fertig");
    expect(session.getState().save).toBe("local");
    expect(service.sockets.size).toBe(1);

    service.isStoring = true;
    service.authorize("read-write");
    await saved("Anfang halb fertig");
    expect(takeRescuedTexts()).toEqual([]);
  });

  it("does so, too, when the connection broke meanwhile and is refused", async () => {
    service.isStoring = false;
    write(" halb fertig");
    service.authorize("readonly");
    await ends("read_only");
    service.refusal = COLLAB_CLOSE.notFound;
    service.close({ code: 1006, reason: "" });
    await ends("gone");
    expect(read(session.getState().doc!)).toBe("Anfang halb fertig");
    expect(await kept()).toEqual([" halb fertig"]);

    service.refusal = null;
    service.scope = "read-write";
    service.isStoring = true;
    session.retry();
    await saved("Anfang halb fertig");
  });

  it("is sent after a reload when the task is back", async () => {
    service.isStoring = false;
    write(" halb fertig");
    service.close(COLLAB_CLOSE.notFound);
    await ends("gone");
    session.release();
    expect(await kept()).toEqual([" halb fertig"]);
    service.isStoring = true;
    await open();
    await saved("Anfang halb fertig");
  });

  it.each(["shown", "left"])(
    "offers the text once when the right is gone for good, while it is %s",
    async (how) => {
      service.isStoring = false;
      write(" verloren");
      await soon(async () => expect(await kept()).toHaveLength(1));
      service.authorize("readonly");
      await ends("read_only");
      if (how === "left") session.release();
      await loseDescription("anna", collabTaskName(taskId), "read_only");
      expect(takeRescuedTexts()).toEqual([
        { reason: "read_only", text: " verloren", isTask: true },
      ]);
      expect(await kept()).toEqual([]);
      await loseDescription("anna", collabTaskName(taskId), "read_only");
      expect(takeRescuedTexts()).toEqual([]);
    },
  );

  it("offers the text when the device keeps nothing and the task is left", async () => {
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(() => {
        throw new Error("No storage");
      });
    service.isStoring = false;
    write(" nur hier");
    service.authorize("readonly");
    await soon(() => expect(session.getState().save).toBe("failed"));
    await ends("read_only");
    session.release();
    expect(takeRescuedTexts()).toEqual([
      { reason: "read_only", text: " nur hier", isTask: true },
    ]);
    put.mockRestore();
  });

  it("goes with its project, and not to another account", async () => {
    service.isStoring = false;
    write(" verloren");
    await soon(async () => expect(await kept()).toHaveLength(1));
    await loseDescription("bert", collabTaskName(taskId), "gone");
    expect(takeRescuedTexts()).toEqual([]);
    await losePages("project");
    expect(takeRescuedTexts()).toEqual([
      { reason: "gone", text: " verloren", isTask: true },
    ]);
    expect(await kept()).toEqual([]);
  });
});
