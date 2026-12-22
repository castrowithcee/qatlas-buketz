import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { workspaceProjectsPath } from "@/lib/auth/routes";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { getProject, listProjectMembers } from "@/lib/projects";
import { getTaskView, listTasksPage, type Task } from "@/lib/tasks";
import { buttonClass } from "../../../../_ui/button";
import { Shell } from "../../../../_ui/form";
import {
  AddMemberForms,
  ArchiveProjectForm,
  ChangeRoleForm,
  RemoveMemberForm,
  RenameProjectForm,
  SharingForm,
} from "./forms";
import { TaskList } from "./aufgaben/task-list";

export const metadata: Metadata = { title: "Projekt – Buketz" };

const TASKS_PER_PAGE = 50;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string }>;
  searchParams: Promise<{ aufgaben?: string | string[] }>;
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

  // Newest first. The id of the last task is all that this order needs to continue.
  const { aufgaben: after } = await searchParams;
  const tasks = await listTasksPage(actor, projectId, {
    filter: {},
    sort: "createdAt",
    descending: true,
    limit: TASKS_PER_PAGE,
    after:
      typeof after === "string" && UUID.test(after)
        ? { key: null, id: after }
        : null,
    fields: ["id", "title", "status", "statusCategory", "version", "blocked"],
  });
  const view = await getTaskView(actor, projectId, null);
  const data = await getWorkspaceCatalogs(actor, id);
  if (tasks.status !== "ok" || !view || !data) notFound();

  return (
    <Shell title={project.name}>
      <p className="text-muted text-sm">
        Deine Rolle: {project.roleName}
        {project.archived ? ". Das Projekt ist archiviert." : ""}
      </p>

      <TaskList
        workspaceId={id}
        projectId={projectId}
        tasks={tasks.items as Task[]}
        nextCursor={tasks.next?.id ?? null}
        statuses={data.catalogs.statuses}
        canEdit={view.canEdit}
      />

      {/* Place of the later area. */}
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Dokumente</h2>
        <p className="text-muted text-sm">Folgt.</p>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Projektmitglieder</h2>
        <ul className="divide-line border-line rounded-box divide-y border">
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

      <Link
        href={workspaceProjectsPath(id)}
        className={`${buttonClass()} self-start`}
      >
        Projekte
      </Link>
    </Shell>
  );
}
