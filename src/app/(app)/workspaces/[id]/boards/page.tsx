import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BoardsArea } from "@/app/_ui/boards/area/boards-area";
import { toSearchParams } from "@/app/_ui/display-options";
import { requireSession } from "@/lib/auth/page";
import { currentActor } from "../../../own-workspaces";

export const metadata: Metadata = { title: "Boards – Qatlas One" };

export default async function BoardsInWorkspacePage({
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
    <BoardsArea
      actor={actor}
      workspaceId={id}
      query={toSearchParams(await searchParams)}
    />
  );
}
