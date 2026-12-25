import type { Metadata } from "next";
import { PlaceExport } from "@/app/_ui/place-export";
import { requireBase } from "../../base";

export const metadata: Metadata = { title: "Export – Buketz" };

export default async function BaseExportPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  await requireBase(id, baseId);
  return <PlaceExport place={{ kind: "base", id: baseId }} />;
}
