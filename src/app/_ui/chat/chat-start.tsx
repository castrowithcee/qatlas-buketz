"use client";

import { usePathname } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { chatPath } from "@/lib/auth/routes";
import { EmptyState } from "../empty-state";
import { useMedia } from "../use-media";
import type { ChatChannel } from "./api";
import { NO_CHANNELS } from "./channel-list";
import { ChannelView, ChatHead } from "./channel-view";
import { CHAT_CONTENT } from "./chat-grid";
import type { ChatAccount } from "./conversation-view";
import { chatOf } from "./workspace-chat";

/** The chat without a channel in the address: beside the list the first one, a phone has the list alone. */
export function ChatStart({
  workspaceId,
  account,
}: {
  workspaceId: string;
  account: ChatAccount;
}) {
  const { channels: list } = chatOf(workspaceId, account.id);
  const { status, channels } = useSyncExternalStore(
    list.subscribe,
    list.snapshot,
    () => NO_CHANNELS,
  );
  const isWide = useMedia("(width >= 48rem)");
  // A thread that was opened here has the address of its channel.
  const isStart = usePathname() === chatPath(workspaceId);
  // It stays the same, whatever becomes of the list.
  const [chosen, setChosen] = useState<ChatChannel | null>(null);
  const open = channels.filter(({ archived }) => !archived);
  const first = open.find(({ general }) => general) ?? open[0];
  if (!chosen && first) setChosen(first);

  if ((isWide || !isStart) && chosen) {
    return (
      <ChannelView
        key={chosen.id}
        workspaceId={workspaceId}
        account={account}
        channel={chosen}
        onLeave={() => setChosen(null)}
      />
    );
  }
  return (
    <>
      <ChatHead title="Chat" />
      {status === "ready" && open.length === 0 && (
        // A phone has the list in its place, which says the same.
        <div
          className={`${CHAT_CONTENT} overflow-y-auto p-4 max-md:hidden md:p-6`}
        >
          <EmptyState title="Noch keine Channels">
            Sobald dich jemand in einen Channel einlädt, steht er hier.
          </EmptyState>
        </div>
      )}
    </>
  );
}
