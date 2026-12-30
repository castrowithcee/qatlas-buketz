import type { Metadata } from "next";
import { PlaceChatView } from "@/app/_ui/chat/place-chat-view";
import { getPlaceChat } from "@/lib/chat";
import { maxFileBytes } from "@/lib/files/upload";
import { requireProject } from "../project";

export const metadata: Metadata = { title: "Chat – Qatlas One" };

export default async function ProjectChatPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { session, actor } = await requireProject(id, projectId);
  const chat = await getPlaceChat(actor, { kind: "project", id: projectId });
  const { user } = session;
  return (
    <PlaceChatView
      key={projectId}
      workspaceId={id}
      account={{ id: user.id, name: user.name || user.email }}
      maxFileBytes={maxFileBytes()}
      channel={chat?.channel ?? null}
    />
  );
}
