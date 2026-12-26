/** Who is mentioned anew since a text was counted, and by which change. See app.mention_count. */

import * as Y from "yjs";
import { mentionedAccountId } from "@/lib/notifications/rules";
import { isBlockId } from "../format/ids";
import { NODES } from "../format/schema";
import { descriptionState } from "./description";
import { guarded, type Failure, type StateFailure } from "./source";
import { FRAGMENT, itemKey, loadDoc, StateError } from "./state";

export interface CountMentionsInput {
  /** Up to where the text is counted, -1 for not at all. */
  revision: number;
  /** How often it named each account then. Null: to be read from that revision. */
  counts: Record<string, number> | null;
  /** Later revisions that count without anybody being told. */
  silent: number[];
  /** The checkpoint that everything here is based on, revision 0 for a description without a log. */
  start: { revision: number; state: Uint8Array } | { text: string };
  /** Every change after that, one per revision. */
  updates: Uint8Array[];
  /** Who made each of them. */
  actors: string[];
}

export interface NewMention {
  account: string;
  /** The block it stands in. */
  block: string | null;
  /** The change that added it, 0 for the text a task came with. */
  revision: number;
}

export type CountMentionsResult =
  | {
      ok: true;
      counts: Record<string, number>;
      /** In the order of the text. */
      mentions: NewMention[];
    }
  | Failure<StateFailure>;

interface Place {
  account: string;
  block: string | null;
}
interface Known extends Place {
  /** The change that added it. Null: counted before, or in its place. */
  from: number | null;
}

const NAME = "mention";

/**
 * Follows every mention through the changes, because the last writer need not be who added it. A mention that is gone and
 * one that comes with the same change are the same one, and so are one that was counted and any that comes later in
 * its place. So as many are new as there are more than counted.
 */
export function countMentions(input: CountMentionsInput): CountMentionsResult {
  return guarded(() => {
    const { revision, counts, updates, actors } = input;
    const silent = new Set(input.silent);
    const start =
      "text" in input.start
        ? {
            revision: 0,
            state: descriptionState({ taskId: "", text: input.start.text }),
          }
        : input.start;
    const counted = Math.max(revision - start.revision, 0);
    const doc = loadDoc([start.state, ...updates.slice(0, counted)]);

    let known = new Map<string, Known>();
    const isNewText = revision < 0 && start.revision === 0;
    for (const [key, place] of placesIn(doc)) {
      known.set(key, { ...place, from: isNewText ? 0 : null });
    }
    /** How many counted ones of each account are gone. */
    const missing = new Map<string, number>();
    const now = countOf(known.values());
    for (const [account, count] of Object.entries(counts ?? {})) {
      missing.set(account, Math.max(count - (now[account] ?? 0), 0));
    }

    updates.slice(counted).forEach((update, index) => {
      const at = counted + index;
      Y.applyUpdate(doc, update);
      if (known.size === 0 && !Buffer.from(update).includes(NAME)) return;
      const change = start.revision + at + 1;
      known = follow(known, placesIn(doc), missing, {
        revision: change,
        isSilent: silent.has(change),
        isBySame: (other) => actors[other - start.revision - 1] === actors[at],
      });
    });
    if (doc.store.pendingStructs || doc.store.pendingDs) throw new StateError();

    return {
      ok: true,
      counts: countOf(known.values()),
      mentions: [...known.values()].flatMap(({ from, ...place }) =>
        from === null ? [] : [{ ...place, revision: from }],
      ),
    };
  });
}

function follow(
  before: Map<string, Known>,
  after: Map<string, Place>,
  missing: Map<string, number>,
  change: {
    revision: number;
    isSilent: boolean;
    /** Whether an earlier change is by the same actor. */
    isBySame: (revision: number) => boolean;
  },
): Map<string, Known> {
  if (change.isSilent) missing.clear();
  const gone = Map.groupBy(
    [...before].filter(([key]) => !after.has(key)).map(([, it]) => it),
    ({ account }) => account,
  );
  const result = new Map<string, Known>();
  for (const [key, place] of after) {
    const stayed = before.get(key);
    result.set(key, {
      ...place,
      from: stayed
        ? stayed.from
        : change.isSilent
          ? null
          : inherit(place, gone.get(place.account), missing, change.revision),
    });
  }
  if (change.isSilent) return result;

  for (const [account, left] of gone) {
    const counted = left.filter(({ from }) => from === null).length;
    if (counted > 0) {
      missing.set(account, (missing.get(account) ?? 0) + counted);
    }
  }
  // Written first and only then removed from its old place.
  for (const [account, count] of missing) {
    const added = [...result.values()]
      .filter((it) => it.account === account && it.from !== null)
      .sort((a, b) => a.from! - b.from!);
    const own = added.filter(({ from }) => change.isBySame(from!));
    const heirs = [...new Set([...own, ...added])].slice(0, count);
    for (const heir of heirs) heir.from = null;
    missing.set(account, count - heirs.length);
  }
  return result;
}

/** Whose place a mention takes that was not there before. */
function inherit(
  { account, block }: Place,
  gone: Known[] = [],
  missing: Map<string, number>,
  revision: number,
): number | null {
  const same = gone.findIndex((it) => it.block === block);
  const counted = gone.findIndex(({ from }) => from === null);
  const [old] = gone.splice(same >= 0 ? same : Math.max(counted, 0), 1);
  if (old) return old.from;
  const count = missing.get(account) ?? 0;
  if (count === 0) return revision;
  missing.set(account, count - 1);
  return null;
}

function countOf(places: Iterable<Place>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { account } of places)
    counts[account] = (counts[account] ?? 0) + 1;
  return counts;
}

/** Every mention of an account in the order of the text. What stands in an unknown block is not shown. */
function placesIn(doc: Y.Doc): Map<string, Place> {
  const places = new Map<string, Place>();
  type Entry = { type: unknown; block: string | null };
  const stack: Entry[] = [{ type: doc.getXmlFragment(FRAGMENT), block: null }];
  while (stack.length > 0) {
    const { type, block } = stack.pop()!;
    if (!(type instanceof Y.XmlFragment)) continue;
    let inside = block;
    if (type instanceof Y.XmlElement) {
      if (!NODES.has(type.nodeName)) continue;
      if (type.nodeName === NAME) {
        const account = mentionedAccountId(type.getAttribute("account"));
        if (account) places.set(itemKey(type), { account, block });
        continue;
      }
      const id: unknown = type.getAttribute("id");
      if (isBlockId(id)) inside = id;
    }
    for (const child of type.toArray().toReversed()) {
      stack.push({ type: child, block: inside });
    }
  }
  return places;
}
