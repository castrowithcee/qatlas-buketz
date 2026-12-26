// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEditor } from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import { placeBlock } from "./document";
import { dropDraft, leftDraft, showDraft } from "./open-drafts";
import {
  createDraftSession,
  RETRY_MS,
  SAVE_AFTER_MS,
  type DraftServer,
  type SaveAnswer,
} from "./session";
import {
  documentOf,
  draftOf,
  editorOf,
  free,
  ME,
  note,
  TODAY,
} from "./test-draft";

const first = documentOf(free(note("a", 0), note("b", 1)));
const theirs = documentOf(free(note("c", 0)));

/** What is sent waits for an answer. */
function setUp(opened: AppEditor = editorOf(draftOf(first))) {
  const waiting: {
    sent: Parameters<DraftServer["save"]>[0];
    answer: (answer: SaveAnswer | null) => Promise<void>;
  }[] = [];
  const load = vi.fn<DraftServer["load"]>(async () => null);
  const session = createDraftSession(ME, opened, {
    save: (sent) =>
      new Promise((resolve, reject) => {
        waiting.push({
          sent,
          async answer(answer) {
            if (answer) resolve(answer);
            else reject(new TypeError("Failed to fetch"));
            await vi.advanceTimersByTimeAsync(0);
          },
        });
      }),
    load,
  });
  const lay = (id: string, y: number, gesture?: string) =>
    session.edit({
      type: "edit",
      change: (document) =>
        placeBlock(document, TODAY, id.padEnd(12, "0"), {
          ...{ x: 0, y, w: 12, h: 1 },
        }),
      ...(gesture && { gesture }),
    });
  const stored = (document: AppDocument, version: number): SaveAnswer => ({
    ...{ status: "saved", version, draft: draftOf(document, version) },
  });
  const rowOf = (id: string, document = session.getState().history.document) =>
    document.pages[0]!.blocks.find((block) => block.id.startsWith(id))?.y;
  return { session, waiting, load, lay, stored, rowOf };
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("saving", () => {
  it("comes shortly after the last change, with all of them in one", async () => {
    const { session, waiting, lay, stored, rowOf } = setUp();
    expect(session.getState().isSaved).toBe(true);
    lay("a", 5);
    await wait(SAVE_AFTER_MS - 1);
    lay("b", 9);
    await wait(SAVE_AFTER_MS - 1);
    expect(waiting).toHaveLength(0);
    expect(session.getState()).toMatchObject({ isSaved: false, problem: null });
    await wait(1);
    const [{ sent, answer }] = waiting as [(typeof waiting)[0]];
    expect(sent.version).toBe(1);
    expect([rowOf("a", sent.document), rowOf("b", sent.document)]).toEqual([
      5, 9,
    ]);
    await answer(stored(sent.document, 2));
    expect(session.getState()).toMatchObject({ isSaved: true });
    expect(session.getState().draft.version).toBe(2);
    await wait(60_000);
    expect(waiting).toHaveLength(1);
  });

  it("never sends two at once, and again what came meanwhile", async () => {
    const { session, waiting, lay, stored, rowOf } = setUp();
    lay("a", 5);
    await wait(SAVE_AFTER_MS);
    lay("a", 6);
    await wait(10 * SAVE_AFTER_MS);
    expect(waiting).toHaveLength(1);
    await waiting[0]!.answer(stored(waiting[0]!.sent.document, 2));
    expect(rowOf("a")).toBe(6);
    expect(session.getState().isSaved).toBe(false);
    await wait(SAVE_AFTER_MS);
    expect(waiting).toHaveLength(2);
    expect(waiting[1]!.sent.version).toBe(2);
    expect(rowOf("a", waiting[1]!.sent.document)).toBe(6);
    await waiting[1]!.answer(stored(waiting[1]!.sent.document, 3));
    expect(session.getState().isSaved).toBe(true);
  });

  it("sends nothing when the change was taken back", async () => {
    const { session, waiting, lay } = setUp();
    lay("a", 5);
    session.edit({ type: "undo" });
    expect(session.getState().isSaved).toBe(true);
    await wait(SAVE_AFTER_MS);
    expect(waiting).toHaveLength(0);
  });

  it("keeps everything without an answer and tries again, later each time", async () => {
    const { session, waiting, lay, stored } = setUp();
    lay("a", 5);
    await wait(SAVE_AFTER_MS);
    await waiting[0]!.answer(null);
    expect(session.getState()).toMatchObject({
      isSaved: false,
      problem: { kind: "no_answer" },
    });
    await wait(RETRY_MS);
    expect(waiting).toHaveLength(2);
    await waiting[1]!.answer(null);
    await wait(RETRY_MS);
    expect(waiting).toHaveLength(2);
    await wait(RETRY_MS);
    await waiting[2]!.answer(stored(waiting[2]!.sent.document, 2));
    expect(session.getState()).toMatchObject({ isSaved: true, problem: null });
  });

  it("knows its own draft when only the answer to it was lost", async () => {
    const { session, waiting, lay, rowOf } = setUp();
    lay("a", 5);
    await wait(SAVE_AFTER_MS);
    const { sent } = waiting[0]!;
    await waiting[0]!.answer(null);
    lay("b", 9);
    await wait(SAVE_AFTER_MS);
    await waiting[1]!.answer({
      status: "conflict",
      draft: draftOf(structuredClone(sent.document), 2),
    });
    expect(session.getState()).toMatchObject({ conflict: null, problem: null });
    await wait(0);
    expect(waiting[2]!.sent.version).toBe(2);
    expect(rowOf("b", waiting[2]!.sent.document)).toBe(9);
  });

  it("does not repeat what was refused until something is changed", async () => {
    const { session, waiting, lay } = setUp();
    lay("a", 5);
    await wait(SAVE_AFTER_MS);
    const gap = {
      ...{ pageId: TODAY, blockId: "a", part: "field", id: "f" },
      ...{ reason: "missing", value: false },
    };
    await waiting[0]!.answer({
      ...{ status: "refused", gaps: [gap as never], issues: [] },
    });
    expect(session.getState().problem).toMatchObject({ kind: "refused" });
    await wait(60_000);
    expect(waiting).toHaveLength(1);
    lay("a", 7);
    expect(session.getState().problem).toBeNull();
    await wait(SAVE_AFTER_MS);
    expect(waiting).toHaveLength(2);
  });

  it("ends with the base in the archive, and changes nothing there", async () => {
    const { session, waiting, lay, rowOf } = setUp();
    lay("a", 5);
    await wait(SAVE_AFTER_MS);
    await waiting[0]!.answer({ status: "archived" });
    expect(session.getState()).toMatchObject({
      ...{ isArchived: true, isSaved: false, problem: { kind: "archived" } },
    });
    lay("a", 8);
    expect(rowOf("a")).toBe(5);
  });

  it("goes on once the base is back from the archive", async () => {
    const { session, waiting, load, lay } = setUp();
    lay("a", 5);
    load.mockResolvedValue(editorOf(draftOf(first), { isArchived: true }));
    session.load();
    await wait(60_000);
    expect(session.getState().problem).toEqual({ kind: "archived" });
    expect(waiting).toHaveLength(0);
    load.mockResolvedValue(editorOf(draftOf(first)));
    session.load();
    await wait(1);
    expect(waiting).toHaveLength(1);
  });
});

describe("a draft of somebody else", () => {
  const theirDraft = draftOf(theirs, 2);

  it("is shown when nothing of the own is unsaved, and told", async () => {
    const { session, load, waiting, rowOf } = setUp();
    load.mockResolvedValue(editorOf(theirDraft));
    session.load();
    await wait(0);
    expect(rowOf("c")).toBe(0);
    expect(session.getState()).toMatchObject({ isSaved: true, conflict: null });
    expect(session.getState().news).toBe(
      "Mia Vogt hat den Entwurf geändert. Du siehst jetzt den neuen Stand.",
    );
    // The own one is a step back, and stored over the version that is known.
    session.edit({ type: "undo" });
    expect(rowOf("a")).toBe(0);
    expect(session.getState().news).toMatch(/an anderer Stelle geändert/);
    await wait(SAVE_AFTER_MS);
    expect(waiting[0]!.sent).toEqual({ version: 2, document: first });
  });

  it("holds saving back as long as there is something of the own", async () => {
    const { session, waiting, lay } = setUp();
    lay("a", 5);
    await wait(SAVE_AFTER_MS);
    await waiting[0]!.answer({ status: "conflict", draft: theirDraft });
    expect(session.getState()).toMatchObject({
      isSaved: false,
      conflict: { by: "Mia Vogt hat den Entwurf geändert" },
    });
    lay("a", 6);
    session.edit({ type: "undo" });
    session.save();
    await wait(60_000);
    expect(waiting).toHaveLength(1);
  });

  it("can be taken, with the own one as a step back", async () => {
    const { session, waiting, lay, stored, rowOf } = setUp();
    lay("a", 5);
    await wait(SAVE_AFTER_MS);
    await waiting[0]!.answer({ status: "conflict", draft: theirDraft });
    session.takeTheirs();
    expect(session.getState()).toMatchObject({ isSaved: true, conflict: null });
    expect(rowOf("c")).toBe(0);
    session.edit({ type: "undo" });
    expect(rowOf("a")).toBe(5);
    await wait(SAVE_AFTER_MS);
    expect(waiting[1]!.sent.version).toBe(2);
    await waiting[1]!.answer(stored(waiting[1]!.sent.document, 3));
    expect(session.getState().isSaved).toBe(true);
  });

  it("can be replaced by the own one, and stays a step back", async () => {
    const { session, waiting, lay, rowOf } = setUp();
    lay("a", 5);
    await wait(SAVE_AFTER_MS);
    await waiting[0]!.answer({ status: "conflict", draft: theirDraft });
    session.keepMine();
    expect(waiting[1]!.sent.version).toBe(2);
    expect(rowOf("a", waiting[1]!.sent.document)).toBe(5);
    // Once more somebody was quicker.
    await waiting[1]!.answer({
      status: "conflict",
      draft: draftOf(documentOf(free(note("d", 0))), 3),
    });
    expect(session.getState().conflict?.draft.version).toBe(3);
    session.edit({ type: "undo" });
    expect(rowOf("c")).toBe(0);
  });

  it("is noticed as well when it came right after the own one", async () => {
    const { session, waiting, lay, rowOf } = setUp();
    lay("a", 5);
    await wait(SAVE_AFTER_MS);
    await waiting[0]!.answer({
      ...{ status: "saved", version: 2, draft: draftOf(theirs, 3) },
    });
    expect(rowOf("c")).toBe(0);
    expect(session.getState().news).toMatch(/^Mia Vogt hat/);
    session.edit({ type: "undo" });
    expect(rowOf("a")).toBe(5);
  });

  it("is not taken for it what is just being saved", async () => {
    const { session, waiting, load, lay, stored } = setUp();
    lay("a", 5);
    await wait(SAVE_AFTER_MS);
    session.load();
    await wait(0);
    expect(load).not.toHaveBeenCalled();
    const { sent, answer } = waiting[0]!;
    load.mockResolvedValue(editorOf(draftOf(sent.document, 2)));
    await answer(stored(sent.document, 2));
    expect(load).toHaveBeenCalledTimes(1);
    expect(session.getState()).toMatchObject({
      ...{ news: null, conflict: null, isSaved: true },
    });
  });

  it("names the own account when it was another window", async () => {
    const { session, load } = setUp();
    const own = {
      type: "account" as const,
      tokenName: null,
      account: { id: ME, name: "Ich" },
    };
    load.mockResolvedValue(editorOf({ ...theirDraft, changedBy: own }));
    session.load();
    await wait(0);
    expect(session.getState().news).toMatch(
      /^Du hast den Entwurf an anderer Stelle geändert\./,
    );
  });
});

it("tells new gaps and keeps the objects of everything that stays the same", async () => {
  const { session, load, lay, rowOf } = setUp();
  lay("a", 5);
  const before = session.getState();
  const gaps = [{ pageId: TODAY, blockId: "b".padEnd(12, "0") }] as never;
  load.mockResolvedValue(
    structuredClone(editorOf(draftOf(first, 1, { gaps }))),
  );
  session.load();
  await wait(0);
  const after = session.getState();
  expect(after.draft.gaps).toHaveLength(1);
  expect(rowOf("a")).toBe(5);
  expect(after.options).toBe(before.options);
  expect(after.draft.fields).toBe(before.draft.fields);
  expect(after.draft.pages[0]!.blocks[0]).toBe(
    before.draft.pages[0]!.blocks[0],
  );
});

describe("leaving", () => {
  const app = { baseId: "base", appId: "app" };
  const asks = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it("waits for the last answer, and tells when it does not come", async () => {
    const { session, waiting, lay, stored } = setUp();
    expect(await session.settle()).toBe(true);
    lay("a", 5);
    const saved = session.settle();
    await waiting[0]!.answer(stored(waiting[0]!.sent.document, 2));
    expect(await saved).toBe(true);
    lay("a", 6);
    const failed = session.settle();
    await waiting[1]!.answer(null);
    expect(await failed).toBe(false);
  });

  it("asks while something is unsaved, and goes on with it when opened again", async () => {
    const { session, waiting, lay, stored } = setUp();
    const leave = showDraft(ME, app, session);
    expect(asks()).toBe(false);
    lay("a", 5);
    expect(asks()).toBe(true);
    leave();
    await waiting[0]!.answer(null);
    expect(leftDraft(ME, "app")).toBe(session);
    expect(leftDraft("other", "app")).toBeUndefined();
    const again = showDraft(ME, app, session);
    again();
    expect(asks()).toBe(true);
    await waiting[1]!.answer(stored(waiting[1]!.sent.document, 2));
    expect(leftDraft(ME, "app")).toBeUndefined();
    expect(asks()).toBe(false);
  });

  it("forgets what was given up", async () => {
    const { session, waiting, lay } = setUp();
    showDraft(ME, app, session);
    lay("a", 5);
    dropDraft(ME, "app");
    expect(asks()).toBe(false);
    await wait(60_000);
    expect(waiting).toHaveLength(0);
  });
});
