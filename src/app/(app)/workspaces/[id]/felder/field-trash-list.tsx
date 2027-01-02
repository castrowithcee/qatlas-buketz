"use client";

import { useActionState } from "react";
import type { TrashPage } from "../projekte/[projectId]/einstellungen/papierkorb/trash-data";
import { TrashList } from "../projekte/[projectId]/einstellungen/papierkorb/trash-list";
import {
  olderFieldTrashAction,
  restoreFieldTrashAction,
} from "./delete-actions";

/** Deleted fields and options. Shows nothing while there is nothing to tell. */
export function FieldTrashList({
  heading,
  workspaceId,
  projectId,
  first,
}: {
  heading: string;
  workspaceId: string;
  /** Null: everything of the workspace. */
  projectId: string | null;
  first: TrashPage;
}) {
  const [answer, restore, busy] = useActionState(restoreFieldTrashAction, null);
  if (first.items.length === 0 && !first.next && !answer) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">{heading}</h3>
      <TrashList
        first={first}
        older={(after) => olderFieldTrashAction(workspaceId, projectId, after)}
        answer={answer}
        restore={restore}
        busy={busy}
        words={{
          list: heading,
          none: "Keine gelöschten Felder.",
          older: "Ältere gelöschte Felder laden",
        }}
        fields={(id) => (
          <>
            <input type="hidden" name="workspaceId" value={workspaceId} />
            <input type="hidden" name="key" value={id} />
          </>
        )}
      />
    </section>
  );
}
