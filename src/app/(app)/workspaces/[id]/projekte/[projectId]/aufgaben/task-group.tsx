import Link from "next/link";
import { buttonClass } from "@/app/_ui/button";
import type { ListGroup } from "./list-data";
import { QuickAdd } from "./quick-add";
import { TaskRow } from "./task-row";
import type { QuickAddOptions } from "./values";
import type { ViewSource } from "./view-options";

/** One group of the list: its heading, its tasks and what can be done with the group. */
export function TaskGroup({
  workspaceId,
  projectId,
  group,
  source,
  quickAdd,
  heading,
  section,
  moreHref,
}: {
  workspaceId: string;
  projectId: string;
  group: ListGroup;
  source: ViewSource;
  quickAdd: QuickAddOptions | null;
  heading: boolean;
  /** The section the group stands for, null for none; undefined when it is no section. */
  section?: string | null;
  moreHref: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      {heading && (
        <h3 className="font-semibold break-words">
          {`${group.name} (${group.count})`}
        </h3>
      )}
      {group.tasks.length > 0 && (
        <ul className="divide-line border-line rounded-box divide-y border">
          {group.tasks.map((task) => (
            <TaskRow
              key={task.id}
              workspaceId={workspaceId}
              projectId={projectId}
              task={task}
              source={source}
              canEdit={quickAdd !== null}
            />
          ))}
        </ul>
      )}
      {group.more && (
        <Link
          href={moreHref}
          scroll={false}
          aria-label={`Weitere Aufgaben laden: ${group.name}`}
          className={`${buttonClass()} self-start`}
        >
          Weitere laden
        </Link>
      )}
      {quickAdd && section !== undefined && (
        <details>
          <summary
            aria-label={`Aufgabe hinzufügen: ${group.name}`}
            className="min-h-target flex cursor-pointer items-center text-sm underline"
          >
            Aufgabe hinzufügen
          </summary>
          <QuickAdd
            workspaceId={workspaceId}
            projectId={projectId}
            options={quickAdd}
            section={section}
          />
        </details>
      )}
    </div>
  );
}
