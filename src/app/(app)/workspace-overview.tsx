import Link from "next/link";
import {
  projectPath,
  workspaceCatalogsPath,
  workspaceFieldsPath,
  workspaceGroupsPath,
  workspaceMembersPath,
  workspaceProjectsPath,
  workspaceSettingsPath,
} from "@/lib/auth/routes";
import type { NavWorkspace } from "@/app/_ui/nav-entries";

type OverviewProject = Pick<
  NavWorkspace["projects"][number],
  "id" | "name" | "archived"
>;

export type OverviewWorkspace = Omit<
  NavWorkspace,
  "teamspaces" | "projects" | "canCreateTeamspace"
> & { projects: OverviewProject[] };

const linkClass = "min-h-target inline-flex items-center text-sm underline";

export function WorkspaceOverview({
  workspaces,
}: {
  workspaces: OverviewWorkspace[];
}) {
  if (workspaces.length === 0) {
    return (
      <p className="text-muted text-sm">
        Du bist noch in keinem Workspace. Ein Admin eines Workspace kann dich
        hinzufügen.
      </p>
    );
  }
  return workspaces.map((workspace) => {
    const active = workspace.projects.filter((project) => !project.archived);
    const archived = workspace.projects.filter((project) => project.archived);
    return (
      <section key={workspace.id} className="flex flex-col gap-2">
        <h2 className="text-base font-semibold wrap-anywhere">
          {workspace.name}
        </h2>
        <div className="flex flex-wrap gap-x-4">
          {workspace.canCreate && (
            <Link
              href={workspaceProjectsPath(workspace.id)}
              className={linkClass}
            >
              Projekt anlegen
            </Link>
          )}
          <Link
            href={workspaceCatalogsPath(workspace.id)}
            className={linkClass}
          >
            Kataloge
          </Link>
          <Link href={workspaceFieldsPath(workspace.id)} className={linkClass}>
            Felder
          </Link>
          {workspace.canManageMembers && (
            <Link
              href={workspaceMembersPath(workspace.id)}
              className={linkClass}
            >
              Mitglieder
            </Link>
          )}
          <Link href={workspaceGroupsPath(workspace.id)} className={linkClass}>
            Gruppen
          </Link>
          {workspace.canManageSettings && (
            <Link
              href={workspaceSettingsPath(workspace.id)}
              className={linkClass}
            >
              Einstellungen
            </Link>
          )}
        </div>
        {workspace.projects.length === 0 ? (
          <p className="text-muted text-sm">
            Hier gibt es für dich noch keine Projekte.
          </p>
        ) : (
          <>
            {active.length > 0 && (
              <ProjectList workspaceId={workspace.id} projects={active} />
            )}
            {archived.length > 0 && (
              <>
                <h3 className="text-muted text-sm">Archiviert</h3>
                <ProjectList workspaceId={workspace.id} projects={archived} />
              </>
            )}
          </>
        )}
      </section>
    );
  });
}

function ProjectList({
  workspaceId,
  projects,
}: {
  workspaceId: string;
  projects: OverviewProject[];
}) {
  return (
    <ul className="divide-line border-line rounded-box divide-y border">
      {projects.map((project) => (
        <li key={project.id}>
          <Link
            href={projectPath(workspaceId, project.id)}
            className="hover:bg-active flex items-center p-3"
          >
            <span className="min-w-0 wrap-anywhere">{project.name}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
