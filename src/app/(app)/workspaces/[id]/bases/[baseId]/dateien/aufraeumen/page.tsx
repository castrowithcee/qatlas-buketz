import type { Metadata } from "next";
import { toSearchParams } from "@/app/_ui/display-options";
import { CleanupPage } from "@/app/_ui/files/cleanup-page";
import { requireBase } from "../../base";

export const metadata: Metadata = { title: "Aufräumen – Qatlas One" };

export default async function CleanupInBasePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, baseId } = await params;
  const { actor, base } = await requireBase(id, baseId);
  return (
    <CleanupPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "base", id: baseId, name: base.name }}
      query={toSearchParams(await searchParams)}
    />
  );
}
