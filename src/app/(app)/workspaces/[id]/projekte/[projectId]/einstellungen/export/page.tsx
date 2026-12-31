import type { Metadata } from "next";
import { PlaceExport } from "@/app/_ui/place-export";
import { requireProject } from "../../project";

export const metadata: Metadata = { title: "Export – Qatlas One" };

export default async function ProjectExportPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  await requireProject(id, projectId);
  return <PlaceExport place={{ kind: "project", id: projectId }} />;
}
