import type { Metadata } from "next";
import { PlacePage } from "@/app/_ui/place-pages";
import { requirePersonal } from "../../personal";

export const metadata: Metadata = { title: "Seite – Qatlas One" };

export default async function PageInPersonalAreaPage({
  params,
}: {
  params: Promise<{ id: string; personalId: string; pageId: string }>;
}) {
  const { id, personalId, pageId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  return (
    <PlacePage
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personal.id, name: personal.name }}
      pageId={pageId}
    />
  );
}
