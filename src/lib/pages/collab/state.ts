/**
 * Blocks to a Yjs state and back, without a schema. The shape is the one `@tiptap/y-tiptap` binds an editor to: a block
 * or inline object is an element with its attributes, neighbouring texts are one text whose formats are the marks.
 */

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import { sortedJson, sortMarks } from "../format/canonical";
import { isObject, MARKS, NODES } from "../format/schema";
import type { Mark, Page, UnknownMark, UnknownNode } from "../format/types";
import {
  createText,
  createTypes,
  StateError,
  toFormats,
  type Delta,
  type YNode,
} from "./create-types";
import { FRAGMENT, MARKS_ATTRIBUTE } from "./shape";

export { FRAGMENT, MARKS_ATTRIBUTE };
export { createText, createTypes, StateError, toFormats };
export type { Delta, YNode };

/** Far beyond every valid page, and far below what recursion can take. */
const MAX_NESTING = 100;
/** Values an editor writes although they say nothing. */
const DEFAULTS: Record<string, unknown> = { checked: false, start: 1 };

type YParent = Y.XmlElement | Y.XmlFragment;

export function loadDoc(updates: Uint8Array[]): Y.Doc {
  const doc = new Y.Doc();
  try {
    doc.transact(() => {
      for (const update of updates) Y.applyUpdate(doc, update);
    });
  } catch {
    throw new StateError();
  }
  // Something the bytes build on is missing.
  if (doc.store.pendingStructs || doc.store.pendingDs) throw new StateError();
  return doc;
}

/** The page of a document, with the shared type each node was read from. */
export interface ReadState {
  page: Page;
  types: Map<UnknownNode, Y.XmlElement>;
  /** By `itemKey`. Texts have no node of their own. */
  items: Map<string, { type: YNode; node?: UnknownNode }>;
}

/** The same in every copy of the document. */
export function itemKey(type: YNode): string {
  const { client, clock } = type._item!.id;
  return `${client}:${clock}`;
}

export function readState(doc: Y.Doc, formatVersion: number): ReadState {
  const types: ReadState["types"] = new Map();
  const items: ReadState["items"] = new Map();

  const readChildren = (parent: YParent, depth: number): UnknownNode[] => {
    if (depth > MAX_NESTING) throw new StateError();
    const nodes: UnknownNode[] = [];
    for (const child of parent.toArray() as unknown[]) {
      if (child instanceof Y.XmlText) {
        items.set(itemKey(child), { type: child });
        for (const node of readText(child)) {
          const last = nodes.at(-1);
          if (
            last?.type === "text" &&
            isDeepStrictEqual(last.marks, node.marks)
          ) {
            last.text! += node.text;
          } else nodes.push(node);
        }
      } else if (child instanceof Y.XmlElement) {
        nodes.push(readElement(child, depth));
      } else throw new StateError();
    }
    return nodes;
  };

  const readElement = (element: Y.XmlElement, depth: number): UnknownNode => {
    const type = element.nodeName;
    if (typeof type !== "string" || !type || type === "text") {
      throw new StateError();
    }
    const { [MARKS_ATTRIBUTE]: marks, ...attrs } = readAttributes(
      element.getAttributes(),
      NODES.has(type),
    );
    const content = readChildren(element, depth + 1);
    const node: UnknownNode = {
      type,
      ...(Object.keys(attrs).length > 0 && { attrs }),
      ...(content.length > 0 && { content }),
      ...(Array.isArray(marks) && { marks: marks as UnknownMark[] }),
    };
    types.set(node, element);
    items.set(itemKey(element), { type: element, node });
    return node;
  };

  const content = readChildren(doc.getXmlFragment(FRAGMENT), 0);
  const page = {
    formatVersion,
    type: "doc",
    ...(content.length > 0 && { content }),
  } as Page;
  return { page, types, items };
}

function readText(text: Y.XmlText): UnknownNode[] {
  return (text.toDelta() as Delta).map(({ insert, attributes = {} }) => {
    if (typeof insert !== "string") throw new StateError();
    const marks = Object.entries(attributes).map(([key, value]) => {
      // Marks that may stand on the same text more than once have a hash in their key.
      const type = /^(.*)--[a-zA-Z0-9+/=]{8}$/.exec(key)?.[1] ?? key;
      const attrs = readAttributes(value, MARKS.has(type));
      return { type, ...(Object.keys(attrs).length > 0 && { attrs }) };
    });
    return {
      type: "text",
      text: insert,
      ...(marks.length > 0 && {
        marks: [
          ...sortMarks(marks.filter(({ type }) => MARKS.has(type)) as Mark[]),
          ...marks.filter(({ type }) => !MARKS.has(type)),
        ],
      }),
    };
  });
}

function readAttributes(
  value: unknown,
  isKnown: boolean,
): Record<string, unknown> {
  if (!isObject(value) || !isData(value, 0)) throw new StateError();
  return Object.fromEntries(
    Object.entries(value).filter(
      ([name, it]) =>
        it !== undefined &&
        !(isKnown && (it === null || it === DEFAULTS[name])),
    ),
  );
}

/** Whether a value is what JSON can say. Yjs also stores bytes, big integers and shared types. */
function isData(value: unknown, depth: number): boolean {
  if (typeof value !== "object" || value === null) {
    return (
      value == null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      Number.isFinite(value)
    );
  }
  if (depth > MAX_NESTING) return false;
  if (Array.isArray(value)) return value.every((it) => isData(it, depth + 1));
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    // Without one before it was encoded, as ProseMirror builds attributes.
    (prototype === Object.prototype || prototype === null) &&
    Object.values(value).every((it) => isData(it, depth + 1))
  );
}

/** Equal for equal nodes, whatever the order of their attributes. */
export function digestOf(node: UnknownNode): string {
  return createHash("sha256").update(sortedJson(node)).digest("base64");
}
