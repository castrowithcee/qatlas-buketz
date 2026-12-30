import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { loadTaskForm } from "../data";
import { TaskForm } from "../task-form";
import { timeZones } from "../time-zones";

export const metadata: Metadata = { title: "Neue Aufgabe – Qatlas One" };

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
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-semibold">Neue Aufgabe</h2>
      <TaskForm
        workspaceId={id}
        projectId={projectId}
        controls={data.controls}
        values={data.values}
        timeZones={timeZones()}
      />
    </section>
  );
}
