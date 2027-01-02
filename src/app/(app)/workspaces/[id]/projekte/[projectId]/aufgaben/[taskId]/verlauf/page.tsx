import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HistoryView, viewOf } from "@/app/_ui/history/history-view";
import {
  filterOf,
  numberOf,
  sidesOf,
  type HistoryKind,
  type Query,
} from "@/app/_ui/history/items";
import { historyPath, taskPath } from "@/lib/auth/routes";
import { requireProject } from "../../../project";
import { taskWithHistory } from "../../detail/history-access";
import { taskHistory } from "../../detail/history-data";
import { RestoreVersion } from "../../detail/restore-version";
import { TaskComparison } from "../../detail/task-comparison";
import {
  currentText,
  previousVersion,
  versionOption,
  versionOptions,
  versionText,
  type TaskText,
} from "../../detail/version-data";
import { olderHistoryAction } from "../../history-actions";
import { olderVersionsOfTaskAction } from "../../version-actions";

export const metadata: Metadata = { title: "Verlauf – Qatlas One" };

const KINDS: readonly HistoryKind[] = ["content", "details", "comments"];

/** A number from the address. Without one it is undefined, and anything else is not there. */
function asked(value: string | string[] | undefined): number | undefined {
  return value === undefined ? undefined : (numberOf(value) ?? notFound());
}

export default async function TaskHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string; taskId: string }>;
  searchParams: Promise<Query>;
}) {
  const { id: workspaceId, projectId, taskId } = await params;
  const query = await searchParams;
  const { actor, project } = await requireProject(workspaceId, projectId);
  const found = await taskWithHistory(actor, workspaceId, projectId, taskId);
  if (!found) notFound();
  const { task, canEdit } = found;
  const filter = filterOf(query, KINDS);
  const [first, options, now] = await Promise.all([
    taskHistory(actor, task.id, filter, null, !project.hidesShortIds),
    versionOptions(actor, task.id, null),
    currentText(actor, task.id),
  ]);
  if (!first || !options || !now) notFound();

  const wanted = { from: asked(query.von), to: asked(query.bis) };
  const sides = await sidesOf(wanted, now.number, (before) =>
    previousVersion(actor, task.id, before),
  );
  const textOf = async (number: number | null) =>
    (number === now.number
      ? now
      : await versionText(actor, task.id, number!)) ?? notFound();
  const to = await textOf(sides.to);
  const from = sides.from === undefined ? null : await textOf(sides.from);
  const view = viewOf(query, sides);

  const target = { workspaceId, projectId, taskId: task.id };
  const restore = ({ number, name }: TaskText, label: string) => (
    <RestoreVersion
      // Another choice begins anew, but not what the same address shows after a change.
      key={`${label}-${wanted.from}-${wanted.to}`}
      target={target}
      label={label}
      version={{ number: number!, name, taskVersion: task.version }}
    />
  );
  const href = taskPath(workspaceId, projectId, task.id);
  return (
    <div
      data-flush
      // As high as the window below the head of the project.
      className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_1fr] md:min-h-[calc(100dvh-var(--top-bar)-8rem)]"
    >
      <HistoryView
        object={{
          href,
          name: task.title,
          shortId: task.shortId,
          icon: "tasks",
        }}
        path={historyPath(href)}
        query={query}
        kinds={KINDS}
        list={{
          first,
          load: olderHistoryAction.bind(null, target, filter),
          isTitle: false,
        }}
        compare={{
          sides,
          first: options,
          chosen: [from, to].flatMap((it) =>
            it && it.number !== null ? [versionOption(it)] : [],
          ),
          hasUnsaved: now.number === null,
          load: olderVersionsOfTaskAction.bind(null, target),
          view,
          children: (
            <>
              <TaskComparison from={from} to={to} view={view} />
              {canEdit && (
                <>
                  {from &&
                    from.number !== now.number &&
                    restore(from, "Ältere Fassung")}
                  {to.number !== now.number &&
                    to.number !== from?.number &&
                    restore(to, "Neuere Fassung")}
                </>
              )}
            </>
          ),
        }}
      />
    </div>
  );
}
