/** Blocks to the shared types of Yjs. Without server code, so that an editor in the browser can use it, too. */

import * as buffer from "lib0/buffer";
import * as sha256 from "lib0/hash/sha256";
import * as Y from "yjs";
import { isObject } from "../format/schema";
import type { UnknownMark } from "../format/types";
import { MARKS_ATTRIBUTE } from "./shape";

/** Stored bytes that are no page, or a node that no page can hold. It never says what was in them. */
export class StateError extends Error {
  constructor() {
    super("invalid_state");
  }
}

export type YNode = Y.XmlElement | Y.XmlText;
type Formats = Record<string, unknown>;
export type Delta = { insert: string; attributes?: Formats }[];

/** The formats of a text with these marks. */
export function toFormats(marks: unknown[] = []): Formats {
  const known = marks.map((mark) => {
    if (!isObject(mark) || typeof mark.type !== "string") {
      throw new StateError();
    }
    return mark as unknown as UnknownMark;
  });
  const count = (type: string) =>
    known.filter((mark) => mark.type === type).length;
  return Object.fromEntries(
    known.map(({ type, attrs = {} }) => [
      count(type) > 1 ? `${type}--${hashOf({ type, attrs })}` : type,
      attrs,
    ]),
  );
}

/** As y-tiptap builds it, so that both give the same mark the same key. */
function hashOf(mark: UnknownMark): string {
  const json = Object.keys(mark.attrs!).length > 0 ? mark : { type: mark.type };
  const digest = sha256.digest(buffer.encodeAny(json as never));
  for (let i = 6; i < digest.length; i++) digest[i % 6]! ^= digest[i]!;
  return buffer.toBase64(digest.slice(0, 6));
}

/** New shared types for nodes, to be inserted somewhere. */
export function createTypes(nodes: unknown[]): YNode[] {
  const result: YNode[] = [];
  let delta: Delta = [];
  const flush = () => {
    if (delta.length > 0) result.push(createText(delta));
    delta = [];
  };
  for (const node of nodes) {
    if (!isObject(node) || typeof node.type !== "string") {
      throw new StateError();
    }
    const { type, text, marks, attrs, content, ...rest } = node;
    if (
      Object.keys(rest).length > 0 ||
      (marks !== undefined && !Array.isArray(marks)) ||
      (attrs !== undefined && !isObject(attrs)) ||
      (content !== undefined && !Array.isArray(content)) ||
      (type === "text") !== (typeof text === "string")
    ) {
      throw new StateError();
    }
    if (type === "text") {
      delta.push({ insert: text as string, attributes: toFormats(marks) });
      continue;
    }
    flush();
    const element = new Y.XmlElement<Record<string, never>>(type);
    const all = { ...attrs, ...(marks && { [MARKS_ATTRIBUTE]: marks }) };
    for (const [name, value] of Object.entries(all)) {
      if (value !== undefined) element.setAttribute(name, value as never);
    }
    if (content) element.insert(0, createTypes(content));
    result.push(element as Y.XmlElement);
  }
  flush();
  return result;
}

export function createText(delta: Delta): Y.XmlText {
  const text = new Y.XmlText();
  text.applyDelta(delta);
  return text;
}
