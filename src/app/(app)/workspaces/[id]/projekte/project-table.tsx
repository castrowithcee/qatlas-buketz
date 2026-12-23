import Link from "next/link";
import { buttonClass } from "@/app/_ui/button";
import { Chip } from "@/app/_ui/chip";
import { DataTable, type ColumnSort } from "@/app/_ui/data-table";
import type { DisplayOptions } from "@/app/_ui/display-options";
import { projectPath } from "@/lib/auth/routes";
import type { OverviewProject } from "@/lib/projects";
import type { ListedProjects } from "./data";
import { NewProjectRow, ProjectMenu, ProjectName } from "./project-controls";
import type { ProjectRow } from "./project-actions";
import { ProjectCell, ProjectSign, projectSubline } from "./project-facts";
import {
  moreProjectsQuery,
  projectDisplay,
  sortQuery,
  type ProjectSource,
} from "./view-options";

export const rowOf = (project: OverviewProject): ProjectRow => ({
  id: project.id,
  name: project.name,
  version: project.version,
  archived: project.archived,
  // Who may see the sharing setting manages the project.
  canManage: project.sharing !== null,
  statusId: project.statusId,
});

export type ProjectListProps = {
  workspaceId: string;
  /** Address of the page, without query. */
  path: string;
  groups: ListedProjects[];
  source: ProjectSource;
  options: DisplayOptions;
  /** Group keys whose further pages are shown. */
  more: string[];
};

/** The columns the table shows beside the name. */
export const shownColumns = (
  source: ProjectSource,
  options: DisplayOptions,
) => {
  const { columns, defaultColumns } = projectDisplay(source);
  return (options.fields ?? defaultColumns).flatMap(
    (id) => columns.find((column) => column.id === id) ?? [],
  );
};

export function ProjectTable({
  workspaceId,
  path,
  groups,
  source,
  options,
  more,
}: ProjectListProps) {
  const columns = shownColumns(source, options);
  const sortBy = (column: string): ColumnSort | undefined => {
    const query = sortQuery(options, source, column);
    if (query === null) return undefined;
    const sorted = options.descending ? "descending" : "ascending";
    return {
      href: path + query,
      sorted: options.sort === column ? sorted : undefined,
    };
  };
  return (
    <DataTable<OverviewProject>
      label="Projekte"
      first={<NewProjectRow columns={columns.length + 2} />}
      groups={groups.map((group) => ({
        key: group.key,
        title:
          options.group === "keine"
            ? undefined
            : `${group.name} (${group.count})`,
        rows: group.projects,
        footer: group.more && (
          <Link
            href={path + moreProjectsQuery(options, more, group.key)}
            scroll={false}
            aria-label={`Weitere Projekte anzeigen: ${group.name}`}
            className={buttonClass()}
          >
            Weitere anzeigen
          </Link>
        ),
      }))}
      columns={columns.map(({ id, name }) => ({
        key: id,
        title: name,
        keep: id === "status",
        sort: sortBy(id),
        render: (project) => (
          <ProjectCell column={id} project={project} source={source} />
        ),
      }))}
      name={({ name }) => name}
      nameSort={sortBy("name")}
      renderName={(project, usual) => (
        <ProjectName id={project.id}>
          {project.archived ? (
            <span className="flex flex-wrap items-center gap-x-2">
              <span className="min-w-0">{usual}</span>
              <Chip>Archiviert</Chip>
            </span>
          ) : (
            usual
          )}
        </ProjectName>
      )}
      href={({ id }) => projectPath(workspaceId, id)}
      icon={(project) => <ProjectSign project={project} />}
      subline={projectSubline}
      menu={(project) => <ProjectMenu project={rowOf(project)} />}
    />
  );
}
