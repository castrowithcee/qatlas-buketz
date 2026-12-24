"use client";

import { useActionState } from "react";
import { boardPath } from "@/lib/auth/routes";
import { olderBoardTrashAction, restoreBoardFromListAction } from "./actions";
import type { TrashPage } from "./trash-data";
import { TrashList } from "./trash-list";

export function BoardTrashList({
  workspaceId,
  projectId,
  first,
}: {
  workspaceId: string;
  projectId: string;
  first: TrashPage;
}) {
  const [answer, restore, busy] = useActionState(
    restoreBoardFromListAction,
    null,
  );
  return (
    <TrashList
      first={first}
      older={(after) => olderBoardTrashAction(projectId, after)}
      answer={answer}
      restore={restore}
      busy={busy}
      words={{
        list: "Gelöschte Boards",
        none: "Keine gelöschten Boards.",
        older: "Ältere gelöschte Boards laden",
        open: "Board öffnen",
      }}
      hrefOf={(id) =>
        boardPath(workspaceId, { kind: "project", id: projectId }, id)
      }
      fields={(id) => (
        <>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="boardId" value={id} />
        </>
      )}
    />
  );
}
