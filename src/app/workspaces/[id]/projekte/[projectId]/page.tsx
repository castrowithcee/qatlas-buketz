import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { workspaceProjectsPath } from "@/lib/auth/routes";
import { getProject, listProjectMembers } from "@/lib/projects";
import { Shell } from "../../../../_ui/form";
import {
  AddMemberForms,
  ArchiveProjectForm,
  ChangeRoleForm,
  RemoveMemberForm,
  RenameProjectForm,
} from "./forms";

export const metadata: Metadata = { title: "Projekt – Buketz" };

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const session = await requireSession();
  const actor = await getSessionActor(await headers());
  const project = actor && (await getProject(actor, projectId));
  // Not a member of the project, or the project belongs to another workspace than the URL says.
  if (!actor || !project || project.workspaceId !== id) notFound();
  const result = await listProjectMembers(actor, projectId);
  if (result.status !== "ok") notFound();
  const { members, roles, canManage } = result;

  return (
    <Shell title={project.name}>
      <p className="text-muted text-sm">
        Deine Rolle: {project.roleName}
        {project.archived ? ". Das Projekt ist archiviert." : ""}
      </p>

      {/* Place of the later areas. */}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Aufgaben</h2>
        <p className="text-muted text-sm">Folgt.</p>
        <h2 className="text-lg font-semibold">Dokumente</h2>
        <p className="text-muted text-sm">Folgt.</p>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Projektmitglieder</h2>
        <ul className="divide-line border-line divide-y rounded-md border">
          {members.map((member) => (
            <li key={member.userId} className="flex flex-col gap-2 p-3 text-sm">
              <span className="break-all">
                {member.name}
                {member.email ? ` <${member.email}>` : ""}
                {member.userId === session.user.id ? " (du)" : ""}
                {member.external ? " (extern, Gast)" : ""}
              </span>
              {canManage ? (
                <>
                  <ChangeRoleForm
                    projectId={projectId}
                    userId={member.userId}
                    roleId={member.roleId}
                    roles={roles}
                  />
                  <RemoveMemberForm
                    projectId={projectId}
                    userId={member.userId}
                  />
                </>
              ) : (
                <span className="text-muted">{member.roleName}</span>
              )}
            </li>
          ))}
        </ul>
      </section>

      {canManage && (
        <>
          <section className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold">Mitglied hinzufügen</h2>
            <p className="text-muted text-sm">
              Nur Mitglieder des Workspace lassen sich hinzufügen. Vor der
              Bestätigung steht, wer Zugriff erhält.
            </p>
            <AddMemberForms projectId={projectId} />
          </section>
          <section className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold">Projekt verwalten</h2>
            <RenameProjectForm
              projectId={projectId}
              version={project.version}
              name={project.name}
            />
            {!project.archived && (
              <ArchiveProjectForm
                projectId={projectId}
                version={project.version}
              />
            )}
          </section>
        </>
      )}

      <Link
        href={workspaceProjectsPath(id)}
        className="border-line self-start rounded-md border px-4 py-2.5"
      >
        Projekte
      </Link>
    </Shell>
  );
}
