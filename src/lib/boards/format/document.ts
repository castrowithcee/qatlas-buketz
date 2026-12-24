/**
 * The elements of a board in a Yjs document: a map from the ID to the element. A new element is one value, and only a
 * changed field gets an entry of its own that covers the first value. So two authors change different fields of one
 * element without losing anything, and a large board needs little memory.
 */

import * as Y from "yjs";
import { withTimeLimit } from "@/lib/pages/collab/time-limit";
import {
  fileOf,
  isElementId,
  isObject,
  isSame,
  parseElement,
  withoutEditorFields,
  type BoardElement,
  type Fields,
  type Patch,
} from "./element";
import { MAX_ELEMENTS, MAX_STATE_BYTES } from "./limits";

/** Of the element as it was made. No field of an element has this name. */
const BASE = "";
const ROOT = "elements";

/** What is stored cannot be read. Never take this for an empty board. */
export class BoardStateError extends Error {
  constructor(readonly reason: "damaged" | "newer_format" = "damaged") {
    super(`The stored board cannot be read: ${reason}.`);
    this.name = "BoardStateError";
  }
}

type Entry = Y.Map<unknown>;

function merged(entry: Iterable<[string, unknown]>): BoardElement {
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

function isEntry(entry: unknown, id: string): entry is Entry {
  if (!(entry instanceof Y.Map) || entry._start !== null) return false;
  const base: unknown = entry.get(BASE);
  return isObject(base) && base.id === id && typeof base.type === "string";
}

const hasOnlyElements = (doc: Y.Doc) =>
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
abstract class StoredElements {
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

  /** The same board in a fresh document, without the history that only makes it large. */
  rewrite(): BoardDocument {
    return BoardDocument.create(this.all());
  }
}

export type JoinResult =
  | {
      status: "ok";
      /**
       * What to store and send, null when the board had all of it already. It can hold more than was sent, such as a
       * removed link, so it goes back to the author too.
       */
      change: {
        update: Uint8Array;
        /** Of the elements it adds, changes or removes. */
        ids: string[];
        /** Files that no element named before. */
        newFiles: string[];
      } | null;
    }
  /** It builds on something the board does not have (yet). */
  | { status: "incomplete" }
  | { status: "invalid_change" | "board_too_large" };

/** Yjs can be made to take minutes for a small message. */
const TIME_LIMIT_MS = 3_000;
/** A few bytes can make the state grow by several times as much. */
const MAX_GROWTH = 16;

const bytesOf = (updates: readonly Uint8Array[]) =>
  updates.reduce((sum, { length }) => sum + length, 0);

/** The file an element names, without putting the element together. */
const fileIn = (entry: Entry) =>
  fileOf({
    customData: entry.has("customData")
      ? entry.get("customData")
      : (entry.get(BASE) as Fields).customData,
  })?.toLowerCase();

/** An element as it was before the transaction that runs, undefined for a new one. */
function elementBefore(
  entry: Entry,
  transaction: Y.Transaction,
): BoardElement | undefined {
  const { client, clock } = entry._item!.id;
  if (clock >= (transaction.beforeState.get(client) ?? 0)) return undefined;
  const values = new Map(entry.entries());
  const names = (transaction.changed as Map<unknown, Set<string>>).get(entry);
  const { keys } = new Y.YMapEvent(entry, transaction, names ?? new Set())
    .changes;
  for (const [name, { action, oldValue }] of keys) {
    if (action === "add") values.delete(name);
    else values.set(name, oldValue);
  }
  return merged(values);
}

/**
 * A change is tried out on a copy before it is stored. Any result but "ok" leaves the copy
 * unusable.
 */
export class BoardCopy extends StoredElements {
  private readonly updates: Uint8Array[] = [];
  /** Of the state, never less than it has. To measure it every time would take too long. */
  private bytes: number;
  /** From the element to the file it names. */
  private files: Map<string, string>;

  constructor(stored: readonly Uint8Array[]) {
    super(loadBoard(new Y.Doc(), stored));
    this.bytes = this.state().length;
    this.files = this.readFiles();
    this.doc.on("update", (update: Uint8Array) => this.updates.push(update));
  }

  /** Joins changes from outside, as one. */
  join(...changes: Uint8Array[]): JoinResult {
    try {
      return withTimeLimit(TIME_LIMIT_MS, () =>
        this.attempt(
          () => changes.forEach((change) => Y.applyUpdate(this.doc, change)),
          bytesOf(changes),
        ),
      );
    } catch {
      // Whatever it is, only the bytes of the author can have caused it.
      return { status: "invalid_change" };
    }
  }

  change(patches: readonly Patch[]): JoinResult {
    return this.attempt(() => patches.forEach((patch) => this.apply(patch)));
  }

  /**
   * Takes over what was stored meanwhile. That has been checked, each change for itself: together
   * they may go a little beyond a limit, and then only what makes it smaller is taken.
   */
  follow(stored: readonly Uint8Array[]): void {
    if (stored.length === 0) return;
    this.doc.transact(() => {
      for (const update of stored) Y.applyUpdate(this.doc, update);
    });
    if (this.doc.store.pendingStructs || this.doc.store.pendingDs) {
      throw new BoardStateError();
    }
    this.bytes += MAX_GROWTH * bytesOf(stored);
    this.files = this.readFiles();
  }

  private readFiles() {
    const files = new Map<string, string>();
    for (const [id, entry] of this.elements) {
      const file = fileIn(entry);
      if (file) files.set(id, file);
    }
    return files;
  }

  /** Without the size of what comes in, that of what comes out counts. */
  private attempt(work: () => void, size?: number): JoinResult {
    const { doc, elements } = this;
    const countBefore = elements.size;
    const bytesBefore = this.bytes;
    const ids = new Set<string>();
    this.updates.length = 0;
    let status: JoinResult["status"] = "ok";
    doc.transact((transaction) => {
      work();
      if (doc.store.pendingStructs || doc.store.pendingDs) {
        status = "incomplete";
        return;
      }
      for (const [type, keys] of transaction.changed) {
        const isRoot = (type as unknown) === elements;
        if (!isRoot && type._item?.parent !== (elements as unknown)) {
          status = "invalid_change";
          return;
        }
        for (const key of keys) {
          if (key === null) {
            status = "invalid_change";
            return;
          }
          if (isRoot) ids.add(key);
        }
        if (!isRoot) ids.add(type._item!.parentSub!);
      }
      if (!hasOnlyElements(doc)) {
        status = "invalid_change";
        return;
      }
      for (const id of ids) {
        if (
          !isElementId(id) ||
          (elements.has(id) && !this.check(id, transaction))
        ) {
          status = "invalid_change";
          return;
        }
      }
      if (elements.size > MAX_ELEMENTS && elements.size > countBefore) {
        status = "board_too_large";
      }
    });
    // The transaction only ends here, so the casts undo what TypeScript cannot see.
    const result = status as JoinResult["status"];
    if (result !== "ok") return { status: result };
    if (this.updates.length === 0) return { status: "ok", change: null };

    this.bytes += MAX_GROWTH * (size ?? bytesOf(this.updates));
    if (this.bytes > MAX_STATE_BYTES) {
      this.bytes = this.state().length;
      // A board that is too large already may still become smaller.
      if (this.bytes > MAX_STATE_BYTES && this.bytes > bytesBefore) {
        return { status: "board_too_large" };
      }
    }
    return {
      status: "ok",
      change: {
        update:
          this.updates.length === 1
            ? this.updates[0]!
            : Y.mergeUpdates(this.updates),
        ids: [...ids],
        newFiles: this.followFiles(ids),
      },
    };
  }

  private followFiles(ids: Iterable<string>): string[] {
    const known = new Set(this.files.values());
    const added = new Set<string>();
    for (const id of ids) {
      const entry = this.elements.get(id);
      const file = entry && fileIn(entry);
      if (!file) {
        this.files.delete(id);
        continue;
      }
      if (!known.has(file)) added.add(file);
      this.files.set(id, file);
    }
    return [...added];
  }

  /** Whether an element that changed is valid. What a check would leave out is removed from it. */
  private check(id: string, transaction: Y.Transaction): boolean {
    const entry: unknown = this.elements.get(id);
    if (!isEntry(entry, id)) return false;
    const element = merged(entry);
    const parsed = parseElement(element, () =>
      elementBefore(entry, transaction),
    );
    if (!parsed.ok || parsed.element.id !== id) return false;
    for (const name of Object.keys(element)) {
      const next = parsed.element[name];
      if (!isSame(element[name], next)) entry.set(name, next);
    }
    return true;
  }
}
