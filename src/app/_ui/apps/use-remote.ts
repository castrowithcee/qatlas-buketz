import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppEntry } from "@/lib/apps";
import { useAppScene, type AskedEntries, type FoundEntries } from "./data";

/** Null as its answer: there is nothing to be shown at all. It is given what is there so far and the round it is for. */
export type Load<T> = (
  signal: AbortSignal,
  now: T | null,
  round: number,
) => Promise<T | null>;

export type Remote<T> = {
  value: T | null;
  /** gone: there is nothing to be shown, which nobody is told. */
  state: "busy" | "ready" | "failed" | "gone";
  /** The value is the answer to what was asked before, such as another search. */
  isOld: boolean;
  /** The one that the value is from. */
  round: number;
  /** Loads in another way, or once more. What is shown stays until the answer. */
  run: (load?: Load<T>) => void;
};

/**
 * What a block has to load: once it comes near the window, and again with every round and with another `load`, which
 * has to be the same one as long as it asks for the same.
 */
export function useRemote<T>(load: Load<T>, isNear: boolean): Remote<T> {
  const { round } = useAppScene();
  const [held, setHeld] = useState<{
    value: T | null;
    of?: Load<T>;
    round: number;
  }>({ value: null, round: -1 });
  const [state, setState] = useState<Remote<T>["state"]>("busy");
  const now = useRef<T | null>(null);
  const running = useRef<AbortController>(null);
  const done = useRef<{ load: Load<T>; round: number }>(null);

  const start = useCallback(
    async (run: Load<T>, round: number, of: Load<T>) => {
      running.current?.abort();
      const { signal } = (running.current = new AbortController());
      try {
        const found = await run(signal, now.current, round);
        if (signal.aborted) return;
        now.current = found;
        setHeld({ value: found, of, round });
        setState(found === null ? "gone" : "ready");
      } catch {
        if (!signal.aborted) setState("failed");
      }
    },
    [],
  );
  useEffect(() => {
    if (!isNear) return;
    if (done.current?.load === load && done.current.round === round) return;
    done.current = { load, round };
    void start(load, round, load);
  }, [isNear, load, round, start]);
  useEffect(
    () => () => {
      running.current?.abort();
      done.current = null;
    },
    [],
  );
  const run = (other: Load<T> = load) => {
    setState("busy");
    void start(other, round, load);
  };
  const { value, of, round: from } = held;
  return { value, state, isOld: of !== load, round: from, run };
}

/** What the server gives at once. */
const MOST = 100;

/**
 * Entries of a block, or without one of the page, part by part. A new round brings as many as there were, and another
 * filter or search begins anew. The limit of `wants` is the size of a part.
 */
export function useEntries(
  blockId: string | null,
  wants: AskedEntries,
  isNear: boolean,
): Remote<FoundEntries> & { more: () => void } {
  const { data, known, round } = useAppScene();
  const { entries: ask } = data;
  // The same object as long as it says the same: whenever the app is opened anew all of its options are other ones.
  const key = JSON.stringify(wants);
  const asked = useMemo(() => JSON.parse(key) as AskedEntries, [key]);
  const wanted = useRef({ asked, count: asked.limit });
  const read = useCallback<Load<FoundEntries>>(
    async (signal, from, round) => {
      if (wanted.current.asked !== asked) {
        wanted.current = { asked, count: asked.limit };
      }
      const { count } = wanted.current;
      const items = new Map<string, AppEntry>();
      for (const entry of from?.items ?? []) items.set(entry.id, entry);
      let next = from?.next ?? null;
      do {
        const found = await ask(
          blockId,
          {
            ...asked,
            limit: Math.min(MOST, Math.max(asked.limit, count - items.size)),
            ...(next && { cursor: next }),
          },
          signal,
        );
        if (!found) return null;
        // The page itself only tells the name and one value of each.
        if (blockId !== null && !signal.aborted) {
          known.note(blockId, found.items, round);
        }
        // One that was moved since is in two parts.
        for (const entry of found.items) {
          if (!items.has(entry.id)) items.set(entry.id, entry);
        }
        next = found.next;
      } while (next && items.size < count);
      return { items: [...items.values()], next };
    },
    [ask, known, blockId, asked],
  );
  const load = useCallback<Load<FoundEntries>>(
    (signal, _now, round) => read(signal, null, round),
    [read],
  );
  const remote = useRemote<FoundEntries>(load, isNear);
  return {
    ...remote,
    more() {
      // Where the former search ends, the new one does not go on.
      if (remote.isOld) return;
      const count = (remote.value?.items.length ?? 0) + asked.limit;
      wanted.current = { asked, count };
      // Those before it may just be loaded anew, which this takes the place of.
      remote.run(remote.round === round ? read : load);
    },
  };
}
