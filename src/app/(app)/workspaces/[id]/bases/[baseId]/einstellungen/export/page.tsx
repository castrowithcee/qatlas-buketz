import type { Metadata } from "next";
import { PlaceExport } from "@/app/_ui/place-export";
import { exceedsImportLimits } from "@/lib/export/base-limits";
import { requireBase } from "../../base";

export const metadata: Metadata = { title: "Export – Qatlas One" };

export default async function BaseExportPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { actor } = await requireBase(id, baseId);
  return (
    <PlaceExport
      place={{ kind: "base", id: baseId }}
      isTooLarge={await exceedsImportLimits(actor, baseId)}
    />
  );
}
