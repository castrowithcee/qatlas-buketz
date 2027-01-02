import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { EmptyState } from "@/app/_ui/empty-state";
import { Icon } from "@/app/_ui/icons";
import {
  PlaceTemplateButton,
  PlaceTemplates,
} from "@/app/_ui/templates/use-place-button";
import { requireSession } from "@/lib/auth/page";
import {
  newBasePath,
  newImportedBasePath,
  workspaceBasesPath,
} from "@/lib/auth/routes";
import { getWorkspaceBases, listOwnBases } from "@/lib/bases";
import { personalOwner } from "@/app/_ui/personal-text";
import { currentActor, ownWorkspaces } from "../../../own-workspaces";
import { BaseList, type ListedBase } from "./base-list";
import { LiveBases } from "./live-bases";

export const metadata: Metadata = { title: "Bases – Qatlas One" };

const FILTER =
  "border-control aria-[current]:bg-active rounded-control min-h-target inline-flex items-center px-3 text-sm aria-[current]:font-semibold border";

export default async function BasesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    ansicht?: string | string[];
    gruppe?: string | string[];
  }>;
}) {
  const { id } = await params;
  await requireSession();
  const { ansicht, gruppe } = await searchParams;
  const archived = ansicht === "archiv";
  const actor = await currentActor();
  // Without membership in the workspace the page does not exist for this account.
  const [data, inAreas, workspaces] = await Promise.all([
    actor && getWorkspaceBases(actor, id, { archived, counts: true }),
    actor && listOwnBases(actor, id, { counts: true }),
    ownWorkspaces(),
  ]);
  const workspace = workspaces.find((own) => own.id === id);
  if (!actor || !data || !workspace) notFound();
  const bases: ListedBase[] = [
    ...data.bases,
    ...[...(inAreas?.own ?? []), ...(inAreas?.shared ?? [])]
      .filter((base) => base.archived === archived)
      .map((base) => ({
        ...base,
        groups: [],
        personal: personalOwner(base, actor),
      })),
  ];

  const path = workspaceBasesPath(id);
  // Only the groups of what is listed, so an unknown one filters nothing.
  const groups = [
    ...new Map(bases.flatMap((base) => base.groups.map((g) => [g.id, g.name]))),
  ].sort(([, a], [, b]) => a.localeCompare(b, "de"));
  const group = groups.find(([groupId]) => groupId === gruppe)?.[0];
  const shown = bases.filter(
    (base) => !group || base.groups.some((g) => g.id === group),
  );
  const filtered = (groupId?: string) => {
    const query = new URLSearchParams({
      ...(archived && { ansicht: "archiv" }),
      ...(groupId && { gruppe: groupId }),
    }).toString();
    return query ? `${path}?${query}` : path;
  };
  const addLink = (label: string, shape?: "compact") => (
    <Link
      href={newBasePath(id)}
      data-tip="Base anlegen"
      aria-description="Base anlegen"
      className={buttonClass("primary", shape)}
    >
      <Icon name="plus" />
      <span className={shape && "max-md:sr-only"}>{label}</span>
    </Link>
  );
  const importLink = data.canCreate && !archived && (
    <Link
      href={newImportedBasePath(id)}
      className={`${buttonClass("quiet")} self-start`}
    >
      <Icon name="upload" />
      Base importieren
    </Link>
  );
  const areas = {
    team: !archived && data.canCreate,
    personal: !archived && !!inAreas?.canCreate,
  };
  return (
    <LiveBases accountId={actor.accountId} workspaceId={id}>
      <PlaceTemplates workspaceId={id} kind="base" areas={areas}>
        <AppPage
          title="Bases"
          action={
            (areas.team || areas.personal) && (
              <div className="flex items-center gap-1">
                <PlaceTemplateButton kind="base" compact />
                {areas.team && addLink("Base", "compact")}
              </div>
            )
          }
        >
          <section className="flex min-w-0 flex-col gap-4">
            {archived && (
              <h2 className="text-base font-semibold">Archivierte Bases</h2>
            )}
            {groups.length > 0 && (
              <nav aria-label="Nach Gruppe filtern">
                <ul className="flex flex-wrap gap-2">
                  {[[undefined, "Alle Gruppen"] as const, ...groups].map(
                    ([groupId, name]) => (
                      <li key={groupId ?? ""}>
                        <Link
                          prefetch={false}
                          href={filtered(groupId)}
                          aria-current={groupId === group ? "true" : undefined}
                          className={FILTER}
                        >
                          {name}
                        </Link>
                      </li>
                    ),
                  )}
                </ul>
              </nav>
            )}
            {importLink}
            {shown.length > 0 ? (
              <BaseList workspace={workspace} bases={shown} />
            ) : archived ? (
              <p className="text-muted text-sm">
                Hier gibt es für dich keine archivierten Bases.
              </p>
            ) : (
              <EmptyState
                title="Was wollt ihr ordnen?"
                action={
                  (areas.team || areas.personal) && (
                    <div className="flex flex-wrap justify-center gap-2">
                      <PlaceTemplateButton kind="base" />
                      {areas.team && addLink("Erste Base anlegen")}
                    </div>
                  )
                }
              >
                Hier gibt es für dich noch keine Bases. Eine Base sammelt
                Tabellen mit Einträgen, etwa ein Inventar oder eine Kundenliste.
              </EmptyState>
            )}
            <Link
              href={archived ? path : `${path}?ansicht=archiv`}
              className="text-muted hover:text-fg min-h-target inline-flex items-center self-start text-sm underline"
            >
              {archived ? "Zu den aktiven Bases" : "Archivierte Bases"}
            </Link>
          </section>
        </AppPage>
      </PlaceTemplates>
    </LiveBases>
  );
}
