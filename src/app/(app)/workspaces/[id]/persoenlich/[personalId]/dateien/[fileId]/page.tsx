import type { Metadata } from "next";
import { FilePage } from "@/app/_ui/files/file-page";
import { requirePersonal } from "../../personal";

export const metadata: Metadata = { title: "Datei – Qatlas One" };

export default async function FileInPersonalPage({
  params,
}: {
  params: Promise<{ id: string; personalId: string; fileId: string }>;
}) {
  const { id, personalId, fileId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  return (
    <FilePage
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personalId, name: personal.name }}
      fileId={fileId}
    />
  );
}
