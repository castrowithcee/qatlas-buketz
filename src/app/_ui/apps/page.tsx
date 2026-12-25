"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppEntry, OpenAppPage } from "@/lib/apps";
import { EmptyState } from "../empty-state";
import { AppBlock } from "./block";
import {
  AppSceneProvider,
  useAppScene,
  type AppData,
  type AppFields,
} from "./data";
import { LoadFailed } from "./frame";
import { AppGrid } from "./grid";
import { useRemote } from "./use-remote";

/** Counts how often the window was left and looked at again: nothing tells an app of changes. */
function useReturns(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const onChange = () => {
      if (document.visibilityState === "visible") setCount((now) => now + 1);
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return count;
}

/** One page of an app with all of its blocks. */
export function AppPageBlocks({
  page,
  fields,
  data,
}: {
  page: OpenAppPage;
  fields: AppFields;
  /** The same object as long as it is about the same page. */
  data: AppData;
}) {
  const round = useReturns();
  const scene = useMemo(() => ({ data, fields, round }), [data, fields, round]);
  return (
    <AppSceneProvider value={scene}>
      {page.kind === "list" ? (
        <FirstEntry page={page} />
      ) : (
        <AppGrid blocks={page.blocks}>
          {(block) => <AppBlock block={block} />}
        </AppGrid>
      )}
    </AppSceneProvider>
  );
}

/** The blocks of a page of kind list for one entry, null where there is none. */
export function EntryBlocks({
  page,
  entry,
}: {
  page: OpenAppPage;
  entry: AppEntry | null;
}) {
  return (
    <div className="sm:border-line sm:rounded-content sm:bg-bg min-w-0 sm:border sm:p-5">
      <AppGrid blocks={page.blocks}>
        {(block) => <AppBlock block={block} entry={entry} />}
      </AppGrid>
    </div>
  );
}

/** shortcut: only the first entry can be seen, until the list stands beside it and chooses one. */
function FirstEntry({ page }: { page: OpenAppPage }) {
  const { data } = useAppScene();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const found = await data.entries(null, { limit: 1 }, signal);
      const [first] = found?.items ?? [];
      return (
        found && { entry: first ? await data.entry(first.id, signal) : null }
      );
    },
    [data],
  );
  const { value, state, run } = useRemote<{ entry: AppEntry | null }>(
    load,
    true,
  );
  return (
    <div aria-busy={state === "busy"} className="flex min-w-0 flex-col gap-3">
      {state === "failed" && (
        <LoadFailed isOld={value !== null} onRetry={() => run()} />
      )}
      {value && !value.entry && (
        <EmptyState title="Noch keine Einträge">
          Sobald es Einträge für dich gibt, erscheinen sie hier.
        </EmptyState>
      )}
      {value && <EntryBlocks page={page} entry={value.entry} />}
    </div>
  );
}
