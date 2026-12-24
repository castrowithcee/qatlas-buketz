import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { requireSession } from "@/lib/auth/page";
import { personalPath } from "@/lib/auth/routes";
import { listPersonal } from "@/lib/personal";
import { currentActor, ownProjects } from "../../../own-workspaces";
import { OpenOwn } from "./open-own";
import { SharedAreas } from "./shared-areas";

export const metadata: Metadata = { title: "Persönlicher Bereich – Buketz" };

export default async function PersonalEntryPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await currentActor();
  const found = actor && (await listPersonal(actor, id));
  if (!found) notFound();
  const shared = (await ownProjects(id))?.shared ?? [];
  const { areas, canOpen } = found;
  const own = areas.find((area) => area.own);
  if (own) redirect(personalPath(id, own.id));
  if (!canOpen && areas.length === 0 && shared.length === 0) notFound();
  return (
    <AppPage title="Persönlicher Bereich">
      {/* Not while rendering: a link that is loaded ahead must not create anything. */}
      {canOpen && <OpenOwn workspaceId={id} />}
      <SharedAreas workspaceId={id} areas={areas} projects={shared} />
    </AppPage>
  );
}
