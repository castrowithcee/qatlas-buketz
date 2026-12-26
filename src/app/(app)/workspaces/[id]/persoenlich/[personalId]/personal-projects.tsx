import { Chip } from "@/app/_ui/chip";
import { DataTable } from "@/app/_ui/data-table";
import { HandoverHost, HandoverMenu } from "@/app/_ui/handover";
import { Disclosure } from "@/app/_ui/section";
import { projectPath } from "@/lib/auth/routes";
import type { OwnProject } from "@/lib/projects";
import {
  ProjectProgress,
  ProjectSign,
  projectSubline,
  TargetDate,
} from "../../projekte/project-facts";
import { NewPlaceButton } from "./new-place";

/** The projects in the own area, archived ones folded away. */
export function PersonalProjects({
  workspaceId,
  projects,
  canCreate,
}: {
  workspaceId: string;
  projects: OwnProject[];
  canCreate: boolean;
}) {
  const active = projects.filter(({ archived }) => !archived);
  const archived = projects.filter((project) => project.archived);
  const table = (label: string, rows: OwnProject[]) => (
    <DataTable<OwnProject>
      label={label}
      rows={rows}
      head={{ id: "name", title: "Projekt", width: 256 }}
      columns={[
        {
          key: "fortschritt",
          title: "Fortschritt",
          width: 208,
          render: (project) => <ProjectProgress project={project} />,
        },
        {
          key: "zieltermin",
          title: "Zieltermin",
          width: 160,
          render: (project) => <TargetDate project={project} empty="Offen" />,
        },
      ]}
      name={({ name }) => name}
      renderName={(project, usual) =>
        project.archived ? (
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="min-w-0">{usual}</span>
            <Chip>Archiviert</Chip>
          </span>
        ) : (
          usual
        )
      }
      href={({ id }) => projectPath(workspaceId, id)}
      icon={(project) => <ProjectSign project={project} />}
      subline={projectSubline}
      menu={({ id, name, version }) => (
        <HandoverMenu kind="project" place={{ id, name, version }} />
      )}
    />
  );
  return (
    <HandoverHost workspaceId={workspaceId} kind="project">
      <section data-wide className="flex flex-col gap-1">
        <div className="flex min-h-9 items-center justify-between gap-2">
          <h2 className="text-sm font-[650]">
            Projekte <span className="text-muted">{active.length}</span>
          </h2>
          {canCreate && (
            <NewPlaceButton workspaceId={workspaceId} kind="project" />
          )}
        </div>
        {active.length > 0 ? (
          table("Eigene Projekte", active)
        ) : (
          <p className="text-muted text-sm">Noch keine Projekte.</p>
        )}
        {archived.length > 0 && (
          <Disclosure
            summary={`Archiviert (${archived.length})`}
            summaryClass="flex text-sm"
          >
            {table("Archivierte eigene Projekte", archived)}
          </Disclosure>
        )}
      </section>
    </HandoverHost>
  );
}
