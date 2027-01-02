"use client";

import { useEffect, useState } from "react";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { joinStream, QUIET_MS } from "./follow-changes";

/**
 * All rows of one list of the API, read only while the sidebar shows it and again when something of
 * the type or an access has changed. Null until the first answer.
 */
export function useAreaRows<Row>(
  workspaceId: string,
  /** Below the workspace, with its query. */
  list: string,
  type: string,
) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  /** A new number reads again. */
  const [wanted, setWanted] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      const all: Row[] = [];
      let cursor: string | null = null;
      // More than one request only beyond a hundred rows, which the filter has to know, too.
      do {
        const after: string = cursor
          ? `&cursor=${encodeURIComponent(cursor)}`
          : "";
        const response = await fetch(
          `${API_V1_PREFIX}workspaces/${workspaceId}/${list}&limit=100${after}`,
          { signal: abort.signal },
        );
        if (!response.ok) throw new Error(String(response.status));
        const page: { data: Row[]; nextCursor: string | null } =
          await response.json();
        all.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
      setRows(all);
      setFailed(false);
    }
    load().catch(() => {
      if (!abort.signal.aborted) setFailed(true);
    });
    return () => abort.abort();
  }, [workspaceId, list, wanted]);

  useEffect(() => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    // On joining a running stream it says at once that something may be missed.
    let isJoined = false;
    const again = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => setWanted((now) => now + 1), QUIET_MS);
    };
    const leave = joinStream(workspaceId, {
      changed(change) {
        if (change.type === type || change.kind.startsWith("access_")) again();
      },
      missed() {
        if (isJoined) again();
      },
      connection: () => {},
    });
    isJoined = true;
    return () => {
      clearTimeout(quiet);
      leave();
    };
  }, [workspaceId, type]);

  return { rows, failed, reload: () => setWanted((now) => now + 1) };
}
