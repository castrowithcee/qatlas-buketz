"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { AppPage } from "@/app/_ui/app-page";
import { useOverviewInstead } from "@/app/_ui/area-return";
import { toShown } from "@/app/_ui/chat/message-text";
import { chatOf } from "@/app/_ui/chat/workspace-chat";
import { followPlaces } from "@/app/_ui/follow-changes";
import { NotFoundText, notFoundTitle } from "@/app/_ui/not-found";
import { hasKeptTexts, takeKeptTexts } from "@/app/_ui/open-pages";
import {
  dropPageData,
  OfferedTexts,
  strayedFrom,
  takeHandedOver,
  takeOwnTexts,
  UNAVAILABLE,
  type OwnText,
} from "@/app/_ui/own-text";
import { wasPageAt } from "@/app/_ui/page-tree-store";
import { projectKey, taskKey, unsentBelow } from "@/app/_ui/use-save";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { collabTaskName } from "@/lib/pages/collab-protocol";

const PLACE =
  /^\/workspaces\/[^/]+\/(projekte|bases)\/([^/]+)(?:\/aufgaben\/([^/]+))?/;
const CHANNEL = /^\/workspaces\/([^/]+)\/chat\/([^/]+)/;
const WORKSPACE = /^\/workspaces\/([^/]+)\/./;

function hasInputs(accountId: string, pathname: string): boolean {
  const placeId = PLACE.exec(pathname)?.[2];
  return !!placeId && unsentBelow(projectKey(accountId, placeId)).length > 0;
}

/**
 * An address without a page. It is also what is left of a project, base, task or channel that got lost while it was
 * open, once the page is loaded again, so it offers what was entered there.
 */
export function NotFoundPage({ accountId }: { accountId?: string }) {
  const pathname = usePathname();
  /** Null while nothing says that there was a page. */
  const [texts, setTexts] = useState<OwnText[] | null>(null);

  // Only what this tab showed itself: the server tells nobody else that there was a page.
  const [wasPage] = useState(() => wasPageAt(pathname));

  const isLeaving = useOverviewInstead(
    !!accountId && hasInputs(accountId, pathname),
  );

  useEffect(() => {
    if (isLeaving) return;
    const awaited = accountId && strayedFrom(accountId);
    if (awaited) return window.location.replace(awaited);
    // A refresh leads here, too, without a load of its own.
    dropPageData();
    const offer = (own: OwnText[] | null) =>
      own && setTexts((all) => [...(all ?? []), ...own]);
    if (accountId) offer(takeHandedOver(accountId));
    const [, chatIn, channelId] = CHANNEL.exec(pathname) ?? [];
    if (accountId && chatIn && channelId) {
      const written = chatOf(chatIn, accountId).takeTexts(channelId);
      if (written.length > 0) {
        offer(
          written.map(({ label, text }) => ({
            label,
            text: toShown(text).text,
          })),
        );
      }
    }
    const [, area, placeId, taskId] = PLACE.exec(pathname) ?? [];
    if (!accountId || !placeId) return;
    const place = projectKey(accountId, placeId);
    const description = taskId ? collabTaskName(taskId) : null;
    let left = false;
    async function find(accountId: string) {
      const isKept =
        description !== null && (await hasKeptTexts(accountId, description));
      if (left || (!isKept && unsentBelow(place).length === 0)) return;
      // Whether only the task is gone: the inputs in the rest of the place stay then.
      const { status } = await fetch(
        `${API_V1_PREFIX}${area === "bases" ? "bases" : "projects"}/${placeId}?fields=id`,
      );
      if (left) return;
      if (status === 404) offer(takeOwnTexts(place));
      else if (status === 200 && taskId) {
        offer(takeOwnTexts(taskKey(accountId, placeId!, taskId)));
      } else return;
      if (!isKept) return;
      const kept = await takeKeptTexts(accountId, description);
      offer(kept.map((text) => ({ label: "Beschreibung", text })));
    }
    // Without an answer everything stays for the next load.
    find(accountId).catch(() => {});
    return () => {
      left = true;
    };
  }, [accountId, pathname, isLeaving]);

  // Next.js keeps this page at its address, so only a load brings back a place that was restored.
  // Texts are only here, so they stay.
  const workspaceId = WORKSPACE.exec(pathname)?.[1];
  const canReload = texts?.length === 0;
  useEffect(() => {
    if (!workspaceId || !canReload) return;
    return followPlaces(
      workspaceId,
      ({ id, kind }) =>
        kind === "access_gained" && pathname.split("/").includes(id),
      () => window.location.reload(),
    );
  }, [workspaceId, pathname, canReload]);

  if (isLeaving) return null;
  return (
    <AppPage title={texts || wasPage ? UNAVAILABLE : notFoundTitle}>
      {texts && <OfferedTexts texts={texts} />}
      {wasPage && (
        <p role="status">
          Diese Seite wurde gelöscht oder verschoben, oder du hast keinen
          Zugriff mehr auf sie.
        </p>
      )}
      <NotFoundText />
    </AppPage>
  );
}
