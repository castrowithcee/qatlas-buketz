import type { Metadata } from "next";
import type { SearchParams } from "@/app/_ui/people-list";
import { PlaceAccess } from "@/app/_ui/place-access";
import { requireBase } from "../../base";

export const metadata: Metadata = {
  title: "Personen und Gruppen – Qatlas One",
};

export default async function BaseAccessPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string }>;
  searchParams: SearchParams;
}) {
  const { id, baseId } = await params;
  const { actor, base } = await requireBase(id, baseId);
  return (
    <PlaceAccess
      searchParams={searchParams}
      actor={actor}
      place={{ kind: "base", id: baseId }}
      version={base.version}
      responsible={base.responsibleGroup}
      peopleOnly={base.personalAreaId !== null}
    />
  );
}
