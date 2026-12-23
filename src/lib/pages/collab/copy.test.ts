import * as encoding from "lib0/encoding";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { MAX_BLOCKS } from "../format/limits";
import { createRandom } from "../format/random-page";
import type { UnknownNode } from "../format/types";
import { checkPage } from "../format/validate";
import { PageCopy } from "./copy";
import { blockIdFrom } from "./repair";
import { MAX_STATE_BYTES } from "./source";
import { createTypes, FRAGMENT, loadDoc, readState } from "./state";
import { contentOf, nodesIn, textOf } from "./test-page";

const id = (name: string) => blockIdFrom(name);
const text = (value: string) => ({ type: "text", text: value });
const block = (
  type: string,
  name: string,
  content?: UnknownNode[],
  attrs = {},
): UnknownNode => ({
  type,
  attrs: { id: id(name), ...attrs },
  ...(content && { content }),
});
const paragraph = (name: string, value = name) =>
  block("paragraph", name, [text(value)]);
const item = (name: string) => block("listItem", name, [paragraph(`${name}p`)]);
const cell = (value: string) => ({ type: "tableCell", content: [text(value)] });

function stateOf(content: UnknownNode[]) {
  const doc = new Y.Doc();
  doc.getXmlFragment(FRAGMENT).insert(0, createTypes(content));
  return Y.encodeStateAsUpdate(doc);
}
type Fragment = Y.XmlFragment;
/** The change that somebody makes who has the page open. */
function edit(
  state: Uint8Array,
  change: (page: Fragment, doc: Y.Doc) => void,
): Uint8Array {
  const doc = loadDoc([state]);
  const updates: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => updates.push(update));
  doc.transact(() => change(doc.getXmlFragment(FRAGMENT), doc));
  return Y.mergeUpdates(updates);
}
const element = (parent: Y.XmlFragment | Y.XmlElement, ...path: number[]) =>
  path.reduce<Y.XmlElement>(
    (at, index) => at.get(index) as Y.XmlElement,
    parent as Y.XmlElement,
  );
const textAt = (parent: Fragment, ...path: number[]) =>
  element(parent, ...path) as unknown as Y.XmlText;
const pageOf = (copy: PageCopy) => readState(loadDoc([copy.state]), 1).page;
function joined(copy: PageCopy, ...updates: Uint8Array[]) {
  const result = copy.join(updates);
  if (result.status !== "ok") throw new Error(result.status);
  return result;
}

