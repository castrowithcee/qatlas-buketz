import Link from "next/link";
import { projectBoardPath } from "@/lib/auth/routes";
import { buttonClass } from "@/app/_ui/button";
import type { Section } from "@/lib/tasks";
import { ArrangeProvider } from "../aufgaben/arrange";
import type { ListGroup } from "../aufgaben/list-data";
import { movable } from "../aufgaben/move-target";
import { StatusChangeProvider } from "../aufgaben/status-change";
import type { QuickAddOptions } from "../aufgaben/values";
import { ViewBar } from "../aufgaben/view-bar";
import {
  DEFAULT_VIEW,
  moreQuery,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";
import { AddTaskProvider } from "./add-task";
import { LaneMenu } from "./lane-menu";
import { BoardLane } from "./lane";
import { boardLanes } from "./lanes";
import { StatusLanes } from "./status-lanes";

const COLUMNS = [
  { id: "status", name: "Status" },
  { id: "abschnitt", name: "Abschnitt" },
] as const;

/** Reaches to the edges of the page, so that a finger sees that there is more beside it. */
const LANES =
  "relative -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 py-1 md:-mx-8 md:scroll-px-8 md:px-8 lg:snap-none";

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
  const path = projectBoardPath(workspaceId, projectId);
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
      <h2 className="text-base font-semibold">Board</h2>
      <ViewBar
        path={path}
        source={source}
        options={options}
        reset={{
          ...DEFAULT_VIEW,
          columns,
          group: options.group,
          fields: options.fields,
        }}
        grouping={false}
        empty={lanes.every(({ group }) => !group?.count)}
      >
        <nav aria-label="Spalten nach" className="flex flex-wrap items-center">
          <span aria-hidden="true" className="px-2 text-sm">
            Spalten nach
          </span>
          {COLUMNS.map(({ id, name }) => (
            <Link
              key={id}
              href={path + viewQuery({ ...options, columns: id })}
              scroll={false}
              aria-current={id === columns ? "true" : undefined}
              className={`${buttonClass("quiet")} aria-[current]:bg-active aria-[current]:text-fg border-control border text-sm first-of-type:rounded-r-none last-of-type:rounded-l-none last-of-type:border-l-0 aria-[current]:font-semibold`}
            >
              {name}
            </Link>
          ))}
        </nav>
        {lanes.length > 1 && (
          <LaneMenu
            lanes={lanes.map(({ key, name, group }) => ({
              key,
              name: group ? `${name} (${group.count})` : name,
            }))}
          />
        )}
      </ViewBar>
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
