import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { BoardCopy } from "./copy";
import { BoardDocument, BoardStateError } from "./document";
import type { BoardElement, Fields, Patch } from "./element";
import { MAX_ELEMENTS } from "./limits";
import { keysBetween } from "./order";
import { add, arrow, bindingTo, createRandom, shape, text } from "./test-board";
import { BoardView, viewOf } from "./view";

const shown = (board: BoardDocument) =>
  JSON.stringify(viewOf(board.all()), (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort())
      : value,
  );

/** People who have the same elements. What each changes waits until it is delivered. */
function people(elements: BoardElement[], count = 2) {
  const first = BoardDocument.create(elements);
  const docs = Array.from({ length: count }, () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, first.state());
    return doc;
  });
  const boards = docs.map((doc) =>
    BoardDocument.load([Y.encodeStateAsUpdate(doc)]),
  );
  const waiting: { from: number; update: Uint8Array }[] = [];
  return {
    boards,
    waiting,
    edit(n: number, patches: Patch[]) {
      const update = boards[n]!.edit(patches);
      if (update) waiting.push({ from: n, update });
    },
    deliver(isReversed = false) {
      const changes = waiting.splice(0);
      if (isReversed) changes.reverse();
      for (const { from, update } of changes) {
        boards.forEach((board, n) => {
          if (n !== from) Y.applyUpdate(board["doc"], update);
        });
      }
    },
  };
}

/** Both change without knowing of each other, delivered in both orders. */
function both(elements: BoardElement[], one: Patch[], two: Patch[]) {
  return [false, true].map((isReversed) => {
    const { boards, edit, deliver } = people(elements);
    edit(0, one);
    edit(1, two);
    deliver(isReversed);
    expect(shown(boards[0]!)).toBe(shown(boards[1]!));
    return boards[0]!;
  });
}

const change = (id: string, set: Patch["set"]): Patch => ({ id, set });

describe("changes at the same time", () => {
  it("keeps different fields of one element", () => {
    for (const board of both(
      [shape("a", "a0")],
      [change("a", { x: 100, y: 50 })],
      [change("a", { strokeColor: "#e03131" })],
    )) {
      expect(board.get("a")).toMatchObject({
        x: 100,
        y: 50,
        strokeColor: "#e03131",
      });
    }
  });

  it("lets one author win all fields both changed", () => {
    for (const board of both(
      [shape("a", "a0")],
      [change("a", { x: 100, y: 1 })],
      [change("a", { x: 200, y: 2 })],
    )) {
      const { x, y } = board.get("a")!;
      expect([
        [100, 1],
        [200, 2],
      ]).toContainEqual([x, y]);
    }
  });

  it("lets deleting win, and only a whole element come back", () => {
    for (const board of both(
      [shape("a", "a0")],
      [change("a", null)],
      [change("a", { x: 100 })],
    )) {
      expect(board.size).toBe(0);
    }
    const { boards, edit, deliver } = people([shape("a", "a0", { x: 7 })]);
    const whole = boards[0]!.get("a")!;
    edit(0, [change("a", null)]);
    deliver();
    edit(1, [change("a", { x: 5 })]);
    deliver();
    expect(boards.map(({ size }) => size)).toEqual([0, 0]);
    edit(0, [{ id: "a", set: whole, whole }]);
    deliver();
    expect(boards[1]!.get("a")!.x).toBe(7);
  });

  it("keeps two arrows bound to one shape", () => {
    const [board] = both(
      [shape("box", "a0"), arrow("one", "a1"), arrow("two", "a2")],
      [change("one", { endBinding: bindingTo("box") })],
      [change("two", { startBinding: bindingTo("box") })],
    );
    expect(viewOf(board!.all())[0]!.boundElements).toEqual([
      { type: "arrow", id: "one" },
      { type: "arrow", id: "two" },
    ]);
  });

  it("keeps unknown fields and types", () => {
    const [board] = both(
      [
        shape("a", "a0", { future: { deep: [1, { b: 2 }] } }),
        { id: "new", type: "hologram", index: "a1", rays: [1] },
      ],
      [change("a", { x: 5 })],
      [change("new", { rays: [3] })],
    );
    expect(board!.get("a")).toMatchObject({ future: { deep: [1, { b: 2 }] } });
    expect(board!.get("new")).toMatchObject({ type: "hologram", rays: [3] });
  });

  it("converges for three people whatever happens", () => {
    for (let seed = 1; seed <= 10; seed++) {
      const random = createRandom(seed);
      const elements = keysBetween(null, null, 10).map((index, n) =>
        shape(`s${n}`, index),
      );
      const { boards, edit, deliver } = people(elements, 3);
      const views = boards.map((board) => new BoardView(board, board.ids()));
      for (let step = 0; step < 100; step++) {
        const n = Math.floor(random() * 3);
        const view = views[n]!;
        view.update(
          new Set([...view.elements.map((e) => e.id), ...boards[n]!.ids()]),
        );
        const list = view.elements;
        const pick = () => list[Math.floor(random() * list.length)];
        const [one, other] = [pick(), pick()];
        if (!one || !other) continue;
        const at = Math.floor(random() * list.length);
        const [index] = keysBetween(
          (list[at - 1]?.index as string) ?? null,
          (list[at]?.index as string) ?? null,
          1,
        );
        const patches: Patch[] = [
          change(one.id, { x: step }),
          change(one.id, null),
          change(one.id, { index }),
          change(one.id, { index: random() > 0.5 ? "a1" : "?" }),
          add(text(`t${seed}-${step}`, index!, { containerId: other.id })),
          add(
            arrow(`r${seed}-${step}`, index!, {
              startBinding: bindingTo(one.id),
              endBinding: bindingTo(other.id),
            }),
          ),
        ];
        edit(
          n,
          view.withOrder([patches[Math.floor(random() * patches.length)]!]),
        );
        if (random() > 0.8) deliver(random() > 0.5);
      }
      deliver();
      expect(new Set(boards.map(shown)).size).toBe(1);
    }
  });
});

