"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { followPlaces } from "./follow-changes";

/**
 * Keeps what the frame lists up to date, and with it a page about places that follows nothing
 * itself. While `isPaused` it waits: the pages of settings have forms that a refresh could base on
 * something newer than what was entered.
 */
export function usePlaceChanges(
  workspaceId: string | undefined,
  pathname: string,
  isPaused: boolean,
) {
  const router = useRouter();
  const [changes, setChanges] = useState(0);
  const shown = useRef(0);
  const address = useRef(pathname);
  useEffect(() => {
    address.current = pathname;
  }, [pathname]);
  useEffect(() => {
    if (!workspaceId) return;
    return followPlaces(
      workspaceId,
      // What the open page is about is up to the page: it may still hold text to rescue.
      ({ id, kind }) =>
        kind !== "access_lost" || !address.current.split("/").includes(id),
      () => setChanges((count) => count + 1),
    );
  }, [workspaceId]);
  useEffect(() => {
    if (isPaused || shown.current === changes) return;
    shown.current = changes;
    router.refresh();
  }, [changes, isPaused, router]);
}
