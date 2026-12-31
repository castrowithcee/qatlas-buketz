import type { Metadata } from "next";
import { FilePage } from "@/app/_ui/files/file-page";
import { requireBase } from "../../base";

export const metadata: Metadata = { title: "Datei – Qatlas One" };

export default async function FileInBasePage({
  params,
}: {
  params: Promise<{ id: string; baseId: string; fileId: string }>;
}) {
  const { id, baseId, fileId } = await params;
  const { actor, base } = await requireBase(id, baseId);
  return (
    <FilePage
      actor={actor}
      workspaceId={id}
      place={{ kind: "base", id: baseId, name: base.name }}
      fileId={fileId}
    />
  );
}
