"use client";

import { useState } from "react";

type Item = { id: string };
type Page<T> = { items: T[]; next: string | null };

/**
 * A list that starts with its newest page and grows by older ones. A newer first page, after a
 * refresh, replaces what it holds and keeps what was loaded before. If it holds nothing known, there
 * may be more in between: the list then begins anew with it, and the rest is loaded again.
 */
export function useOlder<T extends Item>(
  first: Page<T>,
  load: (after: string) => Promise<Page<T> | null>,
) {
  const [state, setState] = useState({
    from: first.items,
    items: first.items,
    /** Undefined as long as nothing older was loaded. */
    next: undefined as string | null | undefined,
    /** Counts how often the list began anew. */
    beginnings: 0,
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const without = (items: T[], known: T[]) =>
    items.filter((item) => !known.some(({ id }) => id === item.id));
  if (state.from !== first.items) {
    // What stood between items of the new page and is not in it any more is gone.
    const lastKnown = state.items.findLastIndex(({ id }) =>
      first.items.some((item) => item.id === id),
    );
    const isAnew = lastKnown === -1 && first.next !== null;
    const older =
      isAnew || first.next === null ? [] : state.items.slice(lastKnown + 1);
    setState({
      from: first.items,
      items: [...first.items, ...without(older, first.items)],
      next: isAnew ? undefined : state.next,
      beginnings: state.beginnings + (isAnew ? 1 : 0),
    });
  }
  const next = state.next === undefined ? first.next : state.next;
  return {
    /** The newest first. */
    items: state.items,
    more: next !== null,
    busy,
    failed,
    async loadOlder() {
      if (next === null) return;
      setBusy(true);
      setFailed(false);
      const page = await load(next).catch(() => null);
      setBusy(false);
      if (!page) return setFailed(true);
      setState((now) =>
        // The page follows on a list that is not there any more.
        now.beginnings !== state.beginnings
          ? now
          : {
              ...now,
              items: [...now.items, ...without(page.items, now.items)],
              next: page.next,
            },
      );
    },
    /** Takes over one item that changed, which may be older than the first page. */
    replace(changed: T) {
      setState((now) => ({
        ...now,
        items: now.items.map((item) =>
          item.id === changed.id ? changed : item,
        ),
      }));
    },
  };
}
