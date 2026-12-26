import Link from "next/link";
import { buttonClass } from "@/app/_ui/button";
import { Chip } from "@/app/_ui/chip";
import { DataTable } from "@/app/_ui/data-table";
import {
  fieldOf,
  NO_GROUP,
  shownColumns as shownIds,
  type DisplayOptions,
} from "@/app/_ui/display-options";
import { FIELD_WIDTHS } from "@/app/_ui/field-widths";
import { projectPath } from "@/lib/auth/routes";
import type { OverviewProject } from "@/lib/projects";
import type { ListedProjects } from "./data";
import { NewProjectRow, ProjectMenu, ProjectName } from "./project-controls";
import type { ProjectRow } from "./project-actions";
import { ProjectCell, ProjectSign, projectSubline } from "./project-facts";
import {
  moreProjectsQuery,
  projectDisplay,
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
  startDate: project.startDate,
  targetDate: project.targetDate,
});

const WIDTHS: Record<string, number> = {
  status: 128,
  leitung: 176,
  fortschritt: 208,
  zieltermin: 160,
  verantwortlich: 176,
  beteiligt: 256,
  links: 224,
};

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
  const display = projectDisplay(source);
  return shownIds(display, options).flatMap(
    (id) => display.columns.find((column) => column.id === id) ?? [],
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
  return (
    <DataTable<OverviewProject>
      label="Projekte"
      first={<NewProjectRow columns={columns.length + 2} />}
      groups={groups.map((group) => ({
        key: group.key,
        title: options.group === NO_GROUP ? undefined : group.name,
        count: group.count,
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
      head={{ id: "name", title: "Name", width: 256 }}
      columns={columns.map(({ id, name, description }) => ({
        key: id,
        title: name,
        hint: description,
        keep: id === "status",
        width: WIDTHS[id] ?? FIELD_WIDTHS[fieldOf(source.fields, id)!.type],
        render: (project) => (
          <ProjectCell column={id} project={project} source={source} />
        ),
      }))}
      name={({ name }) => name}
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
