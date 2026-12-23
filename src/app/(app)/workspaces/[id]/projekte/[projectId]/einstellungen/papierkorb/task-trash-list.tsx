"use client";

import Link from "next/link";
import { useActionState, useEffect } from "react";
import { Actor } from "@/app/_ui/actor";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { taskPath } from "@/lib/auth/routes";
import { OlderButton } from "@/app/_ui/older-button";
import { useOlder } from "@/app/_ui/use-older";
import { olderTrashAction, restoreTaskAction } from "./actions";
import { forgetDeletion } from "./last-deletion";
import type { TrashPage } from "./trash-data";

export function TaskTrashList({
  workspaceId,
  projectId,
  first,
}: {
  workspaceId: string;
  projectId: string;
  first: TrashPage;
}) {
  const [answer, restore, busy] = useActionState(restoreTaskAction, null);
  const list = useOlder(first, (after) => olderTrashAction(projectId, after));
  const items = list.items.filter(({ id }) => !answer?.gone.includes(id));

  useEffect(() => {
    if (answer?.status === "restored") {
      forgetDeletion(projectId, answer.taskId);
    }
  }, [answer, projectId]);

  return (
    <>
      {answer?.status === "refused" && (
        <Notice tone="error">{answer.message}</Notice>
      )}
      {answer?.status === "restored" && (
        <Notice>
          „{answer.title}“ ist wiederhergestellt.{" "}
          <Link
            href={taskPath(workspaceId, projectId, answer.taskId)}
            className="underline"
          >
            Aufgabe öffnen
          </Link>
        </Notice>
      )}
      {items.length === 0 && !list.more ? (
        <p className="text-muted text-sm">Keine gelöschten Aufgaben.</p>
      ) : (
        <ul
          aria-label="Gelöschte Aufgaben"
          className="divide-line border-line rounded-box divide-y border"
        >
          {items.map((task) => {
            const root = list.items.find(({ id }) => id === task.deletedWith);
            return (
              <li key={task.id} className="flex flex-col gap-2 p-3 text-sm">
                <span className="font-semibold wrap-anywhere">
                  {task.title}
                </span>
                {task.deletedWith && (
                  <span className="wrap-anywhere">
                    Zusammen mit{" "}
                    {root ? `„${root.title}“` : "einer übergeordneten Aufgabe"}{" "}
                    gelöscht
                  </span>
                )}
                <span className="text-muted">
                  {task.deletedBy ? (
                    <Actor
                      actor={task.deletedBy}
                      prefix="Gelöscht von "
                      suffix={` am ${task.deletedAt}`}
                    />
                  ) : (
                    `Gelöscht am ${task.deletedAt}`
                  )}
                </span>
                <span className="text-muted">
                  {task.until
                    ? `Wiederherstellbar bis ${task.until}`
                    : "Unbegrenzt wiederherstellbar"}
                </span>
                <form
                  action={restore}
                  data-control={`restore-${task.id}`}
                  className="self-start"
                >
                  <input type="hidden" name="projectId" value={projectId} />
                  <input type="hidden" name="taskId" value={task.id} />
                  <input type="hidden" name="version" value={task.version} />
                  <SubmitButton busy={busy}>
                    Wiederherstellen
                    <span className="sr-only">: {task.title}</span>
                  </SubmitButton>
                </form>
              </li>
            );
          })}
        </ul>
      )}
      <OlderButton list={list}>Ältere gelöschte Aufgaben laden</OlderButton>
    </>
  );
}
