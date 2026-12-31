import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ChatStart } from "@/app/_ui/chat/chat-start";
import { requireSession } from "@/lib/auth/page";
import { currentActor, ownWorkspace } from "../../../own-workspaces";

export const metadata: Metadata = { title: "Chat – Qatlas One" };

export default async function ChatPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { user } = await requireSession();
  if (!(await currentActor()) || !(await ownWorkspace(id))) notFound();
  return (
    <ChatStart
      workspaceId={id}
      account={{ id: user.id, name: user.name || user.email }}
    />
  );
}
