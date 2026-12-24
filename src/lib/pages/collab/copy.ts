/** A copy of an open page or description. A change is tried out on it before it is stored, and only then reaches anybody else. */

import * as Y from "yjs";
import { checkPage, type SchemaName } from "../format/validate";
import { repairIds } from "./repair";
import {
  blockLimit,
  MAX_STATE_BYTES,
  recordUpdates,
  type StoredChange,
} from "./source";
import { MARKDOWN } from "./shape";
import { FRAGMENT, readState, StateError, type ReadState } from "./state";
import { repairStructure } from "./structure";
import { keyOf, listTargets, type Target } from "./targets";
import { withTimeLimit } from "./time-limit";
import { placesOf, withoutPlaces } from "./without-map";

export type JoinResult =
  | {
      status: "ok";
      /** Null when the page had all of it already. The state is the one of the copy. */
      change: Omit<StoredChange, "state"> | null;
      /** Objects the page did not point to before. */
      newTargets: Target[];
      /** Objects the page pointed to before and does not any more. */
      goneTargets: Target[];
    }
  /** It builds on something the page does not have (yet). */
  | { status: "incomplete" }
  | { status: "invalid_change" | "page_too_large" };

/** Yjs can be made to take minutes for a small message. The largest valid page needs a tenth of this. */
const TIME_LIMIT_MS = 3_000;
/** A few bytes that split a text or remove its middle make the state grow by several times as much. */
const MAX_GROWTH = 16;

/** Any result but "ok" leaves a change in the copy that is not stored. It must not be used again then. */
export class PageCopy {
  private readonly doc = new Y.Doc();
  private readonly updates = recordUpdates(this.doc);
  /** Of the state, never less than it has. To measure it every time would take longer than the change itself. */
  private bytes = 0;
  /** Null when it has to be read again. */
  private known: ReturnType<typeof summarize> | null = null;
  /** Only of a description. */
  private readonly markdown: Y.Map<unknown> | null;

  constructor(
    state: Uint8Array,
    private readonly format: number,
    private readonly schema: SchemaName = "page",
  ) {
    this.markdown = schema === "text" ? this.doc.getMap(MARKDOWN) : null;
    this.follow([state]);
  }

  /** Takes over what is stored. */
  follow(updates: Uint8Array[]): void {
    this.doc.transact(() => {
      for (const update of updates) this.apply(update);
    });
    this.known = null;
  }

  /**
   * Joins what an author changed, in the order it was sent.
   * shortcut: reads and checks the whole page every time, about 15 ms per 1,000 blocks. Read only the changed blocks
   * at the top level when many people write on large pages.
   */
  join(updates: Uint8Array[]): JoinResult {
    try {
      return withTimeLimit(TIME_LIMIT_MS, () => this.tryJoin(updates));
    } catch {
      // Whatever it is, only the bytes of the author can have caused it.
      return { status: "invalid_change" };
    }
  }

