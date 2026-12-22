import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { projectPath } from "@/lib/auth/routes";
import { getWorkspaceProjects } from "@/lib/projects";
import { buttonClass } from "../../../_ui/button";
import { Shell } from "../../../_ui/form";
import { CreateProjectForm } from "./project-forms";

export const metadata: Metadata = { title: "Projekte – Buketz" };

export default async function ProjectsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  // Without membership in the workspace the page does not exist for this account.
  const data = actor && (await getWorkspaceProjects(actor, id));
  if (!data) notFound();

  return (
    <Shell title={`Projekte: ${data.workspaceName}`}>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Deine Projekte</h2>
        {data.projects.length === 0 ? (
          <p className="text-muted text-sm">
            Du bist noch in keinem Projekt dieses Workspace.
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
                  {project.roleName}
                  {project.archived ? ", archiviert" : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.canCreate && (
        <section className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">Projekt anlegen</h2>
          <CreateProjectForm workspaceId={id} />
        </section>
      )}

      <Link href="/" className={`${buttonClass()} self-start`}>
        Start
      </Link>
    </Shell>
  );
}
