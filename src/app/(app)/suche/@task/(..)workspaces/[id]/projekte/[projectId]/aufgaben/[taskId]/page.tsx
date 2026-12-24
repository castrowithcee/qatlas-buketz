import type { Metadata } from "next";
import {
  previewRestoreAction,
  restoreAction,
  restoreTargetsAction,
} from "@/app/(app)/papierkorb/actions";
import { moreHitsAction } from "@/app/(app)/suche/actions";
import { LostTask } from "@/app/(app)/workspaces/[id]/aufgaben/live-tasks";
import { OpenTask } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/open-task";
import { isTaskId } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/task-id";
import {
  readProject,
  sessionActor,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/project";
import { pageAction } from "@/app/_ui/page-actions";
import { requireSession } from "@/lib/auth/page";

export const metadata: Metadata = { title: "Aufgabe – Buketz" };

// The actions of the page behind. Without them in this page Next.js hands a call on to that page,
// and its answer empties the hits while the task lies beside them.
void [
  moreHitsAction,
  restoreAction,
  previewRestoreAction,
  restoreTargetsAction,
  // Of the sidebar.
  pageAction,
];

/** A task opened from the search, shown beside the hits. */
export default async function FoundTaskInPane({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string; taskId: string }>;
  searchParams: Promise<{ kommentar?: string | string[] }>;
}) {
  const address = await params;
  const { id, projectId, taskId } = address;
  // Such as aufgaben/neu: LiveTasks loads it as a whole page.
  if (!isTaskId(taskId)) return null;
  await requireSession();
  const actor = await sessionActor();
  const project = actor && (await readProject(actor, projectId));
  // Not 404, which would take the whole page away.
  if (project?.workspaceId !== id) return <LostTask projectId={projectId} />;
  const { kommentar } = await searchParams;
  const focus =
    typeof kommentar === "string" && isTaskId(kommentar)
      ? { commentId: kommentar, notificationId: null }
      : undefined;
  return <OpenTask {...address} focus={focus} />;
}
