import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FilePage } from "@/app/_ui/files/file-page";
import { requireSession } from "@/lib/auth/page";
import { currentActor } from "../../../../own-workspaces";

export const metadata: Metadata = { title: "Datei – Qatlas One" };

export default async function FileInWorkspacePage({
  params,
}: {
  params: Promise<{ id: string; fileId: string }>;
}) {
  const { id, fileId } = await params;
  await requireSession();
  const actor = await currentActor();
  if (!actor) notFound();
  return (
    <FilePage actor={actor} workspaceId={id} place={null} fileId={fileId} />
  );
}
