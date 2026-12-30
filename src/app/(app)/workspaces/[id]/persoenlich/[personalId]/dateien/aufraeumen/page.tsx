import type { Metadata } from "next";
import { toSearchParams } from "@/app/_ui/display-options";
import { CleanupPage } from "@/app/_ui/files/cleanup-page";
import { requirePersonal } from "../../personal";

export const metadata: Metadata = { title: "Aufräumen – Qatlas One" };

export default async function CleanupInPersonalPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; personalId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, personalId } = await params;
  const { actor, personal } = await requirePersonal(id, personalId);
  return (
    <CleanupPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personalId, name: personal.name }}
      query={toSearchParams(await searchParams)}
    />
  );
}
