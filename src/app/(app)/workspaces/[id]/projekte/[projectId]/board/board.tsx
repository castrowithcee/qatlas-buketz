import type { Section } from "@/lib/tasks";
import { ArrangeProvider } from "../aufgaben/arrange";
import type { ListGroup } from "../aufgaben/list-data";
import { movable } from "../aufgaben/move-target";
import { canEditAny, statusProjects, type TaskPlace } from "../aufgaben/place";
import { TaskDragArea } from "../aufgaben/project-move";
import { ProjectMoves } from "../aufgaben/project-moves";
import { StatusChangeProvider } from "../aufgaben/status-change";
import type { QuickAddOptions } from "../aufgaben/values";
import { NoTasks } from "../aufgaben/no-tasks";
import {
  moreQuery,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";
import { AddTaskProvider } from "./add-task";
import { BoardLane } from "./lane";
import { boardLanes } from "./lanes";
import { StatusLanes } from "./status-lanes";

/** Reaches to the edges of the page, so that a finger sees that there is more beside it. */
const LANES =
  "relative -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 py-1 md:-mx-6 md:scroll-px-6 md:px-6 lg:snap-none";

/** The tasks of a page in columns by status, section or project. */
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
  const versions = (key: "version" | "placementVersion") =>
    Object.fromEntries(tasks.map((task) => [task.id, task[key]]));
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
      canAdd={quickAdd !== null}
      moreHref={place.path + moreQuery(options, more, lane.key)}
      showHref={place.path + (lane.show ?? "")}
    />
  ));
  const movableLanes =
    // The columns are no targets: only the sidebar offers all projects.
    columns === "projekt" ? (
      <TaskDragArea className={LANES}>{content}</TaskDragArea>
    ) : columns === "status" ? (
      <StatusLanes versions={versions("version")} className={LANES}>
        {content}
      </StatusLanes>
    ) : (
      // Sections are those of one project.
      <ArrangeProvider
        projectId={place.projectId!}
        versions={versions("placementVersion")}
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
            {quickAdd ? (
              <AddTaskProvider
                workspaceId={place.workspaceId}
                projectId={place.projectId!}
                options={quickAdd}
                sections={source.sections}
              >
                {movableLanes}
              </AddTaskProvider>
            ) : (
              movableLanes
            )}
          </StatusChangeProvider>
        </ProjectMoves>
      )}
    </section>
  );
}
