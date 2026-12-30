import { ChatFrame } from "@/app/_ui/chat/chat-frame";
import { requireSession } from "@/lib/auth/page";
import { maxFileBytes } from "@/lib/files/upload";
import { hasWorkspacePermission } from "@/lib/permissions";
import { currentActor } from "../../../own-workspaces";

// The list asks for its channels itself, and every page checks the access to what it shows.
export default async function ChatLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: React.ReactNode;
}) {
  const [{ id }, { user }] = await Promise.all([params, requireSession()]);
  const actor = await currentActor();
  const managesAgents =
    !!actor && (await hasWorkspacePermission(actor, id, "members.manage"));
  return (
    <ChatFrame
      key={id}
      workspaceId={id}
      accountId={user.id}
      maxFileBytes={maxFileBytes()}
      managesAgents={managesAgents}
    >
      {children}
    </ChatFrame>
  );
}
