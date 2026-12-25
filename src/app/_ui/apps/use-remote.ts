import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppEntry } from "@/lib/apps";
import { useAppScene, type AskedEntries, type FoundEntries } from "./data";

/** Null as its answer: there is nothing to be shown at all. It is given what is there so far. */
export type Load<T> = (signal: AbortSignal, now: T | null) => Promise<T | null>;

export type Remote<T> = {
  value: T | null;
  /** gone: there is nothing to be shown, which nobody is told. */
  state: "busy" | "ready" | "failed" | "gone";
  /** Loads in another way, or once more. What is shown stays until the answer. */
  run: (load?: Load<T>) => void;
};

/**
 * What a block has to load: once it comes near the window, and again with every round and with another `load`, which
 * has to be the same one as long as it asks for the same.
 */
export function useRemote<T>(load: Load<T>, isNear: boolean): Remote<T> {
  const { round } = useAppScene();
  const [value, setValue] = useState<T | null>(null);
  const [state, setState] = useState<Remote<T>["state"]>("busy");
  const now = useRef<T | null>(null);
  const running = useRef<AbortController>(null);
  const done = useRef<{ load: Load<T>; round: number }>(null);

  const start = useCallback(async (load: Load<T>) => {
    running.current?.abort();
    const { signal } = (running.current = new AbortController());
    try {
      const found = await load(signal, now.current);
      if (signal.aborted) return;
      now.current = found;
      setValue(found);
      setState(found === null ? "gone" : "ready");
    } catch {
      if (!signal.aborted) setState("failed");
    }
  }, []);
  useEffect(() => {
    if (!isNear) return;
    if (done.current?.load === load && done.current.round === round) return;
    done.current = { load, round };
    void start(load);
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
    void start(other);
  };
  return { value, state, run };
}

/**
 * Entries of a block, or without one of the page, part by part. A new round brings as many as there were. The limit of
 * `wants` is the size of a part.
 */
export function useEntries(
  blockId: string | null,
  wants: AskedEntries,
  isNear: boolean,
): Remote<FoundEntries> & { more: () => void } {
  const { data } = useAppScene();
  // The same object as long as it says the same: whenever the app is opened anew all of its options are other ones.
  const key = JSON.stringify(wants);
  const asked = useMemo(() => JSON.parse(key) as AskedEntries, [key]);
  const wanted = useRef(asked.limit);
  const read = useCallback(
    async (signal: AbortSignal, from: FoundEntries | null) => {
      const items = new Map<string, AppEntry>();
      for (const entry of from?.items ?? []) items.set(entry.id, entry);
      let next = from?.next ?? null;
      do {
        const found = await data.entries(
          blockId,
          { ...asked, ...(next && { cursor: next }) },
          signal,
        );
        if (!found) return null;
        // One that was moved since is in two parts.
        for (const entry of found.items) {
          if (!items.has(entry.id)) items.set(entry.id, entry);
        }
        next = found.next;
      } while (next && items.size < wanted.current);
      return { items: [...items.values()], next };
    },
    [data, blockId, asked],
  );
  const load = useCallback((signal: AbortSignal) => read(signal, null), [read]);
  const remote = useRemote<FoundEntries>(load, isNear);
  return {
    ...remote,
    more() {
      wanted.current = (remote.value?.items.length ?? 0) + asked.limit;
      remote.run(read);
    },
  };
}
