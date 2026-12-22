import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { projectPath } from "@/lib/auth/routes";
import { buttonClass } from "../../../../../../_ui/button";
import { Shell } from "../../../../../../_ui/form";
import { loadTaskForm } from "../data";
import { TaskForm } from "../task-form";
import { timeZones } from "../time-zones";

export const metadata: Metadata = { title: "Neue Aufgabe – Buketz" };

export default async function NewTaskPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  const data = actor && (await loadTaskForm(actor, id, projectId, null));
  if (!data || !data.canEdit) notFound();
  return (
    <Shell title="Neue Aufgabe">
      <TaskForm
        workspaceId={id}
        projectId={projectId}
        controls={data.controls}
        values={data.values}
        timeZones={timeZones()}
      />
      <Link
        href={projectPath(id, projectId)}
        className={`${buttonClass()} self-start`}
      >
        {data.project.name}
      </Link>
    </Shell>
  );
}
