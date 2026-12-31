import type { Metadata } from "next";
import type { Query } from "@/app/_ui/history/items";
import { PlacePageHistory } from "@/app/_ui/page-history";
import { requirePersonal } from "../../../personal";

export const metadata: Metadata = { title: "Verlauf – Qatlas One" };

export default async function PageHistoryInPersonalAreaPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; personalId: string; pageId: string }>;
  searchParams: Promise<Query>;
}) {
  const { id, personalId, pageId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  return (
    <PlacePageHistory
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personal.id }}
      pageId={pageId}
      query={await searchParams}
    />
  );
}
