import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/app/_ui/icons";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { inspectionPath } from "@/lib/auth/routes";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { getInspectedTask, listInspectedComments } from "@/lib/inspection";
import { ValueText } from "../../../../projekte/[projectId]/aufgaben/detail/value-text";
import { SafeMarkdown } from "../../../../projekte/[projectId]/aufgaben/markdown";
import {
  controlsOf,
  isEmpty,
  valuesOf,
} from "../../../../projekte/[projectId]/aufgaben/values";
import { CopyButton } from "../../copy";
import { requireInspection } from "../../inspection";
import { CommentList } from "../../lists";
import { commentPart, COMMENTS_PER_PART } from "../../parts";
import { Facts, NotShown, ObjectPage, Section } from "../../view";

export const metadata: Metadata = { title: "Aufgabe – Buketz" };

/** What stands elsewhere on the page. */
const APART = new Set(["title", "description"]);

export default async function InspectedTaskPage({
  params,
}: {
  params: Promise<{ id: string; inspectionId: string; taskId: string }>;
}) {
  const { id, inspectionId, taskId } = await params;
  const at = { workspaceId: id, inspectionId };
  const { actor, inspection } = await requireInspection(id, inspectionId);
  const found =
    inspection && (await getInspectedTask(actor, inspectionId, taskId));
  // One after the other: at the same time each would write an entry of its own.
  const comments =
    found &&
    (await listInspectedComments(actor, inspectionId, taskId, {
      descending: true,
      limit: COMMENTS_PER_PART,
      after: null,
    }));
  if (comments?.status !== "ok") {
    return <NotShown inspection={inspection} {...at} />;
  }
  const { task, people, fields } = found!;
  const catalogs = (await getWorkspaceCatalogs(actor, id))?.catalogs;
  const source = {
    task,
    statuses: catalogs?.statuses ?? [],
    types: catalogs?.["task-types"] ?? [],
    labels: catalogs?.labels ?? [],
    people,
    // Nothing can be chosen here.
    peopleAt: { placeIds: [] },
    fields,
  };
  const controls = controlsOf(source);
  const values = valuesOf(source, controls);
  const mentions = Object.fromEntries(people.map(({ id, name }) => [id, name]));
  const link = (kind: "task" | "file", id: string, name: string) => (
    <Link
      key={id}
      href={inspectionPath(at.workspaceId, inspectionId, { kind, id })}
      prefetch={false}
      className="min-h-target flex w-fit items-center gap-2 text-sm underline"
    >
      <Icon name={kind === "task" ? "taskDone" : "file"} />
      <span className="min-w-0 wrap-anywhere">{name}</span>
    </Link>
  );
  const related = (
    [
      ["Übergeordnete Aufgabe", task.parent ? [task.parent] : []],
      ["Unteraufgaben", task.subtasks],
      ["Wartet auf", task.blockedBy],
      ["Blockiert", task.blocks],
    ] as const
  ).filter(([, tasks]) => tasks.length > 0);

  return (
    <ObjectPage
      {...at}
      title={task.title}
      action={
        <CopyButton object={{ kind: "task", id: taskId, name: task.title }} />
      }
    >
      <Facts
        items={controls
          .filter((one) => !APART.has(one.name) && !isEmpty(one, values))
          .map((control) => [
            control.label,
            <ValueText
              key={control.name}
              control={control}
              values={values}
              statuses={source.statuses}
            />,
          ])}
      />
      <Section title="Beschreibung">
        {task.description ? (
          <SafeMarkdown mentions={mentions}>{task.description}</SafeMarkdown>
        ) : (
          <p className="text-muted text-sm">Keine Beschreibung.</p>
        )}
      </Section>
      {related.map(([title, tasks]) => (
        <Section key={title} title={title}>
          {tasks.map((one) => link("task", one.id, one.title))}
        </Section>
      ))}
      {task.attachments.length > 0 && (
        <Section title="Anhänge">
          {task.attachments.map(({ file, name }) => link("file", file, name))}
        </Section>
      )}
      <Section title="Kommentare">
        <CommentList
          of={{ kind: "task", id: taskId }}
          first={commentPart(comments, await getTimeZone(actor))}
          mentions={mentions}
        />
      </Section>
    </ObjectPage>
  );
}
