import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { projectPath } from "@/lib/auth/routes";
import { AppPage } from "@/app/_ui/app-page";
import { listNewPlaceGroups } from "@/lib/groups";
import { workspaceProjects } from "../../../own-workspaces";
import { CreateProjectForm } from "./project-forms";

export const metadata: Metadata = { title: "Projekte – Buketz" };

export default async function ProjectsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  // Without membership in the workspace the page does not exist for this account.
  const data = await workspaceProjects(id);
  if (!data) notFound();
  const actor = data.canCreate ? await getSessionActor(await headers()) : null;
  const choice = actor ? await listNewPlaceGroups(actor, id) : null;

  return (
    <AppPage title={`Projekte: ${data.workspaceName}`}>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Projekte</h2>
        {data.projects.length === 0 ? (
          <p className="text-muted text-sm">
            Hier gibt es für dich noch keine Projekte.
          </p>
        ) : (
          <ul className="divide-line border-line rounded-box divide-y border">
            {data.projects.map((project) => (
              <li
                key={project.id}
                className="flex items-center justify-between gap-3 p-3"
              >
                <Link
                  href={projectPath(id, project.id)}
                  className="break-all underline"
                >
                  {project.name}
                </Link>
                <span className="text-muted shrink-0 text-sm">
                  {[project.roleName, project.archived && "archiviert"]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.canCreate && (
        <section className="flex flex-col gap-4">
          <h2 className="text-base font-semibold">Projekt anlegen</h2>
          <CreateProjectForm workspaceId={id} choice={choice} />
        </section>
      )}
    </AppPage>
  );
}
