import type { Metadata } from "next";
import { toSearchParams } from "@/app/_ui/display-options";
import { FilesPage } from "@/app/_ui/files/views";
import { requirePersonal } from "../personal";

export const metadata: Metadata = { title: "Dateien – Qatlas One" };

export default async function FilesInPersonalPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; personalId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, personalId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  return (
    <FilesPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personalId, name: personal.name }}
      query={toSearchParams(await searchParams)}
    />
  );
}
