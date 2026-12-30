import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { GUEST_LIMITS } from "../guest-rules";
import { BoardCopy, type GuestRules } from "./copy";
import { BoardDocument } from "./document";
import type { Patch } from "./element";
import { add, shape, slowUpdate } from "./test-board";

const OWN = "https://qatlas-one.example/";
/** Client IDs as the service gives them away: the first who comes gets one, but none of the board. */
function rulesFor(copy: BoardCopy): GuestRules {
  const inBoard = Y.decodeStateVector(
    Y.encodeStateVectorFromUpdate(copy.state()),
  );
  const mine = new Set<number>();
  return {
    mayUse: (client) =>
      mine.has(client) ||
      (!inBoard.has(client) && mine.size < 100 && !!mine.add(client)),
    isRefused: (link) => link.startsWith(OWN),
  };
}
/** Somebody with the board open, and what the service holds of it. */
function guestOf(state: Uint8Array) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const board = new BoardDocument(doc);
  const copy = new BoardCopy([state]);
  const rules = rulesFor(copy);
  return {
    doc,
    copy,
    edit: (...patches: Patch[]) => board.edit(patches)!,
    join: (...changes: Uint8Array[]) => copy.joinAsGuest(changes, rules),
    draw: (...patches: Patch[]) =>
      copy.joinAsGuest([board.edit(patches)!], rules),
  };
}
const boardWith = (...patches: Patch[]) => {
  const board = BoardDocument.create();
  board.edit(patches);
  return board.state();
};
const elementsIn = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("elements");

describe("a change of a guest", () => {
  it("may be a whole drawing pasted at once, and a long line", () => {
    const guest = guestOf(boardWith(add(shape("a", "a0"))));
    const pasted = Array.from({ length: 500 }, (_, n) =>
      add(shape(`p${n}`, `a${n}`, { text: `Text ${n}` })),
    );
    expect(guest.draw(...pasted)).toMatchObject({
      status: "ok",
      clients: [guest.doc.clientID],
    });
    const points = (count: number) =>
      Array.from({ length: count }, (_, n) => [n / 3, n / 7]);
    const line = shape("f", "b", { type: "freedraw", points: points(2) });
    expect(guest.draw(add(line)).status).toBe("ok");
    for (let count = 4; count < 5_000; count = Math.ceil(count * 1.25)) {
      const set = { points: points(count) };
      expect(guest.draw({ id: "f", set }).status).toBe("ok");
    }
    expect(guest.copy.size).toBe(502);
  });

  it("may delete and change what others have drawn, and bring it back", () => {
    const element = shape("a", "a0", { x: 1 });
    const guest = guestOf(boardWith(add(element), add(shape("b", "a1"))));
    expect(guest.draw({ id: "a", set: { x: 2 } }).status).toBe("ok");
    expect(guest.draw({ id: "a", set: null }).status).toBe("ok");
    expect(guest.draw(add(element)).status).toBe("ok");
    // Together with everything the document has seen, as after an interruption.
    expect(guest.join(Y.encodeStateAsUpdate(guest.doc)).status).toBe("ok");
    guest.edit({ id: "b", set: { x: 9 } });
    const next = guest.edit(add(shape("c", "a2")));
    expect(guest.join(next)).toEqual({ status: "incomplete" });
    expect(guest.join(Y.encodeStateAsUpdate(guest.doc)).status).toBe("ok");
    expect([...guest.copy.ids()].toSorted()).toEqual(["a", "b", "c"]);
  });

  it("comes under client IDs of the guest alone", () => {
    const member = new Y.Doc();
    const board = new BoardDocument(member);
    board.edit([add(shape("a", "a0"))]);
    const guest = guestOf(Y.encodeStateAsUpdate(member));
    guest.doc.clientID = member.clientID;
    guest.copy.begin();
    expect(guest.draw({ id: "a", set: { x: 5 } })).toEqual({
      status: "invalid_change",
    });
    // Nothing of it was applied.
    expect(guest.copy.isIntact).toBe(true);
    const next = board.edit([{ id: "a", set: { x: 7 } }])!;
    expect(guest.copy.join(next).status).toBe("ok");
    expect(guest.copy.get("a")!.x).toBe(7);
  });

  it("does not hold up the service with many entries for one element", () => {
    const state = boardWith(add(shape("a", "a0")));
    const base = new Y.Doc();
    Y.applyUpdate(base, state);
    const before = Y.encodeStateVector(base);
    const fromMany = Array.from({ length: 2_000 }, () => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state);
      elementsIn(doc).get("a")!.set("x", 1);
      return Y.encodeStateAsUpdate(doc, before);
    });
    const one = guestOf(state);
    const elements = elementsIn(one.doc);
    const count = GUEST_LIMITS.changeEntries / 2 + 1;
    one.doc.transact(() => {
      for (let n = 0; n < count; n++) {
        elements.set(`n${n}`, new Y.Map([["", shape(`n${n}`, "a0")]]));
      }
    });
    for (const [guest, change] of [
      [guestOf(state), Y.mergeUpdates(fromMany)],
      [one, Y.encodeStateAsUpdate(one.doc, before)],
    ] as const) {
      guest.copy.begin();
      expect(guest.join(change)).toEqual({ status: "invalid_change" });
      expect(guest.copy.isIntact).toBe(true);
      expect(guest.copy.busyMs).toBeLessThan(2 * GUEST_LIMITS.changeMs);
    }
  });

  it("is given up when it takes long", () => {
    const state = boardWith(add(shape("a", "a0")));
    const { join, copy } = guestOf(state);
    const since = performance.now();
    expect(join(slowUpdate(state, "a"))).toEqual({ status: "invalid_change" });
    expect(performance.now() - since).toBeLessThan(2 * GUEST_LIMITS.changeMs);
    expect(copy.isIntact).toBe(false);
    expect(copy.busyMs).toBeGreaterThan(0.9 * GUEST_LIMITS.changeMs);
  });

  it("puts no link to the app there, and leaves those of others", () => {
    const link = `${OWN}workspaces/w`;
    const theirs = shape("a", "a0", { link });
    const state = boardWith(add(theirs), add(shape("b", "a1")));
    expect(guestOf(state).draw({ id: "a", set: { x: 5 } }).status).toBe("ok");
    const outside = { link: "https://example.org/" };
    expect(guestOf(state).draw({ id: "a", set: outside }).status).toBe("ok");
    const refused = { status: "invalid_change" };
    for (const patch of [
      { id: "b", set: { link } },
      { id: "a", set: { link: `${link}/projekte/p` } },
      add(shape("c", "a2", { link })),
    ]) {
      expect(guestOf(state).draw(patch)).toEqual(refused);
    }
    const guest = guestOf(state);
    expect(guest.draw({ id: "a", set: null }).status).toBe("ok");
    expect(guest.draw(add({ ...theirs, link: null })).status).toBe("ok");
    const other = guestOf(state);
    expect(other.draw({ id: "a", set: null }).status).toBe("ok");
    expect(other.draw(add(theirs))).toEqual(refused);
  });
});
