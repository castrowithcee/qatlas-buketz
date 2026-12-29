import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { listChatBacklinks } from "@/lib/chat";
import { errorFields, log } from "@/lib/log";
import { BacklinkList } from "./backlink-list";
import { CHAT_BACKLINKS_PER_PAGE, toBacklinkRows } from "./backlink-rows";

/** The messages of the chat that name a task or page, as far as the actor may read them. */
export async function ChatBacklinkSection({
  actor,
  workspaceId,
  kind,
  id,
}: {
  actor: Actor;
  workspaceId: string;
  kind: "task" | "page";
  id: string;
}) {
  const page = await listChatBacklinks(actor, kind, id, {
    limit: CHAT_BACKLINKS_PER_PAGE,
    after: null,
  }).catch((error: unknown) => {
    // Without them the rest of the task or page is still of use.
    log("error", "messages that name an object not read", errorFields(error));
    return null;
  });
  if (!page) return null;
  return (
    <BacklinkList
      key={id}
      workspaceId={workspaceId}
      kind={kind}
      id={id}
      first={toBacklinkRows(workspaceId, page, readAuthEnv().publicUrl.origin)}
    />
  );
}
