import { LANES } from "@/app/_ui/lane";
import type { Section } from "@/lib/tasks";
import { ArrangeProvider } from "../aufgaben/arrange";
import type { ListGroup } from "../aufgaben/list-data";
import { movable } from "../aufgaben/move-target";
import {
  NewTaskLink,
  NewTaskProvider,
  type NewTaskTarget,
} from "../aufgaben/new-task";
import {
  canEditAny,
  projectOf,
  statusProjects,
  type TaskPlace,
} from "../aufgaben/place";
import { presetsOf } from "../aufgaben/presets";
import { TaskDragArea } from "../aufgaben/project-move";
import { ProjectMoves } from "../aufgaben/project-moves";
import { StatusChangeProvider } from "../aufgaben/status-change";
import { TaskMenus } from "../aufgaben/task-menus";
import type { QuickAddOptions } from "../aufgaben/values";
import { NoTasks } from "../aufgaben/no-tasks";
import {
  moreQuery,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";
import { BoardLane } from "./lane";
import { boardLanes } from "./lanes";
import { NewTaskCards } from "./new-task-cards";
import { StatusLanes } from "./status-lanes";

/** The tasks of a page in columns by status, category, section or project. */
export function Board({
  place,
  groups,
  source,
  options,
  more,
  quickAdd = null,
  sections = [],
}: {
  place: TaskPlace;
  groups: ListGroup[];
  source: ViewSource;
  options: ViewOptions;
  /** Group keys whose further pages are shown. */
  more: string[];
  /** Of the project of the page; null when tasks cannot be added here. */
  quickAdd?: QuickAddOptions | null;
  sections?: Section[];
}) {
  const { columns } = options;
  // Within a status the project has no order of its own.
  const ordered = movable({ ...options, group: columns });
  const lanes = boardLanes(options, source, groups);
  const tasks = groups.flatMap((group) => group.tasks);
  const people = place.projectId === null ? [] : projectOf(place, {}).members;
  const targets = lanes.flatMap((lane): NewTaskTarget[] => {
    const presets =
      quickAdd &&
      lane.open &&
      lane.group &&
      presetsOf(
        { filters: options.filters, group: columns },
        source,
        people,
        lane.group.value,
      );
    return presets ? [{ key: lane.key, name: lane.name, presets }] : [];
  });
  /** Of a new task outside of every column: the values of the filter. */
  const fallback = presetsOf(
    { filters: options.filters, group: "keine" },
    source,
    people,
  )!;
  const content = lanes.map((lane) => (
    <BoardLane
      key={lane.key}
      place={place}
      lane={lane}
      columns={columns}
      ordered={ordered}
      groups={groups}
      sections={sections}
      source={source}
      target={targets.find(({ key }) => key === lane.key)}
      moreHref={place.path + moreQuery(options, more, lane.key)}
      showHref={place.path + (lane.show ?? "")}
    />
  ));
  const movableLanes =
    // The columns are no targets: only the sidebar offers all projects.
    columns === "projekt" ? (
      <TaskDragArea className={LANES}>{content}</TaskDragArea>
    ) : columns === "status" || columns === "kategorie" ? (
      <StatusLanes
        byCategory={columns === "kategorie"}
        tasks={Object.fromEntries(
          tasks.map(({ id, title, version, status }) => [
            id,
            { title, version, status },
          ]),
        )}
        lanes={Object.fromEntries(
          lanes.map(({ key, statuses = [] }) => [key, statuses]),
        )}
        statuses={source.statuses}
        className={LANES}
      >
        {content}
      </StatusLanes>
    ) : (
      // Sections are those of one project.
      <ArrangeProvider
        projectId={place.projectId!}
        versions={Object.fromEntries(
          tasks.map(({ id, placementVersion }) => [id, placementVersion]),
        )}
        ordered={ordered}
        className={LANES}
      >
        {content}
      </ArrangeProvider>
    );
  return (
    <section data-wide className="flex min-w-0 flex-col gap-2">
      <h2 className="sr-only">Kanban</h2>
      {lanes.every(({ group }) => !group?.count) && (
        <NoTasks options={options} narrowed={place.projectId === null} />
      )}
      {!canEditAny(place) ? (
        <div className={LANES}>{content}</div>
      ) : (
        <ProjectMoves
          place={place}
          groups={groups}
          byProject={columns === "projekt"}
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
                  shown={tasks.map(({ id }) => id)}
                >
                  <ul className="flex max-w-80 flex-col gap-1.5 empty:hidden">
                    <NewTaskCards group={null} />
                  </ul>
                  {targets.length === 0 && (
                    <NewTaskLink
                      target={{ key: "", name: "", presets: fallback }}
                    />
                  )}
                  {movableLanes}
                </NewTaskProvider>
              ) : (
                movableLanes
              )}
            </TaskMenus>
          </StatusChangeProvider>
        </ProjectMoves>
      )}
    </section>
  );
}
