import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { toSearchParams } from "@/app/_ui/display-options";
import { FolderPage } from "@/app/_ui/files/views";
import { requireSession } from "@/lib/auth/page";
import { currentActor } from "../../../../../own-workspaces";

export const metadata: Metadata = { title: "Ordner – Qatlas One" };

export default async function FolderInWorkspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; folderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, folderId } = await params;
  await requireSession();
  const actor = await currentActor();
  if (!actor) notFound();
  return (
    <FolderPage
      actor={actor}
      workspaceId={id}
      place={null}
      folderId={folderId}
      query={toSearchParams(await searchParams)}
    />
  );
}