describe("joining changes of an open page", () => {
  it("keeps what several people write at the same time", () => {
    const state = stateOf([paragraph("a", "Mitte"), paragraph("b")]);
    const copy = new PageCopy(state, 1);
    const first = edit(state, (page) => textAt(page, 0, 0).insert(0, "Anna "));
    const second = edit(state, (page) => textAt(page, 0, 0).insert(5, " Ben"));
    const third = edit(state, (page) =>
      page.insert(2, createTypes([paragraph("c")])),
    );
    expect(joined(copy, first).change!.blocks).toEqual([id("a")]);
    expect(joined(copy, second).change!.blocks).toEqual([id("a")]);
    expect(joined(copy, third).change!.blocks).toEqual([id("c")]);
    expect(contentOf(pageOf(copy)).map(textOf)).toEqual([
      "Anna Mitte Ben",
      "b",
      "c",
    ]);
    // Sent again after a new connection there is nothing left to store.
    expect(joined(copy, first, third).change).toBeNull();
  });

  it("gives a change that makes the same page of what is stored", () => {
    const state = stateOf([paragraph("a")]);
    const stored = loadDoc([state]);
    const copy = new PageCopy(state, 1);
    const twice = edit(state, (page) =>
      page.insert(1, createTypes([paragraph("a", "Kopie")])),
    );
    const { change } = joined(copy, twice);
    Y.applyUpdate(stored, change!.update);
    expect(Y.encodeStateAsUpdate(stored)).toEqual(copy.state);
    const [first, second] = contentOf(pageOf(copy));
    expect(first!.attrs!.id).toBe(id("a"));
    expect(second!.attrs!.id).not.toBe(id("a"));
    expect(change!.blocks).toEqual([second!.attrs!.id]);
  });

  it("names blocks that are gone and objects that are new", () => {
    const target = "0d3f2f5e-6f6c-4f4e-9d53-0b8c1f0a1b2c";
    const reference = { type: "reference", attrs: { kind: "page", target } };
    const state = stateOf([paragraph("a"), paragraph("b")]);
    const copy = new PageCopy(state, 1);
    const result = joined(
      copy,
      edit(state, (page) => {
        page.delete(1, 1);
        element(page, 0).insert(1, createTypes([reference]));
      }),
    );
    expect(result.change!.blocks.toSorted()).toEqual(
      [id("a"), id("b")].toSorted(),
    );
    expect(result.newTargets).toEqual([{ kind: "page", id: target }]);
    const again = edit(copy.state, (page) =>
      page.insert(1, createTypes([block("paragraph", "c", [reference])])),
    );
    expect(joined(copy, again).newTargets).toEqual([]);
  });

  it("never passes on text that is gone again", () => {
    const state = stateOf([paragraph("a")]);
    const doc = loadDoc([state]);
    const updates: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => updates.push(update));
    const at = textAt(doc.getXmlFragment(FRAGMENT), 0, 0);
    at.insert(0, "GEHEIM");
    at.delete(0, 6);
    const copy = new PageCopy(state, 1);
    const { change } = joined(copy, ...updates);
    expect(Buffer.from(change!.update).includes("GEHEIM")).toBe(false);
    expect(Buffer.from(copy.state).includes("GEHEIM")).toBe(false);
    // Stored although nothing is to be seen of it: what comes next builds on it.
    updates.length = 0;
    at.insert(0, "x");
    expect(joined(copy, ...updates).change).not.toBeNull();
    expect(textOf(pageOf(copy))).toBe("xa");
  });

  it("waits for what a change builds on", () => {
    const state = stateOf([paragraph("a")]);
    const doc = loadDoc([state]);
    const updates: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => updates.push(update));
    textAt(doc.getXmlFragment(FRAGMENT), 0, 0).insert(1, "b");
    textAt(doc.getXmlFragment(FRAGMENT), 0, 0).insert(2, "c");
    const [first, second] = updates as [Uint8Array, Uint8Array];
    expect(new PageCopy(state, 1).join([second]).status).toBe("incomplete");
    const copy = new PageCopy(state, 1);
    joined(copy, second, first);
    expect(textOf(pageOf(copy))).toBe("abc");
  });
});

