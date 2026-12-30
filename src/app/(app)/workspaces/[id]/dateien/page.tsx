import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { toSearchParams } from "@/app/_ui/display-options";
import { FilesPage } from "@/app/_ui/files/views";
import { requireSession } from "@/lib/auth/page";
import { currentActor } from "../../../own-workspaces";

export const metadata: Metadata = { title: "Dateien – Qatlas One" };

export default async function FilesInWorkspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await currentActor();
  if (!actor) notFound();
  return (
    <FilesPage
      actor={actor}
      workspaceId={id}
      place={null}

      query={toSearchParams(await searchParams)}
    />
  );
}
