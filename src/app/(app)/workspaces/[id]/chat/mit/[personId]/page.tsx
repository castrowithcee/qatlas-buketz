import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ChatPerson } from "@/app/_ui/chat/chat-person";
import { requireSession } from "@/lib/auth/page";
import { currentActor, ownWorkspace } from "../../../../../own-workspaces";

export const metadata: Metadata = { title: "Chat – Qatlas One" };

export default async function ChatPersonPage({
  params,
}: {
  params: Promise<{ id: string; personId: string }>;
}) {
  const { id, personId } = await params;
  const { user } = await requireSession();
  if (!(await currentActor()) || !(await ownWorkspace(id))) notFound();
  return (
    <ChatPerson
      key={personId}
      workspaceId={id}
      accountId={user.id}
      personId={personId}
    />
  );
}
