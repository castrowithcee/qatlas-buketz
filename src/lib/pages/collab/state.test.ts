import {
  prosemirrorToYXmlFragment,
  updateYFragment,
  yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import { Schema, type AttributeSpec, type NodeSpec } from "prosemirror-model";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { canonical } from "../format/canonical";
import { examplePage } from "../format/example-page";
import { createRandom, randomPage } from "../format/random-page";
import { MARKS, NODES } from "../format/schema";
import { FORMAT_VERSION, type Page, type UnknownNode } from "../format/types";
import {
  createTypes,
  FRAGMENT,
  loadDoc,
  MARKS_ATTRIBUTE,
  readState,
  StateError,
} from "./state";

/** Yjs stores more than its types say. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Attributes = Record<string, any>;

const toDoc = (page: Page) => {
  const doc = new Y.Doc();
  doc.getXmlFragment(FRAGMENT).insert(0, createTypes(page.content ?? []));
  return doc;
};
const contentOf = (node: UnknownNode) => (node.content ?? []) as UnknownNode[];

const optional = (names: string[]): Record<string, AttributeSpec> =>
  Object.fromEntries(names.map((name) => [name, { default: null }]));

/** What an editor would use: every block and mark of the format, and the unknown ones of this page. */
function editorSchema(page: Page): Schema {
  const nodes: Record<string, NodeSpec> = {
    doc: { content: "any*" },
    text: { group: "inline" },
  };
  for (const [type, { group, content, attrs = {} }] of NODES) {
    const names = ["id", MARKS_ATTRIBUTE, ...Object.keys(attrs)];
    const isTextual = ["inline", "text", "code"].includes(content as string);
    nodes[type] = {
      attrs: optional(names),
      ...(group === "inline"
        ? { group, inline: true }
        : { group: "any", content: isTextual ? "inline*" : "any*" }),
      ...(group !== "inline" && content === "none" && { content: "" }),
    };
  }
  const addUnknown = (node: UnknownNode, isInline: boolean) => {
    if (node.type !== "text" && !nodes[node.type]) {
      const attrs = optional(Object.keys(node.attrs ?? {}));
      const holdsText = contentOf(node)[0]?.type === "text";
      nodes[node.type] = isInline
        ? { group: "inline", inline: true, attrs }
        : { group: "any", content: holdsText ? "inline*" : "any*", attrs };
    }
    const isText = NODES.get(node.type)?.content === "inline";
    contentOf(node).forEach((child) => addUnknown(child, isText));
  };
  addUnknown(page as unknown as UnknownNode, false);
  const marks = Object.fromEntries(
    [...MARKS].map(([type, { attrs = {} }]) => [
      type,
      { attrs: optional(Object.keys(attrs)), excludes: type },
    ]),
  );
  return new Schema({
    nodes,
    marks: {
      ...marks,
      glow: {},
      comment: { attrs: optional(["thread"]), excludes: "" },
    },
  });
}

/** An editor has the marks of inline objects as an attribute. */
const forEditor = (node: UnknownNode): UnknownNode => {
  const { marks, content, ...rest } = node;
  if (node.type === "text") return node;
  return {
    ...rest,
    ...(marks && { attrs: { ...rest.attrs, [MARKS_ATTRIBUTE]: marks } }),
    ...(content && { content: contentOf(node).map(forEditor) }),
  };
};

/** Every shared type as it is, but an attribute that is `null` counts as missing. */
function dump(type: unknown): unknown {
  const clean = (value: object = {}) =>
    Object.fromEntries(
      Object.entries(value)
        .filter(([, it]) => it !== null)
        .toSorted(([a], [b]) => (a < b ? -1 : 1)),
    );
  if (type instanceof Y.XmlText) {
    return type
      .toDelta()
      .map(({ insert, attributes }: { insert: string; attributes: object }) => [
        insert,
        Object.entries(clean(attributes)).map(([key, it]) => [
          key,
          clean(it as object),
        ]),
      ]);
  }
  const element = type as Y.XmlElement;
  return {
    type: element.nodeName,
    attrs: element instanceof Y.XmlElement && clean(element.getAttributes()),
    content: element.toArray().map(dump),
  };
}

const OVERLAPPING: Page = {
  formatVersion: FORMAT_VERSION,
  type: "doc",
  content: [
    {
      type: "paragraph",
      attrs: { id: "aaaaaaaaaaaa" },
      content: [
        {
          type: "text",
          text: "Doppelt",
          marks: [
            { type: "bold" },
            { type: "comment", attrs: { thread: "a" } },
            { type: "comment", attrs: { thread: "b" } },
          ],
        },
        { type: "text", text: " einfach" },
      ],
    },
  ],
};

const randomPages = (count: number, seed: number) =>
  Array.from({ length: count }, (_, index) =>
    canonical(randomPage(createRandom(seed + index))),
  );

describe("blocks and Yjs", () => {
  it("give the same page back, unknown blocks and marks included", () => {
    for (const page of [
      canonical(examplePage()),
      OVERLAPPING,
      ...randomPages(200, 1),
    ]) {
      expect(readState(toDoc(page), FORMAT_VERSION).page).toEqual(page);
    }
  });

  it("have the shape that y-tiptap gives an editor", () => {
    for (const page of [
      canonical(examplePage()),
      OVERLAPPING,
      ...randomPages(60, 5_000),
    ]) {
      const schema = editorSchema(page);
      const { content = [] } = forEditor(page as unknown as UnknownNode);
      const node = schema.nodeFromJSON({ type: "doc", content });
      const own = toDoc(page);
      const editor = new Y.Doc();
      const fragment = editor.getXmlFragment(FRAGMENT);
      prosemirrorToYXmlFragment(node, fragment);

      expect(dump(own.getXmlFragment(FRAGMENT))).toEqual(dump(fragment));
      expect(readState(editor, FORMAT_VERSION).page).toEqual(page);
      // An editor that opens the page finds nothing to correct in it.
      let changes = 0;
      own.on("update", () => changes++);
      const root = own.getXmlFragment(FRAGMENT);
      const opened = yXmlFragmentToProseMirrorRootNode(root, schema);
      const meta = { mapping: new Map(), isOMark: new Map() };
      updateYFragment(own, root, opened, meta);
      updateYFragment(own, root, node, {
        mapping: new Map(),
        isOMark: new Map(),
      });
      expect(changes).toBe(0);
    }
  });

  it("leaves out what an editor writes for a default", () => {
    const doc = new Y.Doc();
    const item = new Y.XmlElement<Attributes>("taskItem");
    item.setAttribute("id", "aaaaaaaaaaaa");
    item.setAttribute("checked", false);
    const list = new Y.XmlElement<Attributes>("orderedList");
    list.setAttribute("start", 1);
    list.setAttribute("color", null);
    const unknown = new Y.XmlElement<Attributes>("poll");
    unknown.setAttribute("start", 1);
    unknown.setAttribute("color", null);
    doc.getXmlFragment(FRAGMENT).insert(0, [item, list, unknown] as never);
    expect(readState(doc, FORMAT_VERSION).page.content).toEqual([
      { type: "taskItem", attrs: { id: "aaaaaaaaaaaa" } },
      { type: "orderedList" },
      { type: "poll", attrs: { start: 1, color: null } },
    ]);
  });
});

describe("stored bytes that are no page", () => {
  const encoded = (change: (doc: Y.Doc) => void) => {
    const doc = new Y.Doc();
    change(doc);
    return Y.encodeStateAsUpdate(doc);
  };
  const paragraph = () =>
    createTypes([
      { type: "paragraph", content: [{ type: "text", text: "Text" }] },
    ]);
  const read = (...updates: Uint8Array[]) => readState(loadDoc(updates), 1);

  it.each<[string, () => Uint8Array[]]>([
    ["garbage", () => [new Uint8Array([1, 2, 3, 250, 9])]],
    ["nothing at all", () => [new Uint8Array()]],
    [
      "a cut off update",
      () => [
        encoded((doc) =>
          doc.getXmlFragment(FRAGMENT).insert(0, paragraph()),
        ).slice(0, -9),
      ],
    ],
    [
      "a change without what it builds on",
      () => {
        const doc = new Y.Doc();
        doc.getXmlFragment(FRAGMENT).insert(0, paragraph());
        const vector = Y.encodeStateVector(doc);
        doc.getXmlFragment(FRAGMENT).insert(1, paragraph());
        return [Y.encodeStateAsUpdate(doc, vector)];
      },
    ],
    [
      "plain text in the place of a block",
      () => [
        encoded((doc) => doc.getArray(FRAGMENT).insert(0, ["Text", 1])),
        encoded((doc) => doc.getText(FRAGMENT).insert(0, "Text")),
      ],
    ],
    [
      "an embedded object",
      () => [
        encoded((doc) => {
          const text = new Y.XmlText();
          text.insertEmbed(0, { image: "x" });
          doc.getXmlFragment(FRAGMENT).insert(0, [text]);
        }),
      ],
    ],
    [
      "a shared type as an attribute",
      () => [
        encoded((doc) => {
          const element = new Y.XmlElement<Attributes>("poll");
          element.setAttribute("a", new Y.Map());
          doc.getXmlFragment(FRAGMENT).insert(0, [element as never]);
        }),
      ],
    ],
    [
      "bytes as an attribute",
      () => [
        encoded((doc) => {
          const element = new Y.XmlElement<Attributes>("poll");
          element.setAttribute("a", new Uint8Array(9));
          doc.getXmlFragment(FRAGMENT).insert(0, [element as never]);
        }),
      ],
    ],
    [
      "endless nesting",
      () => [
        encoded((doc) => {
          let parent: Y.XmlFragment = doc.getXmlFragment(FRAGMENT);
          for (let depth = 0; depth < 300; depth++) {
            const child = new Y.XmlElement("blockquote");
            parent.insert(0, [child]);
            parent = child;
          }
        }),
      ],
    ],
  ])("%s", (_, make) => {
    expect(() => make().map((update) => read(update))).toThrow(StateError);
  });

  it("takes any damaged byte", () => {
    const good = encoded((doc) =>
      doc
        .getXmlFragment(FRAGMENT)
        .insert(0, createTypes(examplePage().content!)),
    );
    const random = createRandom(7);
    for (let round = 0; round < 100; round++) {
      const bad = good.slice();
      for (let n = 0; n < 3; n++) {
        bad[Math.floor(random() * bad.length)] = Math.floor(random() * 256);
      }
      try {
        read(bad);
      } catch (error) {
        expect(error).toBeInstanceOf(StateError);
      }
    }
  });
});