  /** The whole state, without any text that was removed. */
  get state(): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc);
  }

  /**
   * What somebody with this state vector has not got, for those who have it open. Of a description without its
   * Markdown, which still has what others have removed from the blocks.
   */
  since(stateVector?: Uint8Array): Uint8Array {
    const update = Y.encodeStateAsUpdate(this.doc, stateVector);
    return this.markdown
      ? withoutPlaces(update, placesOf(this.markdown))
      : update;
  }

  private apply(update: Uint8Array) {
    Y.applyUpdate(this.doc, update);
    this.bytes += MAX_GROWTH * update.length;
  }

  private tryJoin(updates: Uint8Array[]): JoinResult {
    const { doc, format, markdown, schema } = this;
    this.known ??= summarize(readState(doc, format));
    const before = this.known;
    if (this.bytes > MAX_STATE_BYTES) this.bytes = this.state.length;
    const bytesBefore = this.bytes;
    this.updates.length = 0;
    let after = before;
    let blocks: string[] = [];
    const status = doc.transact((transaction): JoinResult["status"] => {
      for (const update of updates) this.apply(update);
      if (doc.store.pendingStructs || doc.store.pendingDs) return "incomplete";
      // Nothing else would ever look at it.
      if (doc.share.size > (markdown ? 2 : 1)) throw new StateError();
      if (markdown && touches(transaction, markdown)) throw new StateError();
      if (!addsAnything(transaction)) return "ok";
      let state = readState(doc, format);
      repairIds(state);
      let check = checkPage(state.page, schema);
      // With too many blocks there is nothing to mend, and it could take any number of new ones.
      if (!check.ok && !blockLimit(check.issues)) {
        repairStructure(doc.getXmlFragment(FRAGMENT));
        state = readState(doc, format);
        repairIds(state);
        check = checkPage(state.page, schema);
      }
      if (!check.ok) {
        return blockLimit(check.issues) ? "page_too_large" : "invalid_change";
      }
      after = summarize(state);
      blocks = changedBlocks(transaction, before.items, after.items);
      return "ok";
    });
    if (status !== "ok") return { status };

    const recorded = [...this.updates];
    if (recorded.length === 0) {
      this.bytes = bytesBefore;
      return { status, change: null, newTargets: [], goneTargets: [] };
    }
    if (this.bytes > MAX_STATE_BYTES) {
      this.bytes = this.state.length;
      // A page that is too large already may still become smaller.
      if (this.bytes > MAX_STATE_BYTES && this.bytes > bytesBefore) {
        return { status: "page_too_large" };
      }
    }
    this.known = after;
    return {
      status,
      change: {
        update: recorded.length === 1 ? recorded[0]! : Y.mergeUpdates(recorded),
        blocks,
      },
      newTargets: missingIn(before.targets, after.targets),
      goneTargets: missingIn(after.targets, before.targets),
    };
  }
}

const missingIn = (known: Map<string, Target>, targets: Map<string, Target>) =>
  [...targets].filter(([key]) => !known.has(key)).map(([, target]) => target);

/** Also true for text that its author removed at once: later changes of the same author build on it. */
function addsAnything({ doc, beforeState, deleteSet }: Y.Transaction) {
  return (
    deleteSet.clients.size > 0 ||
    [...doc.store.clients.keys()].some(
      (client) =>
        Y.getState(doc.store, client) !== (beforeState.get(client) ?? 0),
    )
  );
}

/**
 * Whether a change concerns the Markdown. That includes going on in the name of who wrote it: nobody who has got the
 * description without it could apply that.
 */
function touches(
  { changed, beforeState, doc }: Y.Transaction,
  markdown: Y.Map<unknown>,
): boolean {
  return (
    changed.has(markdown as never) ||
    [...placesOf(markdown).keys()].some(
      (client) => Y.getState(doc.store, client) !== beforeState.get(client),
    )
  );
}

/** Where each block is and what the page points to. */
function summarize({ page, items }: ReadState) {
  const ids = new Map<string, string>();
  for (const [item, { node }] of items) {
    const id = node?.attrs?.id;
    if (typeof id === "string") ids.set(id, item);
  }
  const targets = listTargets(page.content ?? []);
  return {
    items: ids,
    targets: new Map(targets.map((target) => [keyOf(target), target])),
  };
}

/** IDs of all blocks that are new, gone, moved or changed. */
function changedBlocks(
  { changed }: Y.Transaction,
  before: Map<string, string>,
  after: Map<string, string>,
): string[] {
  const ids = new Set<string>();
  // Yjs moves a block by making it anew.
  for (const [id, item] of after) if (before.get(id) !== item) ids.add(id);
  for (const id of before.keys()) if (!after.has(id)) ids.add(id);
  for (const type of changed.keys()) {
    let around: unknown = type;
    while (around instanceof Y.AbstractType) {
      const id =
        around instanceof Y.XmlElement ? around.getAttribute("id") : undefined;
      if (typeof id === "string" && after.has(id)) {
        ids.add(id);
        break;
      }
      around = around.parent;
    }
  }
  return [...ids];
}
