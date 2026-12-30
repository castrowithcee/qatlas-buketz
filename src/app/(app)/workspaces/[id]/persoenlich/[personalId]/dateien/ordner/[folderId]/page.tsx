import type { Metadata } from "next";
import { toSearchParams } from "@/app/_ui/display-options";
import { FolderPage } from "@/app/_ui/files/views";
import { requirePersonal } from "../../../personal";

export const metadata: Metadata = { title: "Ordner – Qatlas One" };

export default async function FolderInPersonalPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; personalId: string; folderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, personalId, folderId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  return (
    <FolderPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personalId, name: personal.name }}
      folderId={folderId}
      query={toSearchParams(await searchParams)}
    />
  );
}
