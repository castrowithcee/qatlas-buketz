import { projectPath } from "@/lib/auth/routes";
import type { Section } from "@/lib/tasks";
import { ArrangeProvider } from "../aufgaben/arrange";
import type { ListGroup } from "../aufgaben/list-data";
import { movable } from "../aufgaben/move-target";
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

/** The tasks of the project in columns by status or section. */
export function Board({
  workspaceId,
  projectId,
  groups,
  source,
  options,
  more,
  quickAdd,
  sections,
}: {
  workspaceId: string;
  projectId: string;
  groups: ListGroup[];
  source: ViewSource;
  options: ViewOptions;
  /** Group keys whose further pages are shown. */
  more: string[];
  /** Null when the actor may not add or change tasks. */
  quickAdd: QuickAddOptions | null;
  sections: Section[];
}) {
  const path = projectPath(workspaceId, projectId);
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
      workspaceId={workspaceId}
      projectId={projectId}
      lane={lane}
      columns={columns}
      ordered={ordered}
      groups={groups}
      sections={sections}
      source={source}
      canEdit={quickAdd !== null}
      moreHref={path + moreQuery(options, more, lane.key)}
      showHref={path + (lane.show ?? "")}
    />
  ));
  return (
    <section data-wide className="flex min-w-0 flex-col gap-2">
      <h2 className="sr-only">Kanban</h2>
      {lanes.every(({ group }) => !group?.count) && (
        <NoTasks options={options} />
      )}
      {quickAdd ? (
        <StatusChangeProvider projectId={projectId}>
          <AddTaskProvider
            workspaceId={workspaceId}
            projectId={projectId}
            options={quickAdd}
            sections={source.sections}
          >
            {columns === "status" ? (
              <StatusLanes versions={versions("version")} className={LANES}>
                {content}
              </StatusLanes>
            ) : (
              <ArrangeProvider
                projectId={projectId}
                versions={versions("placementVersion")}
                ordered={ordered}
                className={LANES}
              >
                {content}
              </ArrangeProvider>
            )}
          </AddTaskProvider>
        </StatusChangeProvider>
      ) : (
        <div className={LANES}>{content}</div>
      )}
    </section>
  );
}
