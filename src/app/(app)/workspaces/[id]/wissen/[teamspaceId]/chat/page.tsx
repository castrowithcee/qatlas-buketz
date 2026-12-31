import type { Metadata } from "next";
import { PlaceChatView } from "@/app/_ui/chat/place-chat-view";
import { getPlaceChat } from "@/lib/chat";
import { maxFileBytes } from "@/lib/files/upload";
import { requireTeamspace } from "../teamspace";

export const metadata: Metadata = { title: "Chat – Qatlas One" };

export default async function TeamspaceChatPage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { session, actor } = await requireTeamspace(id, teamspaceId);
  const chat = await getPlaceChat(actor, {
    kind: "teamspace",
    id: teamspaceId,
  });
  const { user } = session;
  return (
    <PlaceChatView
      key={teamspaceId}
      workspaceId={id}
      account={{ id: user.id, name: user.name || user.email }}
      maxFileBytes={maxFileBytes()}
      channel={chat?.channel ?? null}
    />
  );
}
