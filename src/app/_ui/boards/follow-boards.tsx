"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { followChanges } from "../follow-changes";

/**
 * Keeps the pictures of boards up to date on a page that follows only its own place: boards that lie
 * elsewhere change without it. `boards` are their ids, as one text so that it stays the same.
 */
export function FollowBoards({
  workspaceId,
  boards,
}: {
  workspaceId: string;
  boards: string;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!boards) return;
    const shown = new Set(boards.split(" "));
    // What may have passed unnoticed does not count: the page itself loads anew for that.
    let isDue = false;
    const following = followChanges({
      workspaceId,
      concerns({ type, id }) {
        const isShown = type === "board" && shown.has(id);
        isDue ||= isShown;
        return isShown;
      },
      refresh() {
        following.refreshed();
        if (!isDue) return;
        isDue = false;
        router.refresh();
      },
      onConnection: () => {},
    });
    return following.stop;
  }, [workspaceId, boards, router]);
  return null;
}
