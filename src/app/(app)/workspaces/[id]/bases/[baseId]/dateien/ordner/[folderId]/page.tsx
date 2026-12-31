import type { Metadata } from "next";
import { toSearchParams } from "@/app/_ui/display-options";
import { FolderPage } from "@/app/_ui/files/views";
import { requireBase } from "../../../base";

export const metadata: Metadata = { title: "Ordner – Qatlas One" };

export default async function FolderInBasePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string; folderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, baseId, folderId } = await params;
  const { actor, base } = await requireBase(id, baseId);
  return (
    <FolderPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "base", id: baseId, name: base.name }}
      folderId={folderId}
      query={toSearchParams(await searchParams)}
    />
  );
}
