import type { Metadata } from "next";
import { ImportArea } from "@/app/_ui/page-import/import-area";
import { projectSettingsPath } from "@/lib/auth/routes";
import { requireProject } from "../../project";

export const metadata: Metadata = { title: "Seiten importieren – Buketz" };

export default async function Page({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor } = await requireProject(id, projectId);
  return (
    <ImportArea
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: projectId }}
      back={projectSettingsPath(id, projectId)}
    />
  );
}
