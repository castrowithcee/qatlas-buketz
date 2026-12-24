import Link from "next/link";
import { Chip } from "@/app/_ui/chip";
import { NO_VALUE } from "@/app/_ui/display-options";
import { DragHandle } from "@/app/_ui/drag";
import { BoardColumn, laneId } from "@/app/_ui/lane";
import { projectPath } from "@/lib/auth/routes";
import type { OverviewProject } from "@/lib/projects";
import {
  NewProjectCard,
  NewProjectLane,
  ProjectLanes,
  ProjectMenu,
  ProjectName,
} from "./project-controls";
import { CardFacts, ProjectSign } from "./project-facts";
import { rowOf, type ProjectListProps } from "./project-table";
import { moreProjectsQuery } from "./view-options";

function ProjectCard({
  workspaceId,
  project,
}: {
  workspaceId: string;
  project: OverviewProject;
}) {
  const row = rowOf(project);
  return (
    <li
      data-drag-item={row.canManage ? row.id : undefined}
      className="border-line bg-bg rounded-box group/card relative flex flex-col items-start gap-2 border p-3 text-sm"
    >
      <div className="flex w-full flex-wrap items-start justify-end gap-1">
        {/* With large text the actions go below the name. */}
        <div className="min-w-[min(100%,8rem)] flex-1">
          <ProjectName id={row.id}>
            {/* The whole card leads to the project, what lies on it stays usable. */}
            <Link
              href={projectPath(workspaceId, row.id)}
              className="min-h-target flex items-center gap-2 font-[550] after:absolute after:inset-0 after:content-['']"
            >
              <span aria-hidden="true" className="flex shrink-0">
                <ProjectSign project={project} />
              </span>
              <span className="min-w-0 break-words">{row.name}</span>
            </Link>
          </ProjectName>
        </div>
        <div
          data-drag-menu
          className="relative z-1 flex shrink-0 pointer-fine:opacity-0 pointer-fine:group-hover/card:opacity-100 pointer-fine:focus-within:opacity-100"
        >
          {row.canManage && <DragHandle />}
          <ProjectMenu project={row} />
        </div>
      </div>
      {row.archived && <Chip>Archiviert</Chip>}
      <CardFacts project={project} />
    </li>
  );
}

/** The projects in columns by status. Only who manages a project can move it. */
export function ProjectBoard({
  workspaceId,
  path,
  groups,
  source,
  options,
  more,
}: ProjectListProps) {
  const versions = Object.fromEntries(
    groups.flatMap(({ projects }) =>
      projects.map(({ id, version }) => [id, version]),
    ),
  );
  return (
    <ProjectLanes versions={versions}>
      {groups.map(({ key, name, value, count, projects, more: hasMore }) => {
        const status = source.statuses.find(({ id }) => id === value);
        return (
          <BoardColumn
            key={key}
            id={laneId(key)}
            heading={
              <span className="min-w-0">
                {name}{" "}
                <span className="text-muted font-normal tabular-nums">
                  {count}
                </span>
              </span>
            }
            // A deactivated status only keeps those it has.
            drop={
              value === null || status?.active
                ? { list: key, whole: true }
                : undefined
            }
            above={value === null && <NewProjectCard />}
            more={
              hasMore
                ? {
                    href: path + moreProjectsQuery(options, more, key),
                    label: `Weitere Projekte anzeigen: ${name}`,
                    text: "Weitere anzeigen",
                  }
                : null
            }
          >
            {projects.map((project) => (
              <ProjectCard
                key={project.id}
                workspaceId={workspaceId}
                project={project}
              />
            ))}
          </BoardColumn>
        );
      })}
      {!groups.some(({ key }) => key === NO_VALUE) && <NewProjectLane />}
    </ProjectLanes>
  );
}
