import type { Metadata } from "next";
import { ImportJob } from "@/app/_ui/page-import/import-job";
import { requireProject } from "../../../project";

export const metadata: Metadata = { title: "Seiten importieren – Qatlas One" };

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string; importId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, projectId, importId } = await params;
  const { actor } = await requireProject(id, projectId);
  return (
    <ImportJob
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: projectId }}
      importId={importId}
      query={await searchParams}
    />
  );
}
