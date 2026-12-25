/** The check of a change from outside: it is tried out on a copy of the board. Only for Node. */

import * as Y from "yjs";
import { withTimeLimit } from "@/lib/pages/collab/time-limit";
import { GUEST_LIMITS } from "../guest-rules";
import {
  BASE,
  BoardStateError,
  hasOnlyElements,
  isEntry,
  loadBoard,
  merged,
  StoredElements,
  type Entry,
} from "./document";
import {
  fileOf,
  isElementId,
  isSame,
  parseElement,
  type BoardElement,
  type Fields,
  type Patch,
} from "./element";
import { readGuestChange } from "./guest-change";
import { MAX_ELEMENTS, MAX_STATE_BYTES } from "./limits";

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
        /** Files that no element named before, as far as the copy knew then. */
        newFiles: string[];
        /** Files that no element names any more, as far as the copy knew then. */
        goneFiles: string[];
      } | null;
    }
  /** It builds on something the board does not have (yet). */
  | { status: "incomplete" }
  | { status: "invalid_change" | "board_too_large" };

/** What counts for changes of a guest besides the rules for everybody. */
export type GuestRules = {
  /** Whether the guest may draw under this client ID of Yjs, which nobody else has. */
  mayUse: (client: number) => boolean;
  /** Whether a guest may not put this link there. */
  isRefused: (link: string) => boolean;
};
export type GuestJoinResult =
  | (Extract<JoinResult, { status: "ok" }> & {
      /** The client IDs under which something new came. */
      clients: number[];
    })
  | Exclude<JoinResult, { status: "ok" }>;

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
 * unusable, unless it is still intact.
 */
export class BoardCopy extends StoredElements {
  /** Whether it is what it was at the last call of `begin`. */
  isIntact = true;
  /** How long it took to try out changes from outside since then. */
  busyMs = 0;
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

  /**
   * The same for a guest, whose changes are read before any of them is applied. A guest never has something that is
   * missing here but what the guest has drawn, so only that can be incomplete.
   */
  joinAsGuest(
    changes: readonly Uint8Array[],
    rules: GuestRules,
  ): GuestJoinResult {
    const since = performance.now();
    try {
      return withTimeLimit(GUEST_LIMITS.changeMs, () => {
        const read = readGuestChange(this.doc, changes, rules.mayUse);
        if (read.status !== "ok") return { status: read.status };
        const joined = this.attempt(
          () => changes.forEach((change) => Y.applyUpdate(this.doc, change)),
          bytesOf(changes),
          rules,
        );
        if (joined.status === "ok") return { ...joined, clients: read.clients };
        return joined.status === "incomplete"
          ? { status: "invalid_change" }
          : joined;
      });
    } catch {
      return { status: "invalid_change" };
    } finally {
      this.busyMs += performance.now() - since;
    }
  }

  begin(): void {
    this.isIntact = true;
    this.busyMs = 0;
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
  private attempt(
    work: () => void,
    size?: number,
    guest?: GuestRules,
  ): JoinResult {
    this.isIntact = false;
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
          (elements.has(id) && !this.check(id, transaction, guest))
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
        ...this.followFiles(ids),
      },
    };
  }

  /** Those of the files that no element names. */
  withoutFiles(files: Iterable<string>): string[] {
    const missing = new Set(files);
    if (missing.size > 0) {
      for (const file of this.files.values()) missing.delete(file);
    }
    return [...missing];
  }

  /** What these elements name. */
  filesOf(ids: Iterable<string>): string[] {
    const files = [...ids].flatMap((id) => this.files.get(id) ?? []);
    return [...new Set(files)];
  }

  private followFiles(ids: Iterable<string>) {
    const known = new Set(this.files.values());
    const added = new Set<string>();
    const left = new Set<string>();
    for (const id of ids) {
      const entry = this.elements.get(id);
      const file = entry && fileIn(entry);
      const before = this.files.get(id);
      if (before && before !== file) left.add(before);
      if (!file) {
        this.files.delete(id);
        continue;
      }
      if (!known.has(file)) added.add(file);
      this.files.set(id, file);
    }
    return {
      newFiles: [...added],
      goneFiles: this.withoutFiles(left),
    };
  }

  /** Whether an element that changed is valid. What a check would leave out is removed from it. */
  private check(
    id: string,
    transaction: Y.Transaction,
    guest?: GuestRules,
  ): boolean {
    const entry: unknown = this.elements.get(id);
    if (!isEntry(entry, id)) return false;
    const element = merged(entry);
    const before = () => elementBefore(entry, transaction);
    const parsed = parseElement(element, before);
    if (!parsed.ok || parsed.element.id !== id) return false;
    const { link } = parsed.element;
    if (
      typeof link === "string" &&
      guest?.isRefused(link) &&
      before()?.link !== link
    ) {
      return false;
    }
    for (const name of Object.keys(element)) {
      const next = parsed.element[name];
      if (!isSame(element[name], next)) entry.set(name, next);
    }
    return true;
  }
}
