import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { requireSession } from "@/lib/auth/page";
import { personalPath } from "@/lib/auth/routes";
import { listPersonal } from "@/lib/personal";
import { currentActor, ownBases, ownProjects } from "../../../own-workspaces";
import { OpenOwn } from "./open-own";
import { SharedAreas } from "./shared-areas";

export const metadata: Metadata = {
  title: "Persönlicher Bereich – Qatlas One",
};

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
  const projects = (await ownProjects(id))?.shared ?? [];
  const bases = (await ownBases(id))?.shared ?? [];
  const { areas, canOpen } = found;
  const own = areas.find((area) => area.own);
  if (own) redirect(personalPath(id, own.id));
  const isEmpty = areas.length + projects.length + bases.length === 0;
  if (!canOpen && isEmpty) notFound();
  return (
    <AppPage title="Persönlicher Bereich">
      {/* Not while rendering: a link that is loaded ahead must not create anything. */}
      {canOpen && <OpenOwn workspaceId={id} />}
      <SharedAreas
        workspaceId={id}
        areas={areas}
        projects={projects}
        bases={bases}
      />
    </AppPage>
  );
}
