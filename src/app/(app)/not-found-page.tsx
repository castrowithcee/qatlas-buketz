"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { AppPage } from "@/app/_ui/app-page";
import { NotFoundText, notFoundTitle } from "@/app/_ui/not-found";
import {
  dropPageData,
  OfferedTexts,
  takeHandedOver,
  takeOwnTexts,
  UNAVAILABLE,
  type OwnText,
} from "@/app/_ui/own-text";
import { projectKey, taskKey, unsentBelow } from "@/app/_ui/use-save";
import { API_V1_PREFIX } from "@/lib/auth/routes";

const PLACE = /^\/workspaces\/[^/]+\/projekte\/([^/]+)(?:\/aufgaben\/([^/]+))?/;

/**
 * An address without a page. It is also what is left of a project or task that got lost while it was
 * open, once the page is loaded again, so it offers what was entered there.
 */
export function NotFoundPage({ accountId }: { accountId?: string }) {
  const pathname = usePathname();
  /** Null while nothing says that there was a page. */
  const [texts, setTexts] = useState<OwnText[] | null>(null);

  useEffect(() => {
    // A refresh leads here, too, without a load of its own.
    dropPageData();
    const offer = (own: OwnText[] | null) =>
      own && setTexts((all) => [...(all ?? []), ...own]);
    if (accountId) offer(takeHandedOver(accountId));
    const [, projectId, taskId] = PLACE.exec(pathname) ?? [];
    if (!accountId || !projectId) return;
    const project = projectKey(accountId, projectId);
    if (unsentBelow(project).length === 0) return;
    let left = false;
    // Whether only the task is gone: the inputs in the rest of the project stay then.
    void fetch(`${API_V1_PREFIX}projects/${projectId}?fields=id`)
      .then(({ status }) => {
        if (left) return;
        if (status === 404) offer(takeOwnTexts(project));
        else if (status === 200 && taskId) {
          offer(takeOwnTexts(taskKey(accountId, projectId, taskId)));
        }
      })
      // Without an answer everything stays for the next load.
      .catch(() => {});
    return () => {
      left = true;
    };
  }, [accountId, pathname]);

  return (
    <AppPage title={texts ? UNAVAILABLE : notFoundTitle}>
      {texts && <OfferedTexts texts={texts} />}
      <NotFoundText />
    </AppPage>
  );
}
