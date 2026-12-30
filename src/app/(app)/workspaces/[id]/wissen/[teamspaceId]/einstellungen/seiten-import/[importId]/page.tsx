import type { Metadata } from "next";
import { ImportJob } from "@/app/_ui/page-import/import-job";
import { requireTeamspace } from "../../../teamspace";

export const metadata: Metadata = { title: "Seiten importieren – Qatlas One" };

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; teamspaceId: string; importId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, teamspaceId, importId } = await params;
  const { actor } = await requireTeamspace(id, teamspaceId);
  return (
    <ImportJob
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId }}
      importId={importId}
      query={await searchParams}
    />
  );
}
