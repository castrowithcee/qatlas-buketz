"use client";

import { useActionState, useEffect } from "react";
import { reloadPlace } from "@/app/_ui/page-tree-store";
import { pagePath } from "@/lib/auth/routes";
import { olderPageTrashAction, restorePageAction } from "./actions";
import type { TrashPage } from "./trash-data";
import { TrashList } from "./trash-list";

export function PageTrashList({
  workspaceId,
  projectId,
  first,
}: {
  workspaceId: string;
  projectId: string;
  first: TrashPage;
}) {
  const [answer, restore, busy] = useActionState(restorePageAction, null);
  useEffect(() => {
    if (answer?.status === "restored") reloadPlace(projectId);
  }, [answer, projectId]);
  return (
    <TrashList
      first={first}
      older={(after) => olderPageTrashAction(projectId, after)}
      answer={answer}
      restore={restore}
      busy={busy}
      words={{
        list: "Gelöschte Seiten",
        none: "Keine gelöschten Seiten.",
        older: "Ältere gelöschte Seiten laden",
        open: "Seite öffnen",
        above: "einer übergeordneten Seite",
      }}
      hrefOf={(id) =>
        pagePath(workspaceId, { kind: "project", id: projectId }, id)
      }
      fields={(id) => (
        <>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="pageId" value={id} />
        </>
      )}
    />
  );
}
