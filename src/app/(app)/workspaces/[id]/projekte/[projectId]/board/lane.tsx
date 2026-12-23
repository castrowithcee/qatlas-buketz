import Link from "next/link";
import { buttonClass } from "@/app/_ui/button";
import { Status, statusMark } from "@/app/_ui/status";
import type { ListGroup } from "../aufgaben/list-data";
import { moveChoices } from "../aufgaben/move-target";
import type { ViewOptions, ViewSource } from "../aufgaben/view-options";
import { AddTask } from "./add-task";
import { TaskCard } from "./card";
import { laneId, type Lane } from "./lanes";

/** One column: its name and number, its tasks and what can be done with it. */
export function BoardLane({
  workspaceId,
  projectId,
  lane,
  columns,
  ordered,
  groups,
  sections,
  source,
  canEdit,
  moreHref,
  showHref,
}: {
  workspaceId: string;
  projectId: string;
  lane: Lane;
  columns: ViewOptions["columns"];
  /** Whether a task can be given a place within the column. */
  ordered: boolean;
  groups: ListGroup[];
  sections: { id: string; name: string }[];
  source: ViewSource;
  canEdit: boolean;
  moreHref: string;
  /** Shows the tasks of a column that hides them. */
  showHref: string;
}) {
  const { key, name, category, open, group } = lane;
  const title = group ? `${name} (${group.count})` : name;
  const headingId = `${laneId(key)}-name`;
  const target = canEdit && open;
  return (
    <section
      id={laneId(key)}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="bg-raise rounded-box flex w-[85%] max-w-80 shrink-0 snap-start flex-col gap-2 p-2 lg:w-72"
    >
      <h3
        id={headingId}
        className="min-h-target flex items-center px-1 font-semibold break-words"
      >
        {category ? (
          <Status
            name={title}
            category={category}
            mark={statusMark(source.statuses, key, category)}
          />
        ) : (
          <span className="min-w-0">{title}</span>
        )}
      </h3>
      {target && group && (
        <AddTask
          workspaceId={workspaceId}
          projectId={projectId}
          place={
            columns === "status"
              ? { name, status: key }
              : { name, section: group.value as string | null }
          }
        />
      )}
      {!group && (
        <div className="px-1 text-sm">
          <p className="text-muted">
            {category === "done"
              ? "Erledigte Aufgaben sind ausgeblendet."
              : "Verworfene Aufgaben sind ausgeblendet."}
          </p>
          <Link
            href={showHref}
            replace
            scroll={false}
            aria-label={`Einblenden: ${name}`}
            className="min-h-target inline-flex items-center underline"
          >
            Einblenden
          </Link>
        </div>
      )}
      {/* Fills the column, so that a task can be dropped anywhere in it. */}
      <ul
        data-drag-list={target ? key : undefined}
        data-drag-whole={(target && !ordered) || undefined}
        data-drag-more={(target && group?.more) || undefined}
        className="empty:border-control empty:min-h-target rounded-box flex flex-1 flex-col gap-2 empty:border empty:border-dashed"
      >
        {group?.tasks.map((task) => (
          <TaskCard
            key={task.id}
            workspaceId={workspaceId}
            projectId={projectId}
            task={task}
            source={source}
            columns={columns}
            moves={
              canEdit && columns === "abschnitt"
                ? moveChoices(groups, sections, key, task.id, ordered)
                : undefined
            }
            canEdit={canEdit}
          />
        ))}
      </ul>
      {group?.more && (
        <Link
          href={moreHref}
          scroll={false}
          aria-label={`Weitere Aufgaben laden: ${name}`}
          className={`${buttonClass()} self-start`}
        >
          Weitere laden
        </Link>
      )}
    </section>
  );
}
