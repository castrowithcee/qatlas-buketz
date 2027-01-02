import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/app/_ui/button";
import {
  MenuCell,
  NameCell,
  nameLook,
  RowName,
  RowSection,
  rowLook,
  valueCell,
  WideRow,
} from "@/app/_ui/data-table";
import { fieldOf, NO_GROUP, shownColumns } from "@/app/_ui/display-options";
import { DragHandle } from "@/app/_ui/drag";
import { FIELD_WIDTHS } from "@/app/_ui/field-widths";
import { GroupTitle } from "@/app/_ui/group-title";
import { IncompleteMark } from "@/app/_ui/incomplete";
import { MilestoneMark } from "@/app/_ui/milestone";
import { ShortId } from "@/app/_ui/short-id";
import { StatusSign } from "@/app/_ui/status";
import { TableFrame } from "@/app/_ui/table-frame";
import { taskPath } from "@/lib/auth/routes";
import { labelOf, signOf } from "../aufgaben/group-sign";
import type { ListGroup } from "../aufgaben/list-data";
import { NewTaskLink, NewTaskProvider } from "../aufgaben/new-task";
import { newTaskPlaces } from "../aufgaben/new-task-places";
import { NoTasks } from "../aufgaben/no-tasks";
import {
  canLeave,
  entryOf,
  projectIdOf,
  projectOf,
  statusProjects,
  type TaskPlace,
} from "../aufgaben/place";
import { TaskDragArea } from "../aufgaben/project-move";
import { ProjectMoves } from "../aufgaben/project-moves";
import { StatusChangeProvider } from "../aufgaben/status-change";
import { checkedStatus, knownTask, statusOf } from "../aufgaben/task-facts";
import { TaskItemMenu } from "../aufgaben/task-item-menu";
import { menuTaskOf, TaskMenus } from "../aufgaben/task-menus";
import { TaskSwipe } from "../aufgaben/task-swipe";
import type { QuickAddOptions } from "../aufgaben/values";
import {
  displayChoices,
  moreQuery,
  NAME_COLUMN,
  PROJECT_COLUMN,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";
import { Cell, Subline, type TableTask } from "./cells";
import { NewTaskRows } from "./new-task-rows";
import { EditedCell, EditedRow, TableEditor } from "./table-editor";

export type TableGroup = Omit<ListGroup, "tasks"> & { tasks: TableTask[] };

const NAME_WIDTH = 280;
/** By column, see FrameColumn. */
const WIDTHS: Record<string, number> = {
  projekt: 160,
  status: 128,
  zustaendig: 176,
  agent: 176,
  prioritaet: 112,
  typ: 128,
  etikett: 144,
  termin: 144,
  deadline: 144,
};

/** The tasks of a page as a table with the columns the address asks for. */
export function TaskTable({
  place,
  groups,
  source,
  options,
  more,
  quickAdd = null,
}: {
  place: TaskPlace;
  groups: TableGroup[];
  source: ViewSource;
  options: ViewOptions;
  /** Group keys whose further pages are shown. */
  more: string[];
  /** Of the project of the page; null when tasks cannot be added here. */
  quickAdd?: QuickAddOptions | null;
}) {
  const choices = displayChoices(source);
  const columns = shownColumns(choices, options).flatMap(
    (id) => choices.columns.find((column) => column.id === id) ?? [],
  );
  // With the name and the menu.
  const width = columns.length + 2;
  const { targets, fallback } = newTaskPlaces(
    place,
    groups,
    source,
    options,
    quickAdd,
  );
  const table = (
    <TaskDragArea className="flex min-w-0 flex-col gap-2">
      <TableEditor place={place} source={source}>
        <TableFrame
          label={place.projectId ? "Aufgaben des Projekts" : "Aufgaben"}
          name={{
            id: NAME_COLUMN.id,
            title: NAME_COLUMN.name,
            width: NAME_WIDTH,
          }}
          columns={columns.map(({ id, name, description }) => ({
            id,
            title: name,
            hint: description,
            width: WIDTHS[id] ?? FIELD_WIDTHS[fieldOf(source.fields, id)!.type],
          }))}
          menu
          gutter
        >
          {quickAdd && (
            <RowSection>
              <NewTaskRows group={null} columns={width} />
              {targets.length === 0 && (
                <WideRow columns={width} gutter>
                  <NewTaskLink
                    target={{ key: "", name: "", presets: fallback }}
                  />
                </WideRow>
              )}
            </RowSection>
          )}
          {groups.map((group) => {
            const target = targets.find(({ key }) => key === group.key);
            return (
              <RowSection key={group.key}>
                {options.group !== NO_GROUP && (
                  <WideRow columns={width} heading gutter>
                    <GroupTitle
                      sign={signOf(source, options.group, group)}
                      label={labelOf(source, options.group, group)}
                      name={group.name}
                      count={group.count}
                    />
                  </WideRow>
                )}
                {target && (
                  <NewTaskRows group={group.key} atStart columns={width} />
                )}
                {group.tasks.map((task) => (
                  <TaskRow
                    key={task.id}
                    place={place}
                    task={task}
                    source={source}
                    columns={columns.map(({ id }) => id)}
                    // Under each of its projects a task has a row. Elsewhere the row keeps its name
                    // when a change takes the task to another group.
                    project={
                      options.group === "projekt" ? group.key : undefined
                    }
                  />
                ))}
                {target && (
                  <NewTaskRows
                    group={group.key}
                    atStart={false}
                    columns={width}
                  />
                )}
                {group.more && (
                  <WideRow columns={width} gutter>
                    <Link
                      href={place.path + moreQuery(options, more, group.key)}
                      scroll={false}
                      aria-label={`Weitere Aufgaben laden: ${group.name}`}
                      className={buttonClass()}
                    >
                      Weitere laden
                    </Link>
                  </WideRow>
                )}
                {target && (
                  <WideRow columns={width} gutter>
                    <NewTaskLink target={target} />
                  </WideRow>
                )}
              </RowSection>
            );
          })}
        </TableFrame>
      </TableEditor>
    </TaskDragArea>
  );
  return (
    <section data-wide className="flex min-w-0 flex-col gap-2">
      <h2 className="sr-only">Tabelle</h2>
      {groups.every(({ count }) => count === 0) && (
        <NoTasks options={options} narrowed={place.projectId === null} />
      )}
      <ProjectMoves
        place={place}
        groups={groups}
        byProject={options.group === "projekt"}
      >
        <StatusChangeProvider projectId={statusProjects(place, groups)}>
          <TaskMenus place={place} source={source}>
            {quickAdd ? (
              <NewTaskProvider
                workspaceId={place.workspaceId}
                projectId={place.projectId!}
                options={quickAdd}
                targets={targets}
                fallback={fallback}
                shown={groups.flatMap(({ tasks }) => tasks.map(({ id }) => id))}
              >
                {table}
              </NewTaskProvider>
            ) : (
              table
            )}
          </TaskMenus>
        </StatusChangeProvider>
      </ProjectMoves>
    </section>
  );
}

/** One task: its name opens it, and so does all of the row on a phone. */
function TaskRow({
  place,
  task,
  source,
  columns,
  project: shownIn,
}: {
  place: TaskPlace;
  task: TableTask;
  source: ViewSource;
  columns: string[];
  /** The one of the group, when the groups are projects. */
  project?: string;
}): ReactNode {
  const row = entryOf(task, shownIn);
  const canDrag = canLeave(place, task, shownIn);
  const project = projectOf(place, task);
  const status = statusOf(task, source);
  // A field of another project cannot be set on this task.
  const isEditable = (column: string) => {
    if (!project.canEdit || column === PROJECT_COLUMN.id) return false;
    const field = fieldOf(source.fields, column);
    return (
      !field ||
      (!field.archived &&
        !task.hiddenFields?.includes(field.fieldId) &&
        (project.fieldIds?.includes(field.fieldId) ?? true))
    );
  };
  const cells = (
    <>
      <NameCell gutter>
        {canDrag && (
          // In the margin of the page, so that it takes no room.
          <DragHandle className="absolute inset-y-0 left-0 w-4 opacity-0 group-hover/row:opacity-100 max-md:-left-4 md:w-6" />
        )}
        <span className="flex items-center gap-1">
          {/* Outside of the link, which a button must not stand in. */}
          <span aria-hidden="true" className="me-1 flex shrink-0">
            <StatusSign
              mark={status.mark!}
              color={status.color}
              className="size-4"
            />
          </span>
          <ShortId copy id={task.shortId} className="-ms-1.5 shrink-0" />
          <Link
            prefetch={false}
            href={taskPath(
              place.workspaceId,
              projectIdOf(place, task),
              task.id,
            )}
            scroll={false}
            {...knownTask(place, task, source)}
            data-cell={`${row}:titel`}
            className={`${nameLook} max-md:after:outline-accent focus-visible:-outline-offset-2 max-md:outline-none max-md:after:absolute max-md:after:inset-0 max-md:focus-visible:after:outline-2 max-md:focus-visible:after:-outline-offset-2`}
          >
            <RowName
              below={<Subline columns={columns} task={task} source={source} />}
            >
              {task.incomplete && <IncompleteMark />}
              {task.milestone && <MilestoneMark />}
              {task.title}
            </RowName>
          </Link>
        </span>
        {/* The sign alone says it to nobody who does not see it. */}
        {!columns.includes("status") && (
          <span className="sr-only">Status: {status.name}</span>
        )}
      </NameCell>
      {columns.map((column) => {
        const value = <Cell column={column} task={task} source={source} />;
        return (
          <td key={column} role="cell" className={valueCell}>
            {isEditable(column) ? (
              <EditedCell column={column}>{value}</EditedCell>
            ) : (
              <div
                data-cell={`${row}:${column}`}
                // Reached with the arrow keys.
                tabIndex={-1}
                className="flex min-h-8 items-center break-words focus-visible:-outline-offset-2"
              >
                <span className="min-w-0">{value}</span>
              </div>
            )}
          </td>
        );
      })}
      <MenuCell>
        {project.canEdit && (
          <TaskSwipe
            task={menuTaskOf(place, task)}
            next={checkedStatus(task, source)?.id}
            done={task.statusCategory === "done"}
          >
            <TaskItemMenu entry={row} task={menuTaskOf(place, task)} />
          </TaskSwipe>
        )}
      </MenuCell>
    </>
  );
  return project.canEdit ? (
    <EditedRow row={row} task={task} draggable={canDrag}>
      {cells}
    </EditedRow>
  ) : (
    <tr role="row" className={rowLook}>
      {cells}
    </tr>
  );
}
