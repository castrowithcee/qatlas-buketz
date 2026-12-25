/** The own form of an element of a board, and the check of what comes from outside. Nothing here knows Excalidraw. */

import { isAllowedUrl } from "@/lib/pages/format/url";
import {
  MAX_COORDINATE,
  MAX_ELEMENT_BYTES,
  MAX_ID_LENGTH,
  MAX_JSON_DEPTH,
} from "./limits";

export type Fields = Record<string, unknown>;

/** An element without what only an editor needs, see EDITOR_FIELDS. Unknown fields and types stay as they are. */
export type BoardElement = Fields & { id: string; type: string };

export type Binding = Fields & { elementId: string };

/** What one person or agent does to one element. */
export type Patch = {
  id: string;
  /** Changed fields only, undefined for one that is gone. Null deletes the element. */
  set: Fields | null;
  /** All of it, when it is new or comes back. Without it a change never brings an element back. */
  whole?: BoardElement;
};

/**
 * Tell editors which of two states is newer, or are derived from other elements. The last two only say something to
 * the editor that shows an image. Kept, a file written from the board would name another one than fileOf finds.
 */
export const EDITOR_FIELDS: ReadonlySet<string> = new Set([
  "version",
  "versionNonce",
  "updated",
  "isDeleted",
  "lastCommittedPoint",
  "boundElements",
  "fileId",
  "status",
]);

export const withoutEditorFields = (fields: Fields): Fields =>
  Object.fromEntries(
    Object.entries(fields).filter(([name]) => !EDITOR_FIELDS.has(name)),
  );

export const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function isSame(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [keysOfA, keysOfB] = [Object.keys(a), Object.keys(b)];
  return (
    keysOfA.length === keysOfB.length &&
    keysOfA.every(
      (key) =>
        Object.hasOwn(b, key) && isSame((a as Fields)[key], (b as Fields)[key]),
    )
  );
}

/** What changes from one state of an element to the next, undefined for a field that is gone. */
export const changedFields = (before: Fields, after: Fields): Fields =>
  Object.fromEntries(
    [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((name) => !isSame(before[name], after[name]))
      .map((name) => [name, after[name]]),
  );

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const ID = new RegExp(`^[A-Za-z0-9_-]{1,${MAX_ID_LENGTH}}$`);

export const isElementId = (id: unknown): id is string =>
  typeof id === "string" && ID.test(id) && !FORBIDDEN_KEYS.has(id);

export const isFileId = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/** The file of the storage an image shows. */
export function fileOf(element: Fields): string | undefined {
  const file = isObject(element.customData)
    ? element.customData.file
    : undefined;
  return isFileId(file) ? file : undefined;
}

export const bindingOf = (
  element: Fields,
  name: "startBinding" | "endBinding",
): string | undefined => {
  const binding = element[name];
  return isObject(binding) && typeof binding.elementId === "string"
    ? binding.elementId
    : undefined;
};

type Check = (value: unknown) => boolean;
const isBounded: Check = (value) =>
  typeof value === "number" && Math.abs(value) <= MAX_COORDINATE;
const isString: Check = (value) => typeof value === "string";
const isReference: Check = (value) => value === null || isElementId(value);
const isBinding: Check = (value) =>
  value === null || (isObject(value) && isElementId(value.elementId));

const all = (check: Check, names: string[]) =>
  names.map((name) => [name, check] as const);

/** Of the fields this version reads. */
const CHECKS: ReadonlyMap<string, Check> = new Map([
  ...all(isBounded, [
    "x",
    "y",
    "width",
    "height",
    "angle",
    "strokeWidth",
    "roughness",
    "opacity",
    "fontSize",
    "fontFamily",
    "lineHeight",
  ]),
  ...all(isString, [
    "strokeColor",
    "backgroundColor",
    "fillStyle",
    "strokeStyle",
    "text",
    "originalText",
    "textAlign",
    "verticalAlign",
  ]),
  ...all(isReference, ["containerId", "frameId"]),
  ...all(isBinding, ["startBinding", "endBinding"]),
  [
    "points",
    (value) =>
      Array.isArray(value) &&
      value.every((point) => Array.isArray(point) && point.every(isBounded)),
  ],
  ["groupIds", (value) => Array.isArray(value) && value.every(isString)],
  [
    "customData",
    (value) =>
      value === null ||
      (isObject(value) && (value.file === undefined || isFileId(value.file))),
  ],
]);

const DATA_URL = /^\s*data:([\w.+-]+\/[\w.+-]+)?(;[^,\s]*)?,/i;

class Rejected extends Error {}

/** A copy of what JSON can say, without the keys that reach into prototypes. */
function copy(value: unknown, depth: number, isText = false): unknown {
  if (typeof value === "string") {
    // Bytes of a picture belong into the storage, never into a board.
    if (!isText && DATA_URL.test(value)) throw new Rejected("embedded_data");
    return value;
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Rejected("number");
    return value;
  }
  if (typeof value !== "object") throw new Rejected("value");
  if (depth > MAX_JSON_DEPTH) throw new Rejected("too_deep");
  if (Array.isArray(value)) return value.map((it) => copy(it, depth + 1));
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Rejected("value");
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, it]) => it !== undefined)
      .map(([key, it]) => {
        if (FORBIDDEN_KEYS.has(key)) throw new Rejected("forbidden_key");
        const isWords =
          depth === 0 && (key === "text" || key === "originalText");
        return [key, copy(it, depth + 1, isWords)];
      }),
  );
}

export type ElementResult =
  { ok: true; element: BoardElement } | { ok: false; reason: string };

const sizeOf = (fields: Fields) =>
  new TextEncoder().encode(JSON.stringify(fields)).length;

/**
 * Checks an element from outside. What only an editor needs is left out, and a link that leads anywhere else than
 * a page may lead is removed. Two changes that are fine by themselves can make an element too large together. It may
 * still become smaller, so `before` gives what it was.
 */
export function parseElement(
  input: unknown,
  before?: () => Fields | undefined,
): ElementResult {
  const rejected = (reason: string): ElementResult => ({ ok: false, reason });
  if (!isObject(input)) return rejected("not_an_object");
  const fields = withoutEditorFields(input);
  if ("link" in fields && fields.link !== null && !isAllowedUrl(fields.link)) {
    fields.link = null;
  }
  let element: Fields;
  try {
    element = copy(fields, 0) as Fields;
  } catch (error) {
    if (error instanceof Rejected) return rejected(error.message);
    throw error;
  }
  if (!isElementId(element.id)) return rejected("id");
  const { type } = element;
  if (typeof type !== "string" || !type || type.length > MAX_ID_LENGTH) {
    return rejected("type");
  }
  // The name of the entry that holds a new element in the document.
  if (Object.hasOwn(element, "")) return rejected("forbidden_key");
  for (const [name, value] of Object.entries(element)) {
    if (CHECKS.get(name)?.(value) === false) return rejected(name);
  }
  const size = sizeOf(element);
  if (size > MAX_ELEMENT_BYTES) {
    const old = before?.();
    if (!old || size >= sizeOf(old)) return rejected("element_too_large");
  }
  return { ok: true, element: element as BoardElement };
}
