import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { EmptyState } from "@/app/_ui/empty-state";
import { Icon } from "@/app/_ui/icons";
import { requireSession } from "@/lib/auth/page";
import { newTeamspacePath, workspaceTeamspacesPath } from "@/lib/auth/routes";
import { listTeamspaceUse } from "@/lib/pages";
import { getWorkspaceTeamspaces } from "@/lib/teamspaces";
import {
  currentActor,
  ownWorkspaces,
  workspaceTeamspaces,
} from "../../../own-workspaces";
import { TeamspaceTable } from "./teamspace-table";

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
  const actor = await currentActor();
  // Without membership in the workspace the page does not exist for this account.
  const [data, used, workspaces] = await Promise.all([
    actor && archived
      ? getWorkspaceTeamspaces(actor, id, { archived })
      : workspaceTeamspaces(id),
    actor ? listTeamspaceUse(actor, id) : [],
    ownWorkspaces(),
  ]);
  const workspace = workspaces.find((own) => own.id === id);
  if (!data || !workspace) notFound();

  const path = workspaceTeamspacesPath(id);
  const addLink = (label: string, shape?: "compact") => (
    <Link
      href={newTeamspacePath(id)}
      title="Teamspace anlegen"
      className={buttonClass("primary", shape)}
    >
      <Icon name="plus" />
      <span className={shape && "max-md:sr-only"}>{label}</span>
    </Link>
  );
  const useOf = new Map(used.map((use) => [use.teamspaceId, use]));
  return (
    <AppPage
      title="Wissen"
      action={data.canCreate && !archived && addLink("Teamspace", "compact")}
    >
      <section className="flex min-w-0 flex-col gap-4">
        <div>
          <h2 className="text-base font-semibold">
            {archived ? "Archivierte Teamspaces" : "Teamspaces"}
          </h2>
          {!archived && (
            <p className="text-muted max-w-[38.75rem] text-sm">
              Jedes Team hat hier seinen eigenen Bereich für Anleitungen,
              Abläufe und Entscheidungen. Wer ihn liest und bearbeitet, legt ihr
              je Teamspace fest.
            </p>
          )}
        </div>
        {data.teamspaces.length > 0 ? (
          <TeamspaceTable
            workspace={workspace}
            // Only what the browser needs.
            teamspaces={data.teamspaces.map((teamspace) => ({
              id: teamspace.id,
              name: teamspace.name,
              version: teamspace.version,
              description: teamspace.description,
              archived: teamspace.archived,
              canManage: teamspace.canManage,
              canEdit: teamspace.canEdit,
              use: useOf.get(teamspace.id) ?? null,
            }))}
          />
        ) : archived ? (
          <p className="text-muted text-sm">
            Hier gibt es für dich keine archivierten Teamspaces.
          </p>
        ) : (
          <EmptyState
            title="Wo soll euer Wissen liegen?"
            action={data.canCreate && addLink("Ersten Teamspace anlegen")}
          >
            Hier gibt es für dich noch keine Teamspaces. Ein Teamspace sammelt
            die Seiten eines Teams, etwa Vertrieb oder Betrieb.
          </EmptyState>
        )}
        <Link
          href={archived ? path : `${path}?ansicht=archiv`}
          className="text-muted hover:text-fg min-h-target inline-flex items-center self-start text-sm underline"
        >
          {archived ? "Zu den aktiven Teamspaces" : "Archivierte Teamspaces"}
        </Link>
      </section>
    </AppPage>
  );
}
