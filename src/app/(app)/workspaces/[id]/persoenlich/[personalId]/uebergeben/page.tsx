import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  listPageMoveTargets,
  listPages,
  PAGE_MOVE_MAX_NAMED,
} from "@/lib/pages";
import { ownBases, ownProjects } from "../../../../../own-workspaces";
import { requirePersonal } from "../personal";
import { BulkHandover } from "./bulk-handover";

export const metadata: Metadata = {
  title: "Ans Team übergeben – Qatlas One",
};

export default async function HandoverPage({
  params,
}: {
  params: Promise<{ id: string; personalId: string }>;
}) {
  const { id, personalId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  if (!personal.own) notFound();
  const projects = await ownProjects(id);
  const bases = await ownBases(id);
  const handed = (
    places: { id: string; name: string; version: number }[] = [],
  ) => places.map(({ id, name, version }) => ({ id, name, version }));
  const pages: { id: string; title: string; version: number }[] = [];
  let after = null;
  do {
    const part = await listPages(
      actor,
      { kind: "personal", id: personalId },
      {
        limit: PAGE_MOVE_MAX_NAMED,
        after,
        fields: ["id", "title", "version"],
      },
    );
    if (part.status !== "ok") notFound();
    pages.push(...(part.items as typeof pages));
    after = part.next;
  } while (after);
  // All pages lie in one area, so the places are the same for each of them.
  const places = pages[0] ? await listPageMoveTargets(actor, pages[0].id) : [];
  const inAreas = new Set(
    [...(projects?.own ?? []), ...(projects?.shared ?? [])].map(
      (project) => project.id,
    ),
  );
  return (
    <BulkHandover
      workspaceId={id}
      personalId={personalId}
      pages={pages}
      places={places.filter(
        (place) => place.kind !== "personal" && !inAreas.has(place.id),
      )}
      projects={handed(projects?.own)}
      bases={handed(bases?.own)}
    />
  );
}
