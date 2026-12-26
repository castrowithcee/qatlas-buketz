import * as encoding from "lib0/encoding";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createRandom } from "../format/random-page";
import { PageCopy } from "./copy";
import { MARKDOWN } from "./shape";
import { createTypes, FRAGMENT, loadDoc, readState } from "./state";
import {
  blocksOf,
  send,
  stored,
  textOf,
  type Stored,
} from "./test-description";

const copyOf = ({ updates }: Stored) =>
  new PageCopy(Y.mergeUpdates(updates), 1, "text");
/** What a browser has that got everything the copy gives out. */
const browserOf = (copy: PageCopy) => loadDoc([copy.since()]);
function changeOf(doc: Y.Doc, change: (doc: Y.Doc) => void): Uint8Array {
  const updates: Uint8Array[] = [];
  const add = (update: Uint8Array) => updates.push(update);
  doc.on("update", add);
  doc.transact(() => change(doc));
  doc.off("update", add);
  return Y.mergeUpdates(updates);
}
const textAt = (doc: Y.Doc, index: number) =>
  (doc.getXmlFragment(FRAGMENT).get(index) as Y.XmlElement).get(
    0,
  ) as unknown as Y.XmlText;
const has = (bytes: Uint8Array, text: string) =>
  Buffer.from(bytes).includes(text);

describe("what is given out of an open description", () => {
  it("has the blocks, but neither the Markdown nor what is gone from them", () => {
    let source = stored("Anfang GEHEIM\n\n* Ende");
    for (const text of ["Anfang GEHEIM\n\n* Ende A", "Anfang\n\n* Ende A"]) {
      ({ source } = send(source, text));
    }
    const copy = copyOf(source);
    // An editor removes it from the blocks only.
    const removal = changeOf(browserOf(copy), (doc) =>
      textAt(doc, 0).delete(0, 6),
    );
    expect(copy.join([removal]).status).toBe("ok");
    expect(has(copy.state, "Anfang")).toBe(true);
    for (const text of ["Anfang", "GEHEIM", MARKDOWN]) {
      expect(has(copy.since(), text), text).toBe(false);
    }
    const doc = browserOf(copy);
    expect([...doc.share.keys()]).toEqual([FRAGMENT]);
    expect(readState(doc, 1).page).toEqual(
      readState(loadDoc([copy.state]), 1).page,
    );
    // Neither does it come back with what a browser sends of its document.
    expect(copy.join([Y.encodeStateAsUpdate(doc)])).toMatchObject({
      status: "ok",
      change: null,
    });
  });

  it("follows editors and whole texts in any order", () => {
    const random = createRandom(7);
    let source = stored("eins\n\nzwei\n\ndrei");
    const copy = copyOf(source);
    const browser = browserOf(copy);
    for (let n = 0; n < 60; n++) {
      if (random() < 0.4) {
        const text = textOf(source);
        const next = random() < 0.5 ? `${text} n${n}` : `n${n}\n\n${text}`;
        const { updates } = send(source, next).source;
        copy.follow(updates.slice(source.updates.length));
        source = { ...source, updates };
      } else {
        const change = changeOf(browser, (doc) => {
          const text = textAt(doc, 0);
          text.insert(0, `e${n} `);
          if (random() < 0.5) text.delete(1, 2);
        });
        const joined = copy.join([change]);
        if (joined.status !== "ok") throw new Error(joined.status);
        source = {
          ...source,
          updates: [...source.updates, joined.change!.update],
        };
      }
      Y.applyUpdate(browser, copy.since(Y.encodeStateVector(browser)));
      expect(browser.store.pendingStructs).toBeNull();
      expect(browser.store.pendingDs).toBeNull();
      expect(readState(browser, 1).page).toEqual(blocksOf(source).page);
    }
  });
});

describe("a change of an open description", () => {
  it("leaves everything else as its author wrote it", () => {
    const text = "Titel\n=====\n\n* a\n* EINS\n\n<b>roh</b>\n";
    const source = stored(text);
    const copy = copyOf(source);
    const change = changeOf(browserOf(copy), (doc) => {
      const title = textAt(doc, 0);
      title.insert(title.length, "!");
    });
    const joined = copy.join([change]);
    if (joined.status !== "ok") throw new Error(joined.status);
    const updates = [...source.updates, joined.change!.update];
    expect(textOf({ ...source, updates })).toBe(
      text.replace("Titel", "Titel!"),
    );
  });

  it("may only use the smaller schema", () => {
    const callout = {
      type: "callout",
      attrs: { id: "aaaaaaaaaaaa", kind: "note" },
      content: [{ type: "paragraph", attrs: { id: "bbbbbbbbbbbb" } }],
    };
    const add = (doc: Y.Doc) =>
      doc.getXmlFragment(FRAGMENT).insert(0, createTypes([callout]));
    const description = copyOf(stored("Text"));
    const change = changeOf(browserOf(description), add);
    expect(description.join([change])).toEqual({ status: "invalid_change" });
    const page = new PageCopy(copyOf(stored("Text")).since(), 1);
    expect(page.join([change]).status).toBe("ok");
  });

  it.each<[string, (doc: Y.Doc) => void]>([
    ["writes", (doc) => doc.getMap(MARKDOWN).set("text", "falsch")],
    ["adds to", (doc) => doc.getMap(MARKDOWN).set("other", "falsch")],
    ["removes", (doc) => doc.getMap(MARKDOWN).delete("text")],
    ["stands beside", (doc) => doc.getMap("other").set("text", "falsch")],
  ])("is refused when it %s the Markdown", (_, change) => {
    // As somebody who has found out what the service has.
    const copy = copyOf(stored("Text"));
    const update = changeOf(loadDoc([copy.state]), change);
    expect(copy.join([update])).toEqual({ status: "invalid_change" });
  });

  it("is refused when it goes on in the name of who wrote the Markdown", () => {
    const copy = copyOf(stored("Text"));
    const doc = loadDoc([copy.state]);
    doc.clientID = 1;
    const update = changeOf(doc, () => textAt(doc, 0).insert(0, "x"));
    expect(copy.join([update])).toEqual({ status: "invalid_change" });
  });

  it("is refused when it takes away the place of the Markdown by its number", () => {
    const copy = copyOf(stored("Text"));
    const clock = Y.getState(loadDoc([copy.state]).store, 1) - 1;
    const encoder = encoding.createEncoder();
    // No structs, and one range of one client that is deleted.
    for (const value of [0, 1, 1, 1, clock, 1]) {
      encoding.writeVarUint(encoder, value);
    }
    expect(copy.join([encoding.toUint8Array(encoder)])).toEqual({
      status: "invalid_change",
    });
  });
});
