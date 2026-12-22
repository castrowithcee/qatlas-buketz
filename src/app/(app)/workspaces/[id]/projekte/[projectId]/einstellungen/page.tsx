import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { projectFieldsPath, projectTrashPath } from "@/lib/auth/routes";
import { hasProjectPermission } from "@/lib/permissions";
import { listProjectMembers } from "@/lib/projects";
import { requireProject } from "../project";
import {
  AddMemberForms,
  ArchiveProjectForm,
  ChangeRoleForm,
  RemoveMemberForm,
  RenameProjectForm,
  SharingForm,
} from "./forms";

export const metadata: Metadata = { title: "Einstellungen – Buketz" };

export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { session, actor, project } = await requireProject(id, projectId);
  const result = await listProjectMembers(actor, projectId);
  if (result.status !== "ok") notFound();
  const { members, roles, canManage } = result;
  const canEdit = await hasProjectPermission(actor, projectId, "project.edit");

  return (
    <>
      <Link
        href={projectFieldsPath(id, projectId)}
        className={`${buttonClass()} self-start text-sm`}
      >
        Felder
      </Link>
      {canEdit && (
        <Link
          href={projectTrashPath(id, projectId)}
          className={`${buttonClass()} self-start text-sm`}
        >
          Papierkorb
        </Link>
      )}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Projektmitglieder</h2>
        <ul className="divide-line border-line rounded-box divide-y border">
          {members.map((member) => (
            <li key={member.userId} className="flex flex-col gap-2 p-3 text-sm">
              <span className="wrap-anywhere">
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
            {project.sharing && (
              <SharingForm
                projectId={projectId}
                version={project.version}
                sharing={project.sharing}
              />
            )}
            {!project.archived && (
              <ArchiveProjectForm
                projectId={projectId}
                version={project.version}
              />
            )}
          </section>
        </>
      )}
    </>
  );
}
