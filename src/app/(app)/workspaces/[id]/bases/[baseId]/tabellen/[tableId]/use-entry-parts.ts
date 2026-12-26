import { useCallback, useEffect, useRef, useState } from "react";
import type { CommentPageItems } from "@/app/_ui/comments/comment-list";
import { followChanges, type Change } from "@/app/_ui/follow-changes";
import { baseTablePath, COMMENT_PARAM } from "@/lib/auth/routes";
import type { BaseEntryFiles } from "@/lib/bases/entry";
import { useSource } from "./source";

/** What hangs on an entry without being part of it, as the route below its table answers. */
export type EntryParts = {
  /** Those attached to the entry itself. */
  files: BaseEntryFiles;
  comments: CommentPageItems;
};

/**
 * The files and comments of the open entry, kept up to date while it is open. Use it in a component that
 * belongs to this one entry, so that nothing of another one is ever shown in its place.
 */
export function useEntryParts(
  entryId: string,
  {
    isDeleted,
    until,
  }: {
    /** What is there stays as it is. */
    isDeleted: boolean;
    /** A comment that the first page has to reach back to. */
    until: string | null;
  },
) {
  const { place, reload: reloadEntry } = useSource();
  const latest = useRef(reloadEntry);
  useEffect(() => {
    latest.current = reloadEntry;
  });
  const { workspaceId, baseId, tableId } = place;
  const [parts, setParts] = useState<EntryParts | null>(null);
  const [hasFailed, setFailed] = useState(false);
  const running = useRef<AbortController>(null);
  const isGone = useRef(false);

  const reload = useCallback(async () => {
    // Such as after an upload that ends behind another entry.
    if (isGone.current) return;
    running.current?.abort();
    const control = new AbortController();
    running.current = control;
    const { signal } = control;
    const query = until ? `?${COMMENT_PARAM}=${encodeURIComponent(until)}` : "";
    try {
      const response = await fetch(
        `${baseTablePath(workspaceId, baseId, tableId)}/eintraege/${entryId}${query}`,
        { signal },
      );
      // The list knows what has become of the entry.
      if (response.status === 404 && !signal.aborted) return latest.current();
      // Signed out, the proxy leads to the sign-in page.
      if (!response.ok || response.redirected) {
        throw new Error(`Entry answered ${response.status}`);
      }
      const next = (await response.json()) as EntryParts;
      if (signal.aborted) return;
      setParts(next);
      setFailed(false);
    } catch {
      if (!signal.aborted) setFailed(true);
    }
  }, [workspaceId, baseId, tableId, entryId, until]);

  const files = useRef<BaseEntryFiles | null>(null);
  useEffect(() => {
    files.current = parts?.files ?? null;
  }, [parts]);
  useEffect(() => {
    isGone.current = false;
    if (isDeleted) return;
    // Nothing is set before the answer is there.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
    const following = followChanges({
      workspaceId,
      concerns: (change) => concerns(change, baseId, entryId, files.current),
      refresh: () => void reload().finally(() => following.refreshed()),
      // The page says it.
      onConnection: () => {},
    });
    return () => {
      following.stop();
      running.current?.abort();
      isGone.current = true;
    };
  }, [workspaceId, baseId, entryId, isDeleted, reload]);

  return { parts, hasFailed, reload };
}

function concerns(
  { type, id, kind, baseId: changedIn }: Change,
  baseId: string,
  entryId: string,
  files: BaseEntryFiles | null,
): boolean {
  // Files of another place come or go with the access to that.
  if (kind.startsWith("access_")) return true;
  // Told at the place of the file, whichever that is. One that is not shown may be by now.
  if (type === "file") {
    return (
      files !== null &&
      (files.hidden + files.unavailable > 0 ||
        files.files.some((file) => file.id === id))
    );
  }
  if (changedIn !== baseId || type === "base_entry") return false;
  return type !== "base_entry_files" || id === entryId;
}
