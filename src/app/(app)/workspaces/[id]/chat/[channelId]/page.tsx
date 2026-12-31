import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ChannelView } from "@/app/_ui/chat/channel-view";
import { requireSession } from "@/lib/auth/page";
import { CHAT_MESSAGE_PARAM, CHAT_THREAD_PARAM } from "@/lib/auth/routes";
import { getChatChannel } from "@/lib/chat";
import { currentActor } from "../../../../own-workspaces";

export const metadata: Metadata = { title: "Chat – Qatlas One" };

export default async function ChatChannelPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; channelId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, channelId } = await params;
  const { user } = await requireSession();
  const actor = await currentActor();
  const channel = actor && (await getChatChannel(actor, id, channelId));
  if (!channel) notFound();
  const { [CHAT_MESSAGE_PARAM]: message, [CHAT_THREAD_PARAM]: thread } =
    await searchParams;
  return (
    <ChannelView
      key={channel.id}
      workspaceId={id}
      account={{ id: user.id, name: user.name || user.email }}
      channel={channel}
      // With a thread it is a reply there, which the browser takes from the address itself.
      messageId={typeof message === "string" && !thread ? message : null}
    />
  );
}
