import type { Metadata } from "next";
import { PlacePageVersion } from "@/app/_ui/page-versions";
import { requirePersonal } from "../../../../personal";

export const metadata: Metadata = { title: "Version – Buketz" };

export default async function PageVersionInPersonalAreaPage({
  params,
  searchParams,
}: {
  params: Promise<{
    id: string;
    personalId: string;
    pageId: string;
    number: string;
  }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, personalId, pageId, number } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  return (
    <PlacePageVersion
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personal.id, name: personal.name }}
      pageId={pageId}
      number={number}
      query={await searchParams}
    />
  );
}