describe("repairs", () => {
  it("shows bindings to missing elements as empty, without storing that", () => {
    const board = BoardDocument.create([
      text("label", "a0", { containerId: "gone" }),
      arrow("line", "a1", { startBinding: bindingTo("gone") }),
      shape("framed", "a2", { frameId: "gone" }),
    ]);
    const [label, line, framed] = viewOf(board.all());
    expect(label!.containerId).toBeNull();
    expect(line!.startBinding).toBeNull();
    expect(framed!.frameId).toBeNull();
    expect(board.get("label")!.containerId).toBe("gone");
  });

  it("gives a container the text with the lower ID", () => {
    const view = viewOf([
      shape("box", "a0"),
      text("two", "a1", { containerId: "box" }),
      text("one", "a2", { containerId: "box" }),
    ]);
    expect(view[0]!.boundElements).toEqual([{ type: "text", id: "one" }]);
    expect(view.map((e) => e.containerId)).toEqual([undefined, null, "box"]);
  });

  it("orders and repairs any index the same for everybody", () => {
    const elements = [
      shape("empty", ""),
      shape("text", "not an index!"),
      shape("zero", "a00"),
      shape("one", "a1"),
      shape("same", "a1"),
      shape("two", "a2"),
    ];
    for (const some of [elements, elements.toReversed()]) {
      const view = viewOf(some);
      expect(view.map((e) => e.id).join()).toBe("one,same,two,empty,text,zero");
      const indexes = view.map((e) => e.index as string);
      expect(indexes.toSorted()).toEqual(indexes);
      expect(new Set(indexes).size).toBe(elements.length);
    }
  });

  it("updates step by step like a new view", () => {
    const board = BoardDocument.create([shape("a", "a0"), shape("b", "a1")]);
    const view = new BoardView(board, board.ids());
    board.edit([
      change("a", null),
      add(arrow("c", "a1", { startBinding: bindingTo("b") })),
    ]);
    view.update(["a", "c"]);
    expect(view.elements).toEqual(viewOf(board.all()));
  });
});

describe("loading and rewriting", () => {
  it("never reads damaged bytes as an empty board", () => {
    const state = BoardDocument.create([shape("a", "a0")]).state();
    for (const bytes of [
      [],
      [new Uint8Array([1, 2, 3])],
      [state.slice(0, state.length - 4)],
    ]) {
      expect(() => BoardDocument.load(bytes)).toThrow(BoardStateError);
    }
    const other = new Y.Doc();
    other.getArray("elements").insert(0, [1]);
    expect(() => BoardDocument.load([Y.encodeStateAsUpdate(other)])).toThrow(
      BoardStateError,
    );
  });

  it("is small again when written anew", () => {
    const board = BoardDocument.create([shape("a", "a0"), shape("b", "a1")]);
    for (let n = 0; n < 500; n++) board.edit([change("a", { x: n, y: n })]);
    const fresh = board.rewrite();
    expect(shown(fresh)).toBe(shown(board));
    expect(fresh.state().length).toBeLessThan(board.state().length / 2);
  });

  it("holds what was replaced until it is written anew", () => {
    const holds = (board: BoardDocument, value: string) =>
      Buffer.from(board.state()).toString("latin1").includes(value);
    const board = BoardDocument.create([text("a", "a0", { text: "Entwurf" })]);
    board.edit([change("a", { note: "Zusatz" })]);
    expect(board.hasCoveredValues()).toBe(false);
    board.edit([change("a", { text: "Zweiter" })]);
    board.edit([change("a", { text: "Fertig" })]);
    // Only the first value stays.
    expect(holds(board, "Zweiter")).toBe(false);
    expect(holds(board, "Entwurf")).toBe(true);
    expect(board.hasCoveredValues()).toBe(true);
    const fresh = board.rewrite();
    expect(holds(fresh, "Entwurf")).toBe(false);
    expect(fresh.hasCoveredValues()).toBe(false);
    expect(shown(fresh)).toBe(shown(board));
  });
});

