/**
 * The elements of a board in a Yjs document: a map from the ID to the element. A new element is one value, and only a
 * changed field gets an entry of its own that covers the first value. So two authors change different fields of one
 * element without losing anything, and a large board needs little memory. A browser loads this too.
 */

import * as Y from "yjs";
import {
  isObject,
  withoutEditorFields,
  type BoardElement,
  type Fields,
  type Patch,
} from "./element";

/** Of the element as it was made. No field of an element has this name. */
export const BASE = "";
const ROOT = "elements";

/** What is stored cannot be read. Never take this for an empty board. */
export class BoardStateError extends Error {
  constructor(readonly reason: "damaged" | "newer_format" = "damaged") {
    super(`The stored board cannot be read: ${reason}.`);
    this.name = "BoardStateError";
  }
}

export type Entry = Y.Map<unknown>;

export function merged(entry: Iterable<[string, unknown]>): BoardElement {
  const values = [...entry];
  const base = values.find(([name]) => name === BASE)![1];
  const fields = new Map(Object.entries(base as Fields));
  for (const [name, value] of values) {
    if (name === BASE) continue;
    if (value === undefined) fields.delete(name);
    else fields.set(name, value);
  }
  return Object.fromEntries(fields) as BoardElement;
}

export function isEntry(entry: unknown, id: string): entry is Entry {
  if (!(entry instanceof Y.Map) || entry._start !== null) return false;
  const base: unknown = entry.get(BASE);
  return isObject(base) && base.id === id && typeof base.type === "string";
}

export const hasOnlyElements = (doc: Y.Doc) =>
  [...doc.share.keys()].every((name) => name === ROOT) &&
  (doc.share.get(ROOT)?._start ?? null) === null;

function entryOf(whole: BoardElement): Entry {
  const fields = Object.fromEntries(
    Object.entries(withoutEditorFields(whole)).filter(
      ([, value]) => value !== undefined,
    ),
  );
  return new Y.Map([[BASE, fields]]);
}

/**
 * Reads a stored board into an empty document: the last state and every change after it. When that
 * fails, the document must not be used.
 */
export function loadBoard<Doc extends Y.Doc>(
  doc: Doc,
  updates: readonly Uint8Array[],
): Doc {
  if (updates.length === 0) throw new BoardStateError();
  try {
    doc.transact(() => {
      for (const update of updates) Y.applyUpdate(doc, update);
    });
    // Something the bytes build on is missing.
    if (doc.store.pendingStructs || doc.store.pendingDs) {
      throw new BoardStateError();
    }
    if (!hasOnlyElements(doc)) throw new BoardStateError();
    for (const [id, entry] of doc.getMap(ROOT)) {
      if (!isEntry(entry, id)) throw new BoardStateError();
    }
    return doc;
  } catch {
    throw new BoardStateError();
  }
}

/** What a board holds, as it is stored. See BoardView for what is shown. */
export abstract class StoredElements {
  protected readonly elements: Y.Map<Entry>;

  constructor(protected readonly doc: Y.Doc) {
    this.elements = doc.getMap<Entry>(ROOT);
  }

  get size(): number {
    return this.elements.size;
  }

  ids(): IterableIterator<string> {
    return this.elements.keys();
  }

  /** Nobody may change what comes back. */
  get(id: string): BoardElement | undefined {
    const entry = this.elements.get(id);
    return entry && merged(entry);
  }

  all(): BoardElement[] {
    return [...this.elements.values()].map(merged);
  }

  /**
   * Whether the document still holds a value that a later one covers. Nobody is shown it, but it goes to everybody
   * who gets the document.
   */
  hasCoveredValues(): boolean {
    for (const entry of this.elements.values()) {
      const base = entry.get(BASE) as Fields;
      for (const name of entry.keys()) if (name in base) return true;
    }
    return false;
  }

  /** The whole state. */
  state(): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc);
  }

  protected apply({ id, set, whole }: Patch) {
    const entry = this.elements.get(id);
    if (!set) {
      if (entry) this.elements.delete(id);
      return;
    }
    if (!entry) {
      if (whole) this.elements.set(id, entryOf(whole));
      return;
    }
    for (const [name, value] of Object.entries(withoutEditorFields(set))) {
      entry.set(name, value);
    }
  }
}

export class BoardDocument extends StoredElements {
  /** A new board, with these elements. */
  static create(elements: Iterable<BoardElement> = []): BoardDocument {
    const board = new BoardDocument(new Y.Doc());
    board.edit(
      [...elements].map((element) => ({
        id: element.id,
        set: element,
        whole: element,
      })),
    );
    return board;
  }

  static load(updates: readonly Uint8Array[]): BoardDocument {
    return new BoardDocument(loadBoard(new Y.Doc(), updates));
  }

  /** Gives the change to store and send, or null when nothing changed. The patches must have been checked. */
  edit(patches: readonly Patch[]): Uint8Array | null {
    const updates: Uint8Array[] = [];
    const record = (update: Uint8Array) => updates.push(update);
    this.doc.on("update", record);
    this.doc.transact(() => patches.forEach((patch) => this.apply(patch)));
    this.doc.off("update", record);
    return updates[0] ?? null;
  }

  /** Tells which elements each change adds, changes or removes, and whether it was made here with `edit`. */
  onChange(listener: (ids: Set<string>, isOwn: boolean) => void): () => void {
    const tell = (
      events: Y.YEvent<Y.AbstractType<unknown>>[],
      { local }: Y.Transaction,
    ) =>
      listener(
        new Set(
          events.flatMap(({ target, keys, path }) =>
            (target as unknown) === this.elements
              ? [...keys.keys()]
              : [String(path[0])],
          ),
        ),
        local,
      );
    this.elements.observeDeep(tell);
    return () => this.elements.unobserveDeep(tell);
  }

  /** The same board in a fresh document, without the history that only makes it large. */
  rewrite(): BoardDocument {
    return BoardDocument.create(this.all());
  }
}
