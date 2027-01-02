"use client";

import { useTranslations } from "next-intl";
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
  const t = useTranslations("frame.tree");
  const what = parent ? "subpages" : "pages";
  return (
    <>
      {items.length === 0 && !failed && (
        <p role="status" className="text-muted px-3 py-2 text-sm">
          {next === undefined ? t("loading") : t(`${what}.none`)}
        </p>
      )}
      {failed && <Notice tone="error">{t(`${what}.failed`)}</Notice>}
      {(failed || (items.length > 0 && next)) && (
        <Button
          look="quiet"
          aria-busy={busy}
          onClick={() => loadMore(id)}
          className="text-sm noscript:hidden"
        >
          {busy ? t("loading") : failed ? t("reload") : t(`${what}.more`)}
          {parent && <span className="sr-only">{` (${parent.title})`}</span>}
        </Button>
      )}
    </>
  );
}
