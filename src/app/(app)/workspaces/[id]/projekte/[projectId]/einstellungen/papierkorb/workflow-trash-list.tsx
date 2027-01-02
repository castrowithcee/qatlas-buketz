"use client";

import { useActionState, type ComponentProps } from "react";
import { olderWorkflowTrashAction, restoreWorkflowAction } from "./actions";
import type { TrashPage } from "./trash-data";
import { TrashList } from "./trash-list";

export function WorkflowTrashList({
  projectId,
  first,
  words,
}: {
  projectId: string;
  first: TrashPage;
  words: ComponentProps<typeof TrashList>["words"];
}) {
  const [answer, restore, busy] = useActionState(restoreWorkflowAction, null);
  return (
    <TrashList
      first={first}
      older={(after) => olderWorkflowTrashAction(projectId, after)}
      answer={answer}
      restore={restore}
      busy={busy}
      words={words}
      fields={(id) => (
        <>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="workflowId" value={id} />
        </>
      )}
    />
  );
}
