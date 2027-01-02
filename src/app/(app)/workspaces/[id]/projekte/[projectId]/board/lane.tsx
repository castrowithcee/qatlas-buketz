import Link from "next/link";
import { BoardColumn, laneId } from "@/app/_ui/lane";
import { labelOf, signOf } from "../aufgaben/group-sign";
import type { ListGroup } from "../aufgaben/list-data";
import { moveChoices } from "../aufgaben/move-target";
import { NewTaskLink, type NewTaskTarget } from "../aufgaben/new-task";
import { canEditAny, projectOf, type TaskPlace } from "../aufgaben/place";
import { saysStatus } from "../aufgaben/task-lists";
import type { ViewOptions, ViewSource } from "../aufgaben/view-options";
import { TaskCard } from "./card";
import type { Lane } from "./lanes";
import { NewTaskCards } from "./new-task-cards";

const HIDDEN = {
  open: "Offene ausgeblendet",
  done: "Erledigte ausgeblendet",
  discarded: "Verworfene ausgeblendet",
};

/** One column: its name and number, its tasks and what can be done with it. */
export function BoardLane({
  place,
  lane,
  columns,
  ordered,
  groups,
  sections,
  source,
  target,
  moreHref,
  showHref,
}: {
  place: TaskPlace;
  lane: Lane;
  columns: ViewOptions["columns"];
  /** Whether a task can be given a place within the column. */
  ordered: boolean;
  groups: ListGroup[];
  sections: { id: string; name: string }[];
  source: ViewSource;
  /** Present while a task can be added to the column. */
  target?: NewTaskTarget;
  moreHref: string;
  /** Shows the tasks of a column that hides them. */
  showHref: string;
}) {
  const { key, name, category, open, group, show } = lane;
  const canDrop = canEditAny(place) && open && columns !== "projekt";
  return (
    <BoardColumn
      id={laneId(key)}
      // Only a column by status or category can be without its group.
      sign={signOf(source, columns, {
        value: group ? group.value : key,
        name,
      })}
      name={name}
      label={labelOf(source, columns, {
        value: group ? group.value : key,
        name,
      })}
      count={group?.count}
      drop={canDrop ? { list: key, whole: !ordered } : undefined}
      more={
        group?.more
          ? {
              href: moreHref,
              label: `Weitere Aufgaben laden: ${name}`,
              text: "Weitere laden",
            }
          : null
      }
      above={
        (!group || show !== undefined) && (
          <p className="text-muted flex flex-wrap items-center gap-x-2 px-2 text-sm">
            {HIDDEN[category ?? "open"]}
            <Link
              href={showHref}
              replace
              scroll={false}
              aria-label={`Einblenden: ${name}`}
              className="min-h-target inline-flex items-center underline"
            >
              Einblenden
            </Link>
          </p>
        )
      }
      footer={target && <NewTaskLink target={target} />}
    >
      {target && <NewTaskCards group={key} atStart />}
      {group?.tasks.map((task) => {
        const { canEdit } = projectOf(place, task);
        return (
          <TaskCard
            key={task.id}
            place={place}
            task={task}
            source={source}
            showsStatus={
              columns === "status"
                ? !saysStatus(source.statuses, key, task.status)
                : undefined
            }
            project={columns === "projekt" ? key : undefined}
            moves={
              canEdit && columns === "abschnitt"
                ? moveChoices(groups, sections, key, task.id, ordered)
                : undefined
            }
          />
        );
      })}
      {target && <NewTaskCards group={key} atStart={false} />}
    </BoardColumn>
  );
}
