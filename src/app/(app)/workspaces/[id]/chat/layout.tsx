import { ChatFrame } from "@/app/_ui/chat/chat-frame";
import { requireSession } from "@/lib/auth/page";

// The list asks for its channels itself, and every page checks the access to what it shows.
export default async function ChatLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: React.ReactNode;
}) {
  const [{ id }, { user }] = await Promise.all([params, requireSession()]);
  return (
    <ChatFrame key={id} workspaceId={id} accountId={user.id}>
      {children}
    </ChatFrame>
  );
}