describe("mending what two changes break together", () => {
  function both(content: UnknownNode[], ...changes: ((p: Fragment) => void)[]) {
    const state = stateOf(content);
    const copy = new PageCopy(state, 1);
    for (const change of changes) joined(copy, edit(state, change));
    const page = pageOf(copy);
    expect(checkPage(page)).toEqual({ ok: true, page });
    return contentOf(page);
  }

  it("keeps a block that two people moved, with one ID each", () => {
    const move = (to: number) => (page: Fragment) => {
      page.delete(0, 1);
      page.insert(to, createTypes([block("bulletList", "l", [item("i")])]));
    };
    const blocks = both(
      [block("bulletList", "l", [item("i")]), paragraph("a"), paragraph("b")],
      move(1),
      move(2),
    );
    expect(blocks.map(textOf)).toEqual(["a", "ip", "b", "ip"]);
    const ids = nodesIn({ content: blocks }).flatMap(
      ({ attrs }) => (attrs?.id as string) ?? [],
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("removes a list from which everybody took one item", () => {
    const blocks = both(
      [
        block("blockquote", "q", [
          block("bulletList", "l", [item("i"), item("j")]),
        ]),
      ],
      (page) => element(page, 0, 0).delete(0, 1),
      (page) => element(page, 0, 0).delete(1, 1),
    );
    expect(blocks).toMatchObject([
      { type: "blockquote", content: [{ type: "paragraph" }] },
    ]);
  });

  it("fills a table that got a row and a column", () => {
    const row = (name: string, ...cells: string[]) =>
      block("tableRow", name, cells.map(cell));
    const blocks = both(
      [block("table", "t", [row("r", "1", "2")])],
      (page) => element(page, 0).insert(1, createTypes([row("s", "3", "4")])),
      (page) => element(page, 0, 0).insert(2, createTypes([cell("5")])),
    );
    expect(contentOf(blocks[0]).map((it) => contentOf(it).map(textOf))).toEqual(
      [
        ["1", "2", "5"],
        ["3", "4", ""],
      ],
    );
  });
});

describe("changes that are no page", () => {
  const state = stateOf([paragraph("a", "Text"), paragraph("b")]);
  const statusOf = (update: Uint8Array, of = state) =>
    new PageCopy(of, 1).join([update]).status;
  const insert = (...nodes: UnknownNode[]) =>
    edit(state, (page) => page.insert(0, createTypes(nodes)));

  it.each<[string, Uint8Array]>([
    ["other bytes", Uint8Array.of(1, 2, 3, 255, 255)],
    ["nothing", new Uint8Array()],
    [
      "another shared type",
      edit(state, (_, doc) => doc.getMap("other").set("a", "b")),
    ],
    [
      "a map among the blocks",
      edit(state, (page) => page.insert(0, [new Y.Map() as never])),
    ],
    [
      "bytes as an attribute",
      edit(state, (page) =>
        element(page, 0).setAttribute("color", Uint8Array.of(1) as never),
      ),
    ],
    ["an unknown attribute", insert(block("paragraph", "c", [], { x: 1 }))],
    [
      "a dangerous address",
      insert(block("bookmark", "c", [], { href: "javascript:alert(1)" })),
    ],
    ["a block in the wrong place", insert(block("listItem", "c", []))],
    [
      "too many levels",
      insert(
        Array.from({ length: 200 }).reduce<UnknownNode>(
          (inner, _, n) => block("blockquote", `q${n}`, [inner]),
          paragraph("c"),
        ),
      ),
    ],
  ])("refuses %s", (_, update) => {
    expect(statusOf(update)).toBe("invalid_change");
  });

  it("refuses a page with too many blocks, but not one with fewer again", () => {
    const many = Array.from({ length: MAX_BLOCKS }, (_, n) =>
      block("horizontalRule", `r${n}`),
    );
    expect(statusOf(insert(...many))).toBe("page_too_large");
    const full = stateOf(many);
    expect(
      statusOf(
        edit(full, (page) => page.delete(0, 1)),
        full,
      ),
    ).toBe("ok");
  }, 20_000);

  it("refuses to let a state that is too large grow, but not to shrink", () => {
    const half = "x".repeat(MAX_STATE_BYTES / 2);
    const large = stateOf([paragraph("a", half), paragraph("b", half)]);
    const copy = new PageCopy(large, 1);
    expect(large.length).toBeGreaterThan(MAX_STATE_BYTES);
    joined(
      copy,
      edit(large, (page) => textAt(page, 0, 0).delete(0, 99)),
    );
    expect(
      statusOf(
        edit(large, (page) => textAt(page, 0, 0).insert(0, "y")),
        large,
      ),
    ).toBe("page_too_large");
  });

  it("survives any broken change", () => {
    const random = createRandom(7);
    const good = insert(
      block("table", "t", [block("tableRow", "r", [cell("1"), cell("2")])]),
      paragraph("c"),
    );
    for (let run = 0; run < 200; run++) {
      const broken = good.slice(0, random() < 0.2 ? random() * 99 : undefined);
      for (let n = 0; n < 1 + random() * 4; n++) {
        broken[Math.floor(random() * broken.length)] = random() * 256;
      }
      const copy = new PageCopy(state, 1);
      const result = copy.join([broken]);
      if (result.status !== "ok") continue;
      const page = pageOf(copy);
      expect(checkPage(page)).toEqual({ ok: true, page });
    }
  }, 20_000);

  it("gives up on a change that takes Yjs minutes", () => {
    const length = 40_000;
    const encoder = encoding.createEncoder();
    const write = (info: number, ...numbers: number[]) => {
      encoding.writeUint8(encoder, info);
      numbers.forEach((it) => encoding.writeVarUint(encoder, it));
    };
    // Removed items of client 2, each to be sorted in among all of client 1.
    write(2, length, 2, 0);
    for (let n = 0; n < length; n++) write(65, 1, length - 1, 1);
    encoding.writeVarUint(encoder, length);
    write(1, 0);
    write(1, 1);
    encoding.writeVarString(encoder, FRAGMENT);
    encoding.writeVarUint(encoder, 1);
    for (let n = 1; n < length; n++) write(129, 1, n - 1, 1);
    write(0);
    const started = performance.now();
    expect(statusOf(encoding.toUint8Array(encoder))).toBe("invalid_change");
    const seconds = (performance.now() - started) / 1_000;
    expect(seconds).toBeGreaterThan(2.9);
    expect(seconds).toBeLessThan(10);
  }, 20_000);
});
