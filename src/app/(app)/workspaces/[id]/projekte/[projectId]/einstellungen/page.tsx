import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { PlaceGroups } from "@/app/_ui/place-groups";
import { PlaceMemberList } from "@/app/_ui/place-member-list";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { listPlaceGroups } from "@/lib/groups";
import {
  pageImportPath,
  projectFieldsPath,
  projectImportPath,
  projectTrashPath,
  projectWebhooksPath,
} from "@/lib/auth/routes";
import { hasProjectPermission } from "@/lib/permissions";
import { listProjectLeadCandidates, listProjectMembers } from "@/lib/projects";
import { requireProject } from "../project";
import { ProjectDetailsForm } from "./details-form";
import {
  AddMemberForms,
  ArchiveProjectForm,
  ChangeRoleForm,
  HistoryAccessForm,
  RemoveMemberForm,
  RenameProjectForm,
  ResponsibleGroupForm,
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
  const canAutomate = await hasProjectPermission(
    actor,
    projectId,
    "project.manage",
  );
  const groups = canManage
    ? await listPlaceGroups("project", actor, projectId)
    : null;
  const catalogs = canManage ? await getWorkspaceCatalogs(actor, id) : null;
  const leads = canManage
    ? await listProjectLeadCandidates(actor, projectId)
    : [];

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
      {canEdit && (
        <Link
          href={projectImportPath(id, projectId)}
          className={`${buttonClass()} self-start text-sm`}
        >
          Import
        </Link>
      )}
      {canEdit && (
        <Link
          href={pageImportPath(id, { kind: "project", id: projectId })}
          className={`${buttonClass()} self-start text-sm`}
        >
          Seiten importieren
        </Link>
      )}
      {canAutomate && (
        <Link
          href={projectWebhooksPath(id, projectId)}
          className={`${buttonClass()} self-start text-sm`}
        >
          Webhooks
        </Link>
      )}
      <section className="flex flex-col gap-4">
        <h2 className="text-base font-semibold">Angaben</h2>
        <p className="text-sm">
          Fortschritt: {project.progress.done} von {project.progress.total}{" "}
          erledigt
        </p>
        {catalogs && (
          <ProjectDetailsForm
            projectId={projectId}
            version={project.version}
            details={{
              statusId: project.statusId ?? "",
              leadId: project.leadId ?? "",
              startDate: project.startDate ?? "",
              targetDate: project.targetDate ?? "",
              color: project.color ?? "",
              description: project.description,
              links: project.webLinks,
            }}
            statuses={catalogs.catalogs["project-statuses"]
              .filter((s) => s.active || s.id === project.statusId)
              .map((s) => ({
                id: s.id,
                name: s.active ? s.name : `${s.name} (deaktiviert)`,
              }))}
            leads={leads}
          />
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Projektmitglieder</h2>
        <PlaceMemberList
          members={members}
          roles={roles}
          selfId={session.user.id}
          controls={
            canManage
              ? (member, ownRoleId) => (
                  <>
                    <ChangeRoleForm
                      projectId={projectId}
                      userId={member.userId}
                      roleId={ownRoleId}
                      roles={roles}
                    />
                    <RemoveMemberForm
                      projectId={projectId}
                      userId={member.userId}
                    />
                  </>
                )
              : undefined
          }
        />
      </section>

      {canManage && (
        <section className="flex flex-col gap-4">
          <h2 className="text-base font-semibold">Mitglied hinzufügen</h2>
          <p className="text-muted text-sm">
            Nur Mitglieder des Workspace lassen sich hinzufügen. Vor der
            Bestätigung steht, wer Zugriff erhält.
          </p>
          <AddMemberForms projectId={projectId} />
        </section>
      )}

      <PlaceGroups kind="project" actor={actor} placeId={projectId} />

      {canManage && (
        <section className="flex flex-col gap-4">
          <h2 className="text-base font-semibold">Projekt verwalten</h2>
          <RenameProjectForm
            projectId={projectId}
            version={project.version}
            name={project.name}
          />
          {groups?.status === "ok" && groups.groups.length > 0 && (
            <ResponsibleGroupForm
              projectId={projectId}
              version={project.version}
              groupId={project.responsibleGroup?.id ?? ""}
              groups={groups.groups}
            />
          )}
          {project.sharing && (
            <SharingForm
              projectId={projectId}
              version={project.version}
              sharing={project.sharing}
            />
          )}
          {project.historyAccess && (
            <HistoryAccessForm
              projectId={projectId}
              version={project.version}
              historyAccess={project.historyAccess}
            />
          )}
          {!project.archived && (
            <ArchiveProjectForm
              projectId={projectId}
              version={project.version}
            />
          )}
        </section>
      )}
    </>
  );
}
