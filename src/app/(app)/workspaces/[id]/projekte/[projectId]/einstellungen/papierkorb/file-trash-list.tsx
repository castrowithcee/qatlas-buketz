"use client";

import { useActionState } from "react";
import { olderFileTrashAction, restoreFileAction } from "./actions";
import type { TrashPage } from "./trash-data";
import { TrashList } from "./trash-list";

export function FileTrashList({
  projectId,
  first,
}: {
  projectId: string;
  first: TrashPage;
}) {
  const [answer, restore, busy] = useActionState(restoreFileAction, null);
  return (
    <TrashList
      first={first}
      older={(after) => olderFileTrashAction(projectId, after)}
      answer={answer}
      restore={restore}
      busy={busy}
      words={{
        list: "Gelöschte Dateien",
        none: "Keine gelöschten Dateien.",
        older: "Ältere gelöschte Dateien laden",
      }}
      fields={(id) => <input type="hidden" name="fileId" value={id} />}
    />
  );
}
