import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { projectPath } from "@/lib/auth/routes";
import type { Claim, DependentTask } from "@/lib/tasks";
import { Shell } from "../../../../../../_ui/form";
import { loadTaskForm } from "../data";
import { SafeMarkdown } from "../markdown";
import { TaskForm } from "../task-form";
import { timeZones } from "../time-zones";
import { DEFAULT_TIME_ZONE, displayValue } from "../values";

export const metadata: Metadata = { title: "Aufgabe – Buketz" };

const claimEnd = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});
/** The agent first, so that its work does not read as that of the account. */
function claimText({ claimant, expiresAt }: Claim): string {
  const account = claimant.account?.name ?? "gelöschtes Konto";
  const name =
    claimant.type === "agent"
      ? `Agent ${claimant.tokenName} (Konto ${account})`
      : account;
  return `Übernommen von ${name} bis ${claimEnd.format(new Date(expiresAt))}`;
}

export default async function TaskPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string; taskId: string }>;
}) {
  const { id, projectId, taskId } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  const data = actor && (await loadTaskForm(actor, id, projectId, taskId));
  if (!data?.task) notFound();
  const { task, canEdit, controls, values } = data;
  // Editors see the rest in the form.
  const listed = controls.filter(
    ({ name, archived }) =>
      name !== "title" && name !== "description" && (!canEdit || archived),
  );

  return (
    <Shell title={task.title}>
      {task.description !== "" && (
        <SafeMarkdown>{task.description}</SafeMarkdown>
      )}
      {task.claim && (
        <p className="text-sm font-medium break-words">
          {claimText(task.claim)}
        </p>
      )}
      {task.blocked && <p className="text-sm font-medium">Blockiert</p>}
      <Dependencies
        title="Wartet auf"
        tasks={task.blockedBy}
        hidden={task.hiddenDependencies.blockedBy}
      />
      <Dependencies
        title="Blockiert"
        tasks={task.blocks}
        hidden={task.hiddenDependencies.blocks}
      />
      {listed.length > 0 && (
        <dl className="flex flex-col gap-2 text-sm">
          {listed.map((control) => (
            <div key={control.name}>
              <dt className="text-muted break-words">{control.label}</dt>
              <dd className="break-words whitespace-pre-wrap">
                {displayValue(control, values) ?? "Leer"}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {canEdit && (
        <section className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">Bearbeiten</h2>
          <TaskForm
            workspaceId={id}
            projectId={projectId}
            taskId={task.id}
            version={task.version}
            controls={controls}
            values={values}
            timeZones={timeZones()}
          />
        </section>
      )}
      <Link
        href={projectPath(id, projectId)}
        className="border-line self-start rounded-md border px-4 py-2.5"
      >
        {data.project.name}
      </Link>
    </Shell>
  );
}

function Dependencies({
  title,
  tasks,
  hidden,
}: {
  title: string;
  tasks: DependentTask[];
  hidden: number;
}) {
  if (tasks.length === 0 && hidden === 0) return null;
  return (
    <section className="flex flex-col gap-1 text-sm">
      <h2 className="text-muted">{title}</h2>
      <ul className="list-disc pl-5">
        {tasks.map((task) => (
          <li key={task.id} className="break-words">
            {task.title}
            {task.statusCategory === "open" ? "" : " (abgeschlossen)"}
          </li>
        ))}
        {hidden > 0 && (
          <li>
            {hidden === 1
              ? "1 Aufgabe ohne Zugriff"
              : `${hidden} Aufgaben ohne Zugriff`}
          </li>
        )}
      </ul>
    </section>
  );
}
