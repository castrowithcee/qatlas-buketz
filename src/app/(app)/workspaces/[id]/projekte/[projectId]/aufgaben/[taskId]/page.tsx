import type { Metadata } from "next";
import Link from "next/link";
import { projectPath } from "@/lib/auth/routes";
import { buttonClass } from "@/app/_ui/button";
import { openTask } from "../detail/open-task";
import { TaskDetail } from "../detail/task-detail";

export const metadata: Metadata = { title: "Aufgabe – Buketz" };

/** A task as a whole page: opened directly or reloaded. */
export default async function TaskPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string; taskId: string }>;
}) {
  const task = await openTask(await params);
  return (
    <>
      <Link
        href={projectPath(task.workspaceId, task.projectId)}
        className={`${buttonClass()} self-start`}
      >
        Schließen
      </Link>
      <TaskDetail {...task} />
    </>
  );
}
