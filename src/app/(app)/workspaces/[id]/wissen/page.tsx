import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { teamspacePath, workspaceTeamspacesPath } from "@/lib/auth/routes";
import { getWorkspaceTeamspaces } from "@/lib/teamspaces";
import { AppPage } from "@/app/_ui/app-page";
import { CreateTeamspaceForm } from "./forms";

export const metadata: Metadata = { title: "Wissen – Buketz" };

export default async function TeamspacesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ansicht?: string | string[] }>;
}) {
  const { id } = await params;
  await requireSession();
  const archived = (await searchParams).ansicht === "archiv";
  const actor = await getSessionActor(await headers());
  // Without membership in the workspace the page does not exist for this account.
  const data = actor && (await getWorkspaceTeamspaces(actor, id, { archived }));
  if (!data) notFound();

  const path = workspaceTeamspacesPath(id);
  return (
    <AppPage title={`Wissen: ${data.workspaceName}`}>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">
          {archived ? "Archivierte Teamspaces" : "Teamspaces"}
        </h2>
        <Link
          href={archived ? path : `${path}?ansicht=archiv`}
          className="min-h-target inline-flex items-center self-start text-sm underline"
        >
          {archived ? "Zu den aktiven Teamspaces" : "Zum Archiv"}
        </Link>
        {data.teamspaces.length === 0 ? (
          <p className="text-muted text-sm">
            {archived
              ? "Hier gibt es für dich keine archivierten Teamspaces."
              : "Hier gibt es für dich noch keine Teamspaces."}
          </p>
        ) : (
          <ul className="divide-line border-line rounded-box divide-y border">
            {data.teamspaces.map((teamspace) => (
              <li key={teamspace.id}>
                <Link
                  href={teamspacePath(id, teamspace.id)}
                  className="hover:bg-active flex flex-col gap-0.5 p-3"
                >
                  <span className="wrap-anywhere underline">
                    {teamspace.name}
                  </span>
                  {teamspace.description !== "" && (
                    <span className="text-muted line-clamp-2 text-sm wrap-anywhere">
                      {teamspace.description}
                    </span>
                  )}
                  {teamspace.roleName && (
                    <span className="text-muted text-sm">
                      {teamspace.roleName}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.canCreate && !archived && (
        <section className="flex flex-col gap-4">
          <h2 className="text-base font-semibold">Teamspace anlegen</h2>
          <CreateTeamspaceForm workspaceId={id} />
        </section>
      )}
    </AppPage>
  );
}
