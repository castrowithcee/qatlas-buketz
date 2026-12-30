import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPersonalExport } from "@/lib/export";
import { requirePersonal } from "../personal";
import { ExportView } from "./export-view";

export const metadata: Metadata = { title: "Export – Qatlas One" };

export default async function PersonalExportPage({
  params,
}: {
  params: Promise<{ id: string; personalId: string }>;
}) {
  const { id, personalId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  // Only the owner: an invitation reads the area but does not take it away.
  if (!personal.own) notFound();
  return (
    <ExportView workspaceId={id} found={await getPersonalExport(actor, id)} />
  );
}
