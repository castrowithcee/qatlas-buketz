import type { Metadata } from "next";
import { PlacePageVersions } from "@/app/_ui/page-versions";
import { requirePersonal } from "../../../personal";

export const metadata: Metadata = { title: "Versionen – Buketz" };

export default async function PageVersionsInPersonalAreaPage({
  params,
}: {
  params: Promise<{ id: string; personalId: string; pageId: string }>;
}) {
  const { id, personalId, pageId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  return (
    <PlacePageVersions
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personal.id, name: personal.name }}
      pageId={pageId}
    />
  );
}
