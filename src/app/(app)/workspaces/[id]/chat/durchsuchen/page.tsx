import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ChannelBrowse } from "@/app/_ui/chat/channel-browse";
import { requireSession } from "@/lib/auth/page";
import { currentActor, ownWorkspace } from "../../../../own-workspaces";

export const metadata: Metadata = {
  title: "Channels durchsuchen – Qatlas One",
};

export default async function BrowseChannelsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { user } = await requireSession();
  if (!(await currentActor()) || !(await ownWorkspace(id))) notFound();
  return <ChannelBrowse workspaceId={id} accountId={user.id} />;
}
