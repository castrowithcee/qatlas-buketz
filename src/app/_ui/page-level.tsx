"use client";

import { useEffect, useRef } from "react";
import type { PagePlace } from "@/lib/pages";
import { Button } from "./button";
import { Notice } from "./form";
import type { LevelPart, TreePage } from "./page-tree-part";
import {
  loadMore,
  showLevel,
  usePageTrees,
  type Level,
} from "./page-tree-store";

/** The pages directly below one, null for the top of the place, kept loaded while they are shown. */
export function useLevel(
  { kind, id: placeId }: PagePlace,
  parentId: string | null,
  first?: LevelPart,
): Level {
  const id = parentId ?? placeId;
  const level = usePageTrees().levels.get(id);
  // Only the first rendering counts: from then on the level is kept up to date here.
  const rendered = useRef(first);
  useEffect(
    () => showLevel({ kind, id: placeId }, id, rendered.current),
    [kind, placeId, id],
  );
  return (
    level ?? {
      items: first?.items ?? [],
      next: first?.next,
      busy: false,
      failed: false,
    }
  );
}

/** What there is to say below the pages of a level, and the way to more of them. */
export function LevelRest({
  id,
  level,
  parent,
}: {
  id: string;
  level: Level;
  parent: Pick<TreePage, "title"> | null;
}) {
  const { items, next, busy, failed } = level;
  const what = parent ? "Unterseiten" : "Seiten";
  return (
    <>
      {items.length === 0 && !failed && (
        <p role="status" className="text-muted px-3 py-2 text-sm">
          {next === undefined ? "Wird geladen…" : `Keine ${what}.`}
        </p>
      )}
      {failed && (
        <Notice tone="error">
          Die {what} ließen sich nicht laden. Prüfe die Verbindung und versuche
          es erneut.
        </Notice>
      )}
      {(failed || (items.length > 0 && next)) && (
        <Button
          look="quiet"
          aria-busy={busy}
          onClick={() => loadMore(id)}
          className="text-sm noscript:hidden"
        >
          {busy
            ? "Wird geladen…"
            : failed
              ? "Erneut laden"
              : `Weitere ${what} laden`}
          {parent && <span className="sr-only">{` (${parent.title})`}</span>}
        </Button>
      )}
    </>
  );
}
