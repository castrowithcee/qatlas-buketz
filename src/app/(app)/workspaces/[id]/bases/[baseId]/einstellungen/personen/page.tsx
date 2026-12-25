import type { Metadata } from "next";
import { PlaceAccess } from "@/app/_ui/place-access";
import { requireBase } from "../../base";

export const metadata: Metadata = { title: "Personen und Gruppen – Buketz" };

export default async function BaseAccessPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { actor, base } = await requireBase(id, baseId);
  return (
    <PlaceAccess
      actor={actor}
      place={{ kind: "base", id: baseId }}
      version={base.version}
      responsible={base.responsibleGroup}
      peopleOnly={base.personalAreaId !== null}
    />
  );
}
