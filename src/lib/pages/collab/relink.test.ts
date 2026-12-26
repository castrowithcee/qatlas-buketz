import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { UnknownNode } from "../format/types";
import { mergeWrite } from "./merge";
import { relinkFiles, type RelinkInput } from "./relink";
import type { Source } from "./source";
import { FRAGMENT, loadDoc } from "./state";
import { after, findBlock, merged, pageOf, store, textOf } from "./test-page";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "aaaaaaaa-0000-4000-8000-000000000002";
const NEW = "bbbbbbbb-0000-4000-8000-000000000001";

const id = (name: string) => name.padEnd(12, "0");
const block = (
  type: string,
  name: string,
  attrs = {},
  content?: UnknownNode[],
): UnknownNode => ({
  type,
  attrs: { id: id(name), ...attrs },
  ...(content && { content }),
});
const text = (value: string): UnknownNode => ({ type: "text", text: value });
const paragraph = (name: string, ...content: UnknownNode[]) =>
  block("paragraph", name, {}, content);
const reference = (kind: string, target: string): UnknownNode => ({
  type: "reference",
  attrs: { kind, target },
});

const content = [
  paragraph("intro", text("Vorher")),
  block("image", "image", { file: A, alt: "Bild", width: 50 }),
  block("file", "kept", { file: B }),
  block("callout", "note", { kind: "note" }, [
    paragraph("inner", text("Siehe "), reference("file", A), text(" hier")),
  ]),
  // The same id, but of a page.
  paragraph("other", reference("page", A)),
  block("bookmark", "card", { kind: "file", target: A }),
];

function relink(base: Source, files: RelinkInput["files"] = [[A, NEW]]) {
  const result = relinkFiles({ base, files });
  if (!result.ok) throw new Error(result.error.code);
  return result;
}

describe("letting a page show other files", () => {
  it("changes every block and reference of the file and nothing else", () => {
    const base = store(content);
    const { change, page, newTargets, converted } = relink(base);
    const before = pageOf(base);
    const next = pageOf(after(base, change!.update));
    const expected = structuredClone(before) as unknown as UnknownNode;
    const of = (name: string) => findBlock(expected as never, id(name))!;
    of("image").attrs!.file = NEW;
    (of("inner").content![1] as UnknownNode).attrs!.target = NEW;
    of("card").attrs!.target = NEW;
    expect(next).toEqual(expected);
    expect(JSON.parse(page)).toEqual(before);
    expect(JSON.parse(change!.before)).toEqual(before);
    expect(JSON.parse(change!.after)).toEqual(expected);
    expect(change!.blocks.sort()).toEqual(
      [id("image"), id("inner"), id("card")].sort(),
    );
    expect(newTargets).toEqual([{ kind: "file", id: NEW }]);
    expect(converted).toBeNull();
  });

  it("finds an id whatever its case", () => {
    const base = store([block("file", "file", { file: A.toUpperCase() })]);
    const { change } = relink(base);
    const next = pageOf(after(base, change!.update));
    expect(findBlock(next, id("file"))!.attrs!.file).toBe(NEW);
  });

  it("has no change for a page that does not show the file", () => {
    const { change, plan } = relink(
      store([block("file", "kept", { file: B })]),
    );
    expect([change, plan]).toEqual([null, null]);
  });

  it("starts with the state of a page that still is Markdown", () => {
    const base: Source = {
      format: 0,
      pageId: "page-1",
      markdown: `::file[x]{file="${A}"}`,
    };
    const { change, converted } = relink(base);
    const stored = { format: 1, updates: [converted!] };
    const next = pageOf(after(stored, change!.update));
    expect(JSON.stringify(next)).toContain(NEW);
    expect(JSON.stringify(next)).not.toContain(A);
  });

  it("joins with what somebody types at the same time, also around a reference", () => {
    const base = store(content);
    const { change, plan } = relink(base);
    const doc = loadDoc((base as { updates: Uint8Array[] }).updates);
    const typed: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => typed.push(update));
    const [intro, , , note] = doc.getXmlFragment(FRAGMENT).toArray();
    const inner = (note as Y.XmlElement).get(0) as Y.XmlElement;
    ((intro as Y.XmlElement).get(0) as Y.XmlText).insert(6, " und nachher");
    (inner.get(0) as Y.XmlText).insert(0, "Bitte: ");
    const typedBlocks = [id("intro"), id("inner")];

    // Under the lock, and in an open editor that gets the change as it is.
    const current = after(base, ...typed);
    const joined = merged(
      mergeWrite({ current, plan: plan!, changedBlocks: typedBlocks }),
    );
    const pages = [
      pageOf(after(current, joined.change.update)),
      pageOf(after(current, change!.update)),
    ];
    for (const next of pages) {
      expect(textOf(findBlock(next, id("intro")))).toBe("Vorher und nachher");
      expect(textOf(findBlock(next, id("inner")))).toBe("Bitte: Siehe  hier");
      expect(findBlock(next, id("image"))!.attrs!.file).toBe(NEW);
      expect(JSON.stringify(findBlock(next, id("inner")))).toContain(NEW);
    }
  });

  it("refuses a page of a newer format", () => {
    const base = { ...store(content), format: 99 } as Source;
    expect(relinkFiles({ base, files: [[A, NEW]] })).toEqual({
      ok: false,
      error: { code: "newer_format" },
    });
  });
});
