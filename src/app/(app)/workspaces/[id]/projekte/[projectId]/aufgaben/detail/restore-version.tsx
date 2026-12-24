"use client";

import { useActionState, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { RestoreDisclosure } from "@/app/_ui/restore-disclosure";
import type { CommentTarget } from "../comment-actions";
import { restoreTaskVersionAction } from "../version-actions";

/** Asks before it gives the task the title and description of a version again. */
export function RestoreVersion({
  target,
  label,
  version,
}: {
  target: CommentTarget;
  /** Which of the two compared versions it is. */
  label: string;
  version: {
    number: number;
    name: string;
    /** Of the task as it was when this was opened. */
    taskVersion: number;
  };
}) {
  const [answer, action, busy] = useActionState(restoreTaskVersionAction, null);
  // A refresh in the background must not move the base under what was seen, nor the version itself.
  const [seen] = useState(version);
  return (
    <div className="flex flex-col gap-2">
      {answer && <Notice tone={answer.tone}>{answer.text}</Notice>}
      <RestoreDisclosure label={label}>
        <form
          action={action}
          data-restore={seen.number}
          aria-busy={busy}
          className="flex flex-col items-start gap-2 pb-3 text-sm"
        >
          <input type="hidden" name="workspaceId" value={target.workspaceId} />
          <input type="hidden" name="projectId" value={target.projectId} />
          <input type="hidden" name="taskId" value={target.taskId} />
          <input type="hidden" name="number" value={seen.number} />
          <input
            type="hidden"
            name="taskVersion"
            value={answer?.taskVersion ?? seen.taskVersion}
          />
          <p>
            Die Aufgabe bekommt wieder Titel und Beschreibung dieser Fassung:{" "}
            {seen.name}. Status und Felder bleiben. Der jetzige Stand bleibt als
            Fassung erhalten.
          </p>
          <Button type="submit" look="primary" disabled={busy}>
            {busy ? "Wird wiederhergestellt…" : "Fassung wiederherstellen"}
          </Button>
        </form>
      </RestoreDisclosure>
    </div>
  );
}
