/**
 * The elements of a board in a Yjs document: a map from the ID to the element. A new element is one value, and only a
 * changed field gets an entry of its own that covers the first value. So two authors change different fields of one
 * element without losing anything, and a large board needs little memory.
 */

import * as Y from "yjs";
import { withTimeLimit } from "@/lib/pages/collab/time-limit";
import {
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

/** The stored bytes are no board. Never take this for an empty one. */
export class BoardStateError extends Error {
  constructor() {
    super("The stored state is no board.");
    this.name = "BoardStateError";
  }
}

type Entry = Y.Map<unknown>;

function merged(entry: Entry): BoardElement {
  const fields = new Map(Object.entries(entry.get(BASE) as Fields));
  for (const [name, value] of entry.entries()) {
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

export class BoardDocument {
  private readonly elements: Y.Map<Entry>;

  private constructor(private readonly doc: Y.Doc) {
    this.elements = doc.getMap<Entry>(ROOT);
  }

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

  /** Reads a stored board: the last state and every change after it. */
  static load(updates: readonly Uint8Array[]): BoardDocument {
    if (updates.length === 0) throw new BoardStateError();
    const doc = new Y.Doc();
    try {
      doc.transact(() => {
        for (const update of updates) Y.applyUpdate(doc, update);
      });
      // Something the bytes build on is missing.
      if (doc.store.pendingStructs || doc.store.pendingDs) {
        throw new BoardStateError();
      }
      if (!hasOnlyElements(doc)) throw new BoardStateError();
      const board = new BoardDocument(doc);
      for (const [id, entry] of board.elements) {
        if (!isEntry(entry, id)) throw new BoardStateError();
      }
      return board;
    } catch {
      throw new BoardStateError();
    }
  }

  get size(): number {
    return this.elements.size;
  }

  ids(): IterableIterator<string> {
    return this.elements.keys();
  }

  /** As it is stored, see BoardView for what is shown. Nobody may change what comes back. */
  get(id: string): BoardElement | undefined {
    const entry = this.elements.get(id);
    return entry && merged(entry);
  }

  all(): BoardElement[] {
    return [...this.elements.values()].map(merged);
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

  /** The whole state. */
  state(): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc);
  }

  /** The same board in a fresh document, without the history that only makes it large. */
  rewrite(): BoardDocument {
    return BoardDocument.create(this.all());
  }

  private apply({ id, set, whole }: Patch) {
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

export type JoinResult =
  | {
      status: "ok";
      /**
       * What to store and send, null when the board had all of it already. It can hold more than was sent, such as a
       * removed link, so it goes back to the author too.
       */
      change: { update: Uint8Array; ids: string[] } | null;
    }
  /** It builds on something the board does not have (yet). */
  | { status: "incomplete" }
  | { status: "invalid_change" | "board_too_large" };

/** Yjs can be made to take minutes for a small message. */
const TIME_LIMIT_MS = 3_000;
/** A few bytes can make the state grow by several times as much. */
const MAX_GROWTH = 16;

/** A change is tried out on a copy before it is stored. Any result but "ok" leaves the copy unusable. */
export class BoardCopy {
  private readonly doc = new Y.Doc();
  private readonly elements: Y.Map<Entry>;
  private readonly updates: Uint8Array[] = [];
  /** Of the state, never less than it has. To measure it every time would take too long. */
  private bytes = 0;

  constructor(stored: readonly Uint8Array[]) {
    const state = BoardDocument.load(stored).state();
    Y.applyUpdate(this.doc, state);
    this.bytes = state.length;
    this.elements = this.doc.getMap<Entry>(ROOT);
    this.doc.on("update", (update: Uint8Array) => this.updates.push(update));
  }

  join(update: Uint8Array): JoinResult {
    try {
      return withTimeLimit(TIME_LIMIT_MS, () => this.tryJoin(update));
    } catch {
      // Whatever it is, only the bytes of the author can have caused it.
      return { status: "invalid_change" };
    }
  }

  private tryJoin(update: Uint8Array): JoinResult {
    const { doc, elements } = this;
    const countBefore = elements.size;
    const bytesBefore = this.bytes;
    const ids = new Set<string>();
    this.updates.length = 0;
    let status: JoinResult["status"] = "ok";
    doc.transact((transaction) => {
      Y.applyUpdate(doc, update);
      this.bytes += MAX_GROWTH * update.length;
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
        if (elements.has(id) && !this.check(id)) {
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

    if (this.updates.length === 0) {
      this.bytes = bytesBefore;
      return { status: "ok", change: null };
    }
    if (this.bytes > MAX_STATE_BYTES) {
      this.bytes = Y.encodeStateAsUpdate(doc).length;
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
      },
    };
  }

  /** Whether an element that changed is valid. What a check would leave out is removed from it. */
  private check(id: string): boolean {
    const entry: unknown = this.elements.get(id);
    if (!isEntry(entry, id)) return false;
    const element = merged(entry);
    const parsed = parseElement(element);
    if (!parsed.ok || parsed.element.id !== id) return false;
    for (const name of Object.keys(element)) {
      const next = parsed.element[name];
      if (!isSame(element[name], next)) entry.set(name, next);
    }
    return true;
  }
}
