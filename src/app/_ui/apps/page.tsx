"use client";

import { useMemo, useState } from "react";
import type { OpenAppPage } from "@/lib/apps";
import { AppBlock } from "./block";
import { AppSceneProvider, type AppData, type AppFields } from "./data";
import { AppGrid } from "./grid";
import { KnownEntries } from "./known";
import { ListPage, type EntryChoice } from "./list-page";
import { useRound } from "./round";

/** One page of an app with all of its blocks. */
export function AppPageBlocks({
  page,
  fields,
  timeZone,
  data,
  choice,
}: {
  page: OpenAppPage;
  fields: AppFields;
  /** That of the base, where days begin. */
  timeZone: string;
  /** The same object as long as it is about the same page. */
  data: AppData;
  /** The entry that a page of kind list shows. */
  choice: EntryChoice;
}) {
  const round = useRound();
  const [known] = useState(() => new KnownEntries());
  const scene = useMemo(
    () => ({ data, fields, timeZone, round, known }),
    [data, fields, timeZone, round, known],
  );
  return (
    <AppSceneProvider value={scene}>
      {page.kind === "list" ? (
        <ListPage page={page} choice={choice} />
      ) : (
        <AppGrid blocks={page.blocks}>
          {(block) => <AppBlock block={block} />}
        </AppGrid>
      )}
    </AppSceneProvider>
  );
}
