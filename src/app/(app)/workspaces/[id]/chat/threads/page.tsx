import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ThreadsView } from "@/app/_ui/chat/threads-view";
import { requireSession } from "@/lib/auth/page";
import { currentActor, ownWorkspace } from "../../../../own-workspaces";

export const metadata: Metadata = { title: "Threads – Qatlas One" };

export default async function ChatThreadsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { user } = await requireSession();
  if (!(await currentActor()) || !(await ownWorkspace(id))) notFound();
  return <ThreadsView workspaceId={id} accountId={user.id} />;
}