describe("checking a change before it is stored", () => {
  const stored = () => BoardDocument.create([shape("a", "a0")]).state();

  /** What a client would send after `work`. */
  function sent(state: Uint8Array, work: (doc: Y.Doc) => void) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    const before = Y.encodeStateVector(doc);
    work(doc);
    return Y.encodeStateAsUpdate(doc, before);
  }
  const entry = (doc: Y.Doc, id: string) =>
    doc.getMap<Y.Map<unknown>>("elements").get(id)!;
  const insert = (doc: Y.Doc, id: string, base: unknown) =>
    doc.getMap("elements").set(id, new Y.Map([["", base]]));

  it("names the changed elements", () => {
    const state = stored();
    const result = new BoardCopy([state]).join(
      sent(state, (doc) => {
        entry(doc, "a").set("x", 5);
        insert(doc, "b", shape("b", "a1"));
      }),
    );
    expect(result).toMatchObject({ status: "ok" });
    expect(result.status === "ok" && result.change!.ids.sort()).toEqual([
      "a",
      "b",
    ]);
  });

  it("removes a link that is not allowed and sends that along", () => {
    const state = stored();
    const update = sent(state, (doc) =>
      entry(doc, "a").set("link", "javascript:alert(1)"),
    );
    const result = new BoardCopy([state]).join(update);
    if (result.status !== "ok") throw new Error(result.status);
    const board = BoardDocument.load([state, result.change!.update]);
    expect(board.get("a")!.link).toBeNull();
  });

  it("leaves out the fields that name a file to an editor", () => {
    const state = stored();
    const fileId = crypto.randomUUID();
    const copy = new BoardCopy([state]);
    const result = copy.join(
      sent(state, (doc) => {
        entry(doc, "a").set("fileId", fileId);
        insert(doc, "b", shape("b", "a1", { type: "image", fileId }));
      }),
    );
    expect(result).toMatchObject({ status: "ok", change: { newFiles: [] } });
    for (const id of ["a", "b"]) {
      expect(copy.get(id)).not.toHaveProperty("fileId");
    }
  });

  it.each<[string, (doc: Y.Doc) => void]>([
    ["NaN", (doc) => entry(doc, "a").set("x", NaN)],
    [
      "bytes of an image",
      (doc) => entry(doc, "a").set("u", "data:image/png;base64,AA=="),
    ],
    ["a shared type as value", (doc) => entry(doc, "a").set("u", new Y.Map())],
    ["another root", (doc) => doc.getMap("more").set("k", 1)],
    [
      "an element that is no map",
      (doc) => doc.getMap("elements").set("b", "x"),
    ],
    ["another ID", (doc) => insert(doc, "b", shape("c", "a1"))],
    [
      "a dangerous key",
      (doc) =>
        insert(doc, "b", JSON.parse('{"id":"b","type":"x","prototype":1}')),
    ],
    [
      "a too large element",
      (doc) => entry(doc, "a").set("u", "x".repeat(300_000)),
    ],
  ])("refuses %s", (_, work) => {
    const state = stored();
    expect(new BoardCopy([state]).join(sent(state, work))).toEqual({
      status: "invalid_change",
    });
  });

  it("waits for what it builds on and refuses garbage", () => {
    const state = stored();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    entry(doc, "a").set("x", 1);
    const before = Y.encodeStateVector(doc);
    entry(doc, "a").set("x", 2);
    expect(
      new BoardCopy([state]).join(Y.encodeStateAsUpdate(doc, before)),
    ).toEqual({ status: "incomplete" });
    expect(new BoardCopy([state]).join(new Uint8Array([9, 9, 9]))).toEqual({
      status: "invalid_change",
    });
  });

  it("takes no more elements than a board may have", () => {
    const full = BoardDocument.create(
      Array.from({ length: MAX_ELEMENTS }, (_, n) => shape(`s${n}`, "a0")),
    ).state();
    const more = sent(full, (doc) => insert(doc, "b", shape("b", "a1")));
    expect(new BoardCopy([full]).join(more)).toEqual({
      status: "board_too_large",
    });
    const less = sent(full, (doc) => doc.getMap("elements").delete("s0"));
    expect(new BoardCopy([full]).join(less).status).toBe("ok");
  });

  it("lets an element that two changes made too large become smaller", () => {
    const board = BoardDocument.create([shape("a", "a0")]);
    const other = BoardDocument.load([board.state()]);
    const many = "x".repeat(150_000);
    const copy = new BoardCopy([board.state()]);
    const joined = copy.change([change("a", { one: many })]);
    const missed = other.edit([change("a", { two: many })])!;
    expect(joined.status).toBe("ok");
    copy.follow([missed]);

    const large = copy.state();
    const tries = (set: Fields) => [
      new BoardCopy([large]).change([change("a", set)]).status,
      new BoardCopy([large]).join(
        sent(large, (doc) =>
          Object.entries(set).forEach(([k, v]) => entry(doc, "a").set(k, v)),
        ),
      ).status,
    ];
    expect(tries({ one: "x".repeat(140_000) })).toEqual(["ok", "ok"]);
    expect(tries({ one: "" })).toEqual(["ok", "ok"]);
    expect(tries({ x: 123_456 })).toEqual(["invalid_change", "invalid_change"]);
    expect(tries({ one: `${many}x` })).toEqual([
      "invalid_change",
      "invalid_change",
    ]);
    // A new one has no such right.
    const added = add(shape("b", "a1", { one: many, two: many }));
    expect(new BoardCopy([large]).change([added]).status).toBe(
      "invalid_change",
    );
  });

  it("names the files that the board did not have before", () => {
    const [known, fresh] = [crypto.randomUUID(), crypto.randomUUID()];
    const image = (id: string, file?: string) =>
      shape(id, "a1", { type: "image", customData: { file } });
    const copy = new BoardCopy([
      BoardDocument.create([image("a", known)]).state(),
    ]);
    const filesOf = (...patches: Patch[]) => {
      const result = copy.change(patches);
      return result.status === "ok" && result.change?.newFiles;
    };
    expect(filesOf(add(image("b", known.toUpperCase())))).toEqual([]);
    expect(filesOf(change("a", { customData: { file: fresh } }))).toEqual([
      fresh,
    ]);
    expect(filesOf(change("b", null), change("a", { x: 1 }))).toEqual([]);
    expect(filesOf(add(image("c", known)))).toEqual([known]);
  });

  it("names the files that the board does not have any more", () => {
    const [one, two] = [crypto.randomUUID(), crypto.randomUUID()];
    const image = (id: string, file: string) =>
      shape(id, "a1", { type: "image", customData: { file } });
    const copy = new BoardCopy([
      BoardDocument.create([
        image("a", one),
        image("b", one.toUpperCase()),
        image("c", two),
      ]).state(),
    ]);
    const filesOf = (...patches: Patch[]) => {
      const result = copy.change(patches);
      return result.status === "ok" && result.change?.goneFiles;
    };
    expect(filesOf(change("a", null))).toEqual([]);
    expect(filesOf(change("b", { x: 1 }))).toEqual([]);
    expect(filesOf(change("b", { customData: { file: two } }))).toEqual([one]);
    expect(filesOf(change("b", null), add(image("a", one)))).toEqual([]);
    expect(filesOf(change("a", null), change("c", null))).toEqual([one, two]);
    expect(copy.withoutFiles([one, two])).toEqual([one, two]);
    copy.change([add(image("d", one)), add(image("e", one))]);
    expect(copy.filesOf(["d", "e", "x"])).toEqual([one]);
  });

  it("joins after what others stored in between", () => {
    const state = stored();
    const copy = new BoardCopy([state]);
    const others = BoardDocument.load([state]);
    const missed = others.edit([change("a", { x: 1, y: 1 })])!;
    const mine = copy.change([change("a", { width: 9 })]);
    copy.follow([missed]);
    if (mine.status !== "ok") throw new Error(mine.status);
    const board = BoardDocument.load([state, missed, mine.change!.update]);
    expect(copy.get("a")).toMatchObject({ x: 1, y: 1, width: 9 });
    expect(shown(board)).toBe(shown(BoardDocument.load([copy.state()])));
  });
});
