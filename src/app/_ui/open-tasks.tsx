"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { followChanges, type Change } from "./follow-changes";

/** The tasks of the given view "Offen" of "Meine Aufgaben"; any grouping without repetition will do. */
export const OPEN_TASKS_QUERY =
  "assignee=me&statusCategory=open&groupBy=priority";

/** The category of a status is fixed, and a lost right to edit is a change of the tasks it releases. */
const changesOpenTasks = ({ type }: Change) =>
  type === "task" || type === "project";

/**
 * How many open tasks of the workspace are assigned to the account. It follows the change stream;
 * an account over its limit of streams still gets the number once.
 */
export function useOpenTaskCount(
  workspaceId: string | undefined,
  pathname: string,
): number {
  const [known, setKnown] = useState({ workspaceId, count: 0 });
  const signedOut = useRef(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    // A page that opens shows that the account is signed in again.
    if (signedOut.current) setRound((now) => now + 1);
    signedOut.current = false;
  }, [pathname]);

  useEffect(() => {
    if (!workspaceId) return;
    let asked = 0;
    async function load() {
      const turn = ++asked;
      const response = await fetch(
        `${API_V1_PREFIX}workspaces/${workspaceId}/task-counts?${OPEN_TASKS_QUERY}`,
      ).catch(() => null);
      const body: { data: { count: number }[] } | null = response?.ok
        ? await response.json().catch(() => null)
        : null;
      // An older answer must not replace a newer one.
      if (!body || turn !== asked) return;
      const count = body.data.reduce((sum, group) => sum + group.count, 0);
      setKnown({ workspaceId, count });
    }
    const following = followChanges({
      workspaceId,
      concerns: changesOpenTasks,
      refresh: () => void load().finally(() => following.refreshed()),
      onConnection(connection) {
        if (connection === "offline") void load();
        if (connection === "signed_out") signedOut.current = true;
        if (connection === "lost") setKnown({ workspaceId, count: 0 });
      },
    });
    return () => {
      asked = Infinity;
      following.stop();
    };
  }, [workspaceId, round]);

  return known.workspaceId === workspaceId ? known.count : 0;
}

/** The number at the entry, for the eye. */
export function OpenTasksBadge({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span
      aria-hidden="true"
      className="text-muted absolute top-0.5 left-1/2 ml-2.5 text-[0.625rem] leading-4 whitespace-nowrap tabular-nums md:static md:ml-auto md:text-xs"
    >
      {count}
    </span>
  );
}

/** The same for a screen reader, behind the name of the link. */
export function OpenTasksText({ count }: { count: number }) {
  const t = useTranslations("frame");
  return (
    count > 0 && <span className="sr-only">{t("openTasks", { count })}</span>
  );
}
